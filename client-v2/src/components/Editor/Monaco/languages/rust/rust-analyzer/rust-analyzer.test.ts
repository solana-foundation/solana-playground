import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkerCall, WorkerReply } from "./worker-answer";

type Provider = Record<string, (...args: unknown[]) => Promise<unknown>>;

const { editor, languages, providers } = vi.hoisted(() => {
  const registered = new Map<string, Provider>();
  return {
    providers: registered,
    editor: {
      openModel: undefined as unknown,
      getEditors: () => [
        {
          getModel: () => editor.openModel,
          onDidChangeModel: () => ({ dispose: () => {} }),
        },
      ],
      onDidCreateEditor: () => ({ dispose: () => {} }),
      setModelMarkers: () => {},
    },
    /** Keeps the provider of every `register*Provider` under that function's name */
    languages: new Proxy(
      {},
      {
        get: (_, name: string) => (_language: string, provider: Provider) => {
          registered.set(name, provider);
          return { dispose: () => registered.delete(name) };
        },
      }
    ),
  };
});

vi.mock("monaco-editor", () => ({ editor, languages }));
// The wasm packages are built separately and absent from a plain checkout
vi.mock("../../../../../../utils/package", () => ({ PgPackage: {} }));

/** The crate files asked for; none is answered until `answerCrates` */
const crateRequests: string[] = [];
let answerCrates = () => {};

/** What the analyzer runs on each explorer event */
const explorerListeners = {
  onDidInit: [] as (() => unknown)[],
  onDidCreateItem: [] as (() => unknown)[],
  onDidDeleteItem: [] as (() => unknown)[],
  onDidRenameItem: [] as (() => unknown)[],
  onDidReloadFiles: [] as (() => unknown)[],
  onDidSwitchWorkspace: [] as (() => unknown)[],
};
type ExplorerEvent = keyof typeof explorerListeners;
const explorerEvents = Object.keys(explorerListeners) as ExplorerEvent[];

const fire = (event: ExplorerEvent) => {
  for (const cb of explorerListeners[event]) cb();
};

/** What the editor holds and autosave has not stored yet, by path */
const unsavedTexts = new Map<string, string>();

/** Gives the real `utils` the test's files and crate requests; no network or stored workspace */
const stubUtils = async (files: Record<string, string>) => {
  // `resetModules` gives every test its own copy, so the spies go on that one
  const { PgCommon, PgExplorer } = await import("../../../../../../utils");
  vi.spyOn(PgCommon, "fetchText").mockImplementation((url) =>
    Promise.resolve(url.endsWith(".json") ? "[]" : "")
  );
  const cratesAnswered = new Promise<string>((resolve) => {
    answerCrates = () => resolve("");
  });
  vi.spyOn(PgCommon, "fetchTextWith").mockReturnValue((url) => {
    crateRequests.push(url);
    return cratesAnswered;
  });
  vi.spyOn(PgExplorer, "isTemporary", "get").mockReturnValue(true);
  // Read on every call, so a test can change `files` while the analyzer runs
  vi.spyOn(PgExplorer, "files", "get").mockImplementation(() =>
    Object.fromEntries(
      Object.entries(files).map(([path, content]) => [path, { content }])
    )
  );
  vi.spyOn(PgExplorer, "editorBuffers", "get").mockReturnValue({
    read: (path) => unsavedTexts.get(path),
    write: () => {},
    discard: () => {},
  });
  for (const event of explorerEvents) {
    vi.spyOn(PgExplorer, event).mockImplementation((cb: () => unknown) => {
      explorerListeners[event].push(cb);
      return { dispose: () => {} };
    });
  }
};

/** Every method the worker was called with */
const calledMethods: string[] = [];

/** Runs once, when the worker gets the first `update`: the files are loaded, the start is not done */
let duringStart: (() => void) | undefined;

/** The files the worker holds */
let heldFiles = new Map<string, string>();

/** The texts `references` was answered from */
const answeredFrom: { path: string; text: string }[] = [];

/**
 * A worker that holds texts the way `WorldState` does: an `update` of a path
 * it was never given is ignored, and a position past its text is a panic
 */
class FakeWorker {
  onmessage?: (ev: { data: unknown }) => void;
  private files = new Map<string, string>();
  private openPath = "/src/lib.rs";

  constructor() {
    queueMicrotask(() => this.onmessage?.({ data: { id: "ra-worker-ready" } }));
  }

  terminate() {}

  postMessage({ id, method, args }: WorkerCall) {
    calledMethods.push(method);
    const reply = this.answerWith(id)(method, args);
    queueMicrotask(() => this.onmessage?.({ data: reply }));
  }

