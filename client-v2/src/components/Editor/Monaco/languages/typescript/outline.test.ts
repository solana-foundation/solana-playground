import { beforeAll, describe, expect, it, vi } from "vitest";

// Plain functions, not `vi.fn`: `mockReset` in vitest.config.ts clears a
// mock's implementation and calls before each test, and the providers are
// registered once, in `beforeAll`
const { languages, Range, monacoLog } = vi.hoisted(() => {
  const log = {
    /** `setModeConfiguration` calls per language defaults */
    modeConfigurationSets: { typescript: 0, javascript: 0 },
    registered: [] as [string, unknown][],
    workerLoads: { typescript: 0, javascript: 0 },
    /** What the worker's `getNavigationTree` answers, and was asked for */
    tree: undefined as unknown,
    treeRequests: [] as string[],
  };
  const worker = {
    getNavigationTree: async (fileName: string) => {
      log.treeRequests.push(fileName);
      return log.tree;
    },
  };
  const defaultsFor = (language: "typescript" | "javascript") => {
    type ModeConfiguration = { documentSymbols: boolean; hovers: boolean };
    const d = {
      modeConfiguration: { documentSymbols: true, hovers: true },
      setModeConfiguration: (c: ModeConfiguration) => {
        log.modeConfigurationSets[language]++;
        d.modeConfiguration = c;
      },
    };
    return d;
  };
  const workerGetterFor =
    (language: "typescript" | "javascript") => async () => {
      log.workerLoads[language]++;
      return async () => worker;
    };
  return {
    monacoLog: log,
    languages: {
      // Distinct values, so a kind mapped to the wrong one is caught
      SymbolKind: {
        Module: 1,
        Class: 4,
        Method: 5,
        Property: 6,
        Enum: 9,
        Interface: 10,
        Function: 11,
        Variable: 12,
      },
      registerDocumentSymbolProvider: (
        languageId: string,
        provider: unknown
      ) => {
        log.registered.push([languageId, provider]);
        return { dispose: () => {} };
      },
      typescript: {
        typescriptDefaults: defaultsFor("typescript"),
        javascriptDefaults: defaultsFor("javascript"),
        getTypeScriptWorker: workerGetterFor("typescript"),
        getJavaScriptWorker: workerGetterFor("javascript"),
      },
    },
    Range: {
      fromPositions: (
        start: { lineNumber: number; column: number },
        end: { lineNumber: number; column: number }
      ) => ({
        startLineNumber: start.lineNumber,
        startColumn: start.column,
        endLineNumber: end.lineNumber,
        endColumn: end.column,
      }),
    },
  };
});

vi.mock("monaco-editor", () => ({ languages, Range }));

import { initOutline } from "./outline";

interface Tree {
  text: string;
  kind: string;
  spans: { start: number; length: number }[];
  childItems?: Tree[];
}

interface OutlineSymbol {
  name: string;
  kind: unknown;
  containerName?: string;
  range: unknown;
  selectionRange: unknown;
  children?: OutlineSymbol[];
}

interface Provider {
  provideDocumentSymbols: (
    model: unknown
  ) => Promise<OutlineSymbol[] | undefined>;
}

/** A navigation item two characters long at offset `start` */
const node = ({
  text,
  kind,
  start,
  childItems,
}: Omit<Tree, "spans"> & { start: number }): Tree => ({
  text,
  kind,
  spans: [{ start, length: 2 }],
  childItems,
});

/**
 * A model whose offset `n` sits at line `n`, column 1, and that reads as
 * disposed from its `checks`-th `isDisposed` call on
 */
const modelDisposedAt = (checks: number) => {
  let calls = 0;
  return {
    uri: { toString: () => "file:///client.ts" },
    isDisposed: () => ++calls >= checks,
    getPositionAt: (offset: number) => ({ lineNumber: offset, column: 1 }),
  };
};
const liveModel = () => modelDisposedAt(Infinity);

let typescriptProvider: Provider;
let javascriptProvider: Provider;

beforeAll(() => {
  initOutline();
  initOutline();
  const registered = monacoLog.registered as [string, Provider][];
  typescriptProvider = registered[0][1];
  javascriptProvider = registered[1][1];
});

