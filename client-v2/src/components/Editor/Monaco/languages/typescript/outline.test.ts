import { describe, expect, it, vi } from "vitest";

const { languages } = vi.hoisted(() => {
  const defaults = () => {
    const d = {
      modeConfiguration: { documentSymbols: true, hovers: true },
      setModeConfiguration: vi.fn((c: object) => {
        d.modeConfiguration = c as typeof d.modeConfiguration;
      }),
    };
    return d;
  };
  return {
    languages: {
      SymbolKind: {
        Module: 1,
        Class: 4,
        Method: 5,
        Function: 11,
        Variable: 12,
      },
      registerDocumentSymbolProvider: vi.fn(() => ({ dispose: () => {} })),
      typescript: {
        typescriptDefaults: defaults(),
        javascriptDefaults: defaults(),
        getTypeScriptWorker: vi.fn(),
        getJavaScriptWorker: vi.fn(),
      },
    },
  };
});

vi.mock("monaco-editor", () => ({ languages }));

import { convertNavigationTree, initOutline } from "./outline";

const span = (start: number, length: number) => [{ start, length }];
const toRange = (s: { start: number; length: number }) => ({
  startLineNumber: s.start,
  startColumn: 1,
  endLineNumber: s.start + s.length,
  endColumn: 1,
});

describe("convertNavigationTree", () => {
  // Monaco 0.37.1's own converter reads its result inside the result's
  // initializer, so this input threw "Cannot access 'p' before
  // initialization" in production (SOLANA-PLAYGROUND-4S, HOO-3168)
  it("converts nested symbols and names each child's container", () => {
    const tree = {
      text: "<global>",
      kind: "script",
      spans: span(0, 100),
      childItems: [
        {
          text: "Counter",
          kind: "class",
          spans: span(1, 50),
          childItems: [
            {
              text: "increment",
              kind: "method",
              spans: span(2, 10),
              childItems: [
                { text: "step", kind: "local function", spans: span(3, 2) },
              ],
            },
          ],
        },
        { text: "main", kind: "unknown-kind", spans: span(60, 5) },
      ],
    };

    const symbols = convertNavigationTree(toRange, tree);

    expect(symbols).toHaveLength(2);
    const [counter, main] = symbols;
    expect(counter).toMatchObject({
      name: "Counter",
      kind: 4,
      containerName: undefined,
      range: toRange({ start: 1, length: 50 }),
      selectionRange: toRange({ start: 1, length: 50 }),
    });
    const increment = counter.children?.[0];
    expect(increment).toMatchObject({
      name: "increment",
      kind: 5,
      containerName: "Counter",
    });
    expect(increment?.children?.[0]).toMatchObject({
      name: "step",
      kind: 11,
      containerName: "increment",
    });
    // An unknown kind falls back to a variable, as Monaco's table does
    expect(main.kind).toBe(12);
  });

  it("returns no symbols for an empty tree", () => {
    expect(
      convertNavigationTree(toRange, { text: "", kind: "", spans: [] })
    ).toEqual([]);
  });
});

describe("initOutline", () => {
  it("swaps Monaco's broken symbol provider for ours, once", () => {
    initOutline();
    initOutline();

    const { typescriptDefaults, javascriptDefaults } = languages.typescript;
    for (const d of [typescriptDefaults, javascriptDefaults]) {
      expect(d.setModeConfiguration).toHaveBeenCalledTimes(1);
      // Only symbols are switched off; every other feature stays as it was
      expect(d.modeConfiguration).toEqual({
        documentSymbols: false,
        hovers: true,
      });
    }
    expect(languages.registerDocumentSymbolProvider).toHaveBeenCalledTimes(2);
    expect(
      languages.registerDocumentSymbolProvider.mock.calls.map(
        (c: unknown[]) => c[0]
      )
    ).toEqual(["typescript", "javascript"]);
  });
});