  private answerWith =
    (id: number) =>
    (method: string, args: unknown[]): WorkerReply => {
      if (method === "loadLocalFiles") {
        this.files = new Map(args[0] as [string, string][]);
        heldFiles = this.files;
      }
      if (method === "update") {
        duringStart?.();
        duringStart = undefined;
        const [path, content] = args as [string, string];
        if (this.files.has(path)) {
          this.openPath = path;
          this.files.set(path, `${content}\n`);
        }
        return { id, kind: "result", result: { diagnostics: [] } };
      }
      if (method === "references") {
        // Every text here is one line, so the offset is `column - 1`
        const [, column] = args as [number, number];
        const text = this.files.get(this.openPath) ?? "";
        if (column - 1 > text.length) {
          return { id, kind: "down", message: "references: Bad offset" };
        }
        answeredFrom.push({ path: this.openPath, text });
        return { id, kind: "result", result: [] };
      }
      // `loadDependency` answers with the crates it needs next
      const result = method === "loadDependency" ? [] : undefined;
      return { id, kind: "result", result };
    };
}

const modelOf = (path: string, initialText: string) => {
  let text = initialText;
  let version = 1;
  const listeners = new Set<() => void>();
  return {
    uri: { path },
    getLanguageId: () => "rust",
    isDisposed: () => false,
    getValue: () => text,
    getVersionId: () => version,
    onDidChangeContent: (cb: () => void) => {
      listeners.add(cb);
      return { dispose: () => listeners.delete(cb) };
    },
    type(next: string) {
      text = next;
      version += 1;
      for (const cb of listeners) cb();
    },
  };
};

/** Asks what Monaco asks after a click: the uses of the name at the cursor */
const highlightWith = (column: number) => (model: unknown) =>
  providers
    .get("registerDocumentHighlightProvider")
    ?.provideDocumentHighlights(model, { lineNumber: 1, column });