describe("initOutline", () => {
  it("swaps Monaco's broken symbol provider for ours, once", () => {
    expect(monacoLog.modeConfigurationSets).toEqual({
      typescript: 1,
      javascript: 1,
    });
    const { typescriptDefaults, javascriptDefaults } = languages.typescript;
    for (const d of [typescriptDefaults, javascriptDefaults]) {
      // Only symbols are switched off; every other feature stays as it was
      expect(d.modeConfiguration).toEqual({
        documentSymbols: false,
        hovers: true,
      });
    }
    expect(monacoLog.registered.map(([languageId]) => languageId)).toEqual([
      "typescript",
      "javascript",
    ]);
  });

  it("binds each language's provider to its own worker", async () => {
    monacoLog.tree = node({
      text: "<global>",
      kind: "script",
      start: 0,
      childItems: [],
    });
    const before = {
      ts: monacoLog.workerLoads.typescript,
      js: monacoLog.workerLoads.javascript,
    };
    await typescriptProvider.provideDocumentSymbols(liveModel());
    expect(monacoLog.workerLoads.typescript).toBe(before.ts + 1);
    expect(monacoLog.workerLoads.javascript).toBe(before.js);
    await javascriptProvider.provideDocumentSymbols(liveModel());
    expect(monacoLog.workerLoads.javascript).toBe(before.js + 1);
  });
});

describe("provideDocumentSymbols", () => {
  // Monaco 0.37.1's own converter reads its result inside the result's
  // initializer, so this input threw "Cannot access 'p' before
  // initialization" in production (SOLANA-PLAYGROUND-4S, HOO-3168)
  it("converts nested symbols and names each child's container", async () => {
    monacoLog.tree = node({
      text: "<global>",
      kind: "script",
      start: 0,
      childItems: [
        node({
          text: "Counter",
          kind: "class",
          start: 1,
          childItems: [
            node({ text: "constructor", kind: "constructor", start: 2 }),
            node({
              text: "increment",
              kind: "method",
              start: 3,
              childItems: [
                node({ text: "step", kind: "local function", start: 4 }),
              ],
            }),
          ],
        }),
        node({ text: "main", kind: "unknown-kind", start: 9 }),
      ],
    });

    const symbols = await typescriptProvider.provideDocumentSymbols(
      liveModel()
    );

    expect(monacoLog.treeRequests.at(-1)).toBe("file:///client.ts");
    const range = {
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 3,
      endColumn: 1,
    };
    expect(symbols).toMatchObject([
      {
        name: "Counter",
        kind: 4,
        containerName: undefined,
        range,
        selectionRange: range,
        children: [
          // TypeScript's "constructor" kind is no key of the table, so it is
          // a variable, never `Object` from an object's prototype
          { name: "constructor", kind: 12, containerName: "Counter" },
          {
            name: "increment",
            kind: 5,
            containerName: "Counter",
            children: [{ name: "step", kind: 11, containerName: "increment" }],
          },
        ],
      },
      { name: "main", kind: 12 },
    ]);
  });

  it("maps every kind Monaco's table maps", async () => {
    const kinds = {
      module: 1,
      class: 4,
      enum: 9,
      interface: 10,
      method: 5,
      property: 6,
      getter: 6,
      setter: 6,
      var: 12,
      const: 12,
      "local var": 12,
      function: 11,
      "local function": 11,
    };
    monacoLog.tree = node({
      text: "<global>",
      kind: "script",
      start: 0,
      childItems: Object.keys(kinds).map((kind, i) =>
        node({ text: kind, kind, start: i })
      ),
    });

    const symbols = await typescriptProvider.provideDocumentSymbols(
      liveModel()
    );

    expect(
      Object.fromEntries((symbols ?? []).map((s) => [s.name, s.kind]))
    ).toEqual(kinds);
  });

  it("returns nothing for a model disposed while the worker loads", async () => {
    monacoLog.treeRequests = [];
    expect(
      await typescriptProvider.provideDocumentSymbols(modelDisposedAt(1))
    ).toBeUndefined();
    expect(monacoLog.treeRequests).toEqual([]);
  });

  it("returns nothing for a model disposed while the tree loads", async () => {
    monacoLog.tree = node({
      text: "<global>",
      kind: "script",
      start: 0,
      childItems: [],
    });
    expect(
      await typescriptProvider.provideDocumentSymbols(modelDisposedAt(2))
    ).toBeUndefined();
  });

  it("returns nothing when the worker has no tree", async () => {
    monacoLog.tree = undefined;
    expect(
      await typescriptProvider.provideDocumentSymbols(liveModel())
    ).toBeUndefined();
  });
});