/** `batchChanges` reloads the files from a timer of 0 ms */
const filesReloaded = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("initRustAnalyzer", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("Worker", FakeWorker);
    // `utils` reads it as it loads; only webpack defines it
    vi.stubGlobal("GLOBAL_SETTINGS", { default: {} });
    vi.stubGlobal("CRATES", { importable: ["anchor_lang"] });
    vi.stubGlobal("crossOriginIsolated", true);
    providers.clear();
    crateRequests.length = 0;
    for (const event of explorerEvents) explorerListeners[event].length = 0;
    duringStart = undefined;
    unsavedTexts.clear();
    answeredFrom.length = 0;
    calledMethods.length = 0;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Starts the analyzer on `files`, with `/src/lib.rs` open */
  const startWith = async (files: Record<string, string>) => {
    await stubUtils(files);
    const model = modelOf("/src/lib.rs", files["/src/lib.rs"]);
    editor.openModel = model;
    const { initRustAnalyzer } = await import("./rust-analyzer");
    const { PgAnalyzerStatus } = await import("./status");
    await initRustAnalyzer();
    expect(PgAnalyzerStatus.get()).toEqual({ kind: "ready" });
    return { model, getStatus: PgAnalyzerStatus.get };
  };

  // SOLANA-PLAYGROUND-4Z: a click in the editor while the crates downloaded
  it("answers a click on text typed while a crate still loads", async () => {
    const { model, getStatus } = await startWith({ "/src/lib.rs": "mod a;" });
    const typed = "use anchor_lang::prelude::*;";
    model.type(typed);
    expect(crateRequests).toContain("/crates/anchor_lang.rs");

    await expect(highlightWith(28)(model)).resolves.toEqual([]);

    expect(getStatus()).toEqual({ kind: "ready" });
    expect(answeredFrom).toEqual([{ path: "/src/lib.rs", text: `${typed}\n` }]);
  });

  it("answers for the file asked about, not the one the analyzer had open", async () => {
    const text = "fn a_much_longer_file() {}";
    const { getStatus } = await startWith({
      "/src/lib.rs": "mod a;",
      "/src/a.rs": text,
    });

    await expect(
      highlightWith(20)(modelOf("/src/a.rs", text))
    ).resolves.toEqual([]);

    expect(getStatus()).toEqual({ kind: "ready" });
    expect(answeredFrom).toEqual([{ path: "/src/a.rs", text: `${text}\n` }]);
  });

  it("answers nothing for a file the analyzer was never given", async () => {
    const { getStatus } = await startWith({ "/src/lib.rs": "mod a;" });

    await expect(
      highlightWith(20)(modelOf("/src/new.rs", "fn a_much_longer_file() {}"))
    ).resolves.toBeUndefined();

    expect(getStatus()).toEqual({ kind: "ready" });
    expect(answeredFrom).toEqual([]);
  });

  // Each provider asks on its own, so one that skips `heldText` would panic alone
  it("asks nothing from any provider about a file the analyzer was never given", async () => {
    await startWith({ "/src/lib.rs": "mod a;" });
    const model = modelOf("/src/new.rs", "fn a_much_longer_file() {}");
    const methods = Array.from(providers).flatMap(([name, provider]) =>
      Object.entries(provider)
        .filter(([key]) => /^(provide|resolve)/.test(key))
        .map(([key, ask]) => ({ name: `${name}.${key}`, ask }))
    );
    expect(methods.length).toBeGreaterThanOrEqual(providers.size);
    calledMethods.length = 0;

    const answers = await Promise.all(
      methods.map(async ({ name, ask }) => ({
        name,
        answer: await ask(model, { lineNumber: 1, column: 20 }, {}),
      }))
    );

    expect(answers.filter(({ answer }) => answer !== undefined)).toEqual([]);
    expect(calledMethods).toEqual([]);
  });

  it("answers from unsaved text after a new file reloads the saved ones", async () => {
    const { model, getStatus } = await startWith({ "/src/lib.rs": "mod a;" });
    const typed = "mod a; fn unsaved_text() {}";
    model.type(typed);
    calledMethods.length = 0;
    fire("onDidCreateItem");
    await filesReloaded();
    expect(calledMethods).toContain("loadLocalFiles");

    await expect(highlightWith(20)(model)).resolves.toEqual([]);

    expect(getStatus()).toEqual({ kind: "ready" });
    expect(answeredFrom).toEqual([{ path: "/src/lib.rs", text: `${typed}\n` }]);
  });

  describe("a change to the files while the analyzer starts", () => {
    const LIB = "/src/lib.rs";
    const OLD = "/src/old.rs";
    const NEW = "/src/new.rs";
    const TEXT = "fn a_much_longer_file() {}";

    /** The paths the analyzer answers for */
    const answeredPaths = async () => {
      for (const path of [LIB, OLD, NEW]) {
        await highlightWith(1)(modelOf(path, TEXT));
      }
      return answeredFrom.map(({ path }) => path);
    };

    it.each<{
      event: ExplorerEvent;
      change: (files: Record<string, string>) => void;
      held: string[];
    }>([
      {
        event: "onDidCreateItem",
        change: (files) => (files[NEW] = TEXT),
        held: [LIB, OLD, NEW],
      },
      {
        event: "onDidDeleteItem",
        change: (files) => delete files[OLD],
        held: [LIB],
      },
      {
        event: "onDidRenameItem",
        change: (files) => {
          delete files[OLD];
          files[NEW] = TEXT;
        },
        held: [LIB, NEW],
      },
      {
        event: "onDidInit",
        change: (files) => (files[NEW] = TEXT),
        held: [LIB, OLD, NEW],
      },
      {
        event: "onDidReloadFiles",
        change: (files) => (files[NEW] = TEXT),
        held: [LIB, OLD, NEW],
      },
      {
        event: "onDidSwitchWorkspace",
        change: (files) => {
          delete files[OLD];
          files[NEW] = TEXT;
        },
        held: [LIB, NEW],
      },
    ])("is known once it is ready: $event", async ({ event, change, held }) => {
      const files: Record<string, string> = { [LIB]: "mod a;", [OLD]: TEXT };
      duringStart = () => {
        change(files);
        fire(event);
      };

      const { getStatus } = await startWith(files);
      await filesReloaded();

      await expect(answeredPaths()).resolves.toEqual(held);
      expect(getStatus()).toEqual({ kind: "ready" });
    });

    it("is known when it comes while the open file's crates download", async () => {
      const files: Record<string, string> = {
        [LIB]: "use anchor_lang::prelude::*;",
        [OLD]: TEXT,
      };
      const started = startWith(files);
      await vi.waitFor(() => expect(crateRequests).not.toEqual([]));
      delete files[OLD];
      files[NEW] = TEXT;
      fire("onDidSwitchWorkspace");
      await filesReloaded();
      answerCrates();
      await started;

      await expect(answeredPaths()).resolves.toEqual([LIB, NEW]);
    });

    // Typing fires no explorer event
    it("is known when it is text typed into a file", async () => {
      const files: Record<string, string> = {
        [LIB]: "mod old;",
        [OLD]: "fn a() {}",
      };
      duringStart = () => {
        files[OLD] = TEXT;
      };

      await startWith(files);

      expect(heldFiles.get(OLD)).toBe(TEXT);
    });

    // Autosave stores typing after 500 ms, and the start can end sooner
    it("is known when it is text not saved yet", async () => {
      const files = { [LIB]: "mod old;", [OLD]: "fn a() {}" };
      duringStart = () => {
        unsavedTexts.set(OLD, TEXT);
      };

      await startWith(files);

      expect(heldFiles.get(OLD)).toBe(TEXT);
      expect(heldFiles.get(LIB)).toContain("mod old;");
    });

    it("is known when `lib.rs` is gone before the first load", async () => {
      const files: Record<string, string> = { [LIB]: "mod a;", [OLD]: TEXT };
      // The default crates are fetched before the analyzer listens to anything
      const started = startWith(files);
      delete files[LIB];
      await started;

      await expect(answeredPaths()).resolves.toEqual([OLD]);
    });
  });

  it("answers nothing for `lib.rs` once it is deleted", async () => {
    const files: Record<string, string> = {
      "/src/lib.rs": "mod a; fn text() {}",
    };
    const { model, getStatus } = await startWith(files);
    await expect(highlightWith(15)(model)).resolves.toEqual([]);
    delete files["/src/lib.rs"];
    fire("onDidDeleteItem");
    await filesReloaded();

    await expect(highlightWith(15)(model)).resolves.toBeUndefined();

    expect(getStatus()).toEqual({ kind: "ready" });
  });
});
