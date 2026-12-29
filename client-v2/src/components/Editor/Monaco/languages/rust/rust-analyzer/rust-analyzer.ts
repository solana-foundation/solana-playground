// @ts-nocheck
import type { WorldState } from "@solana-playground/rust-analyzer";
import * as monaco from "monaco-editor";

import { createLogger } from "@/shared/lib/logger";
import { timeoutSignal } from "@/shared/lib/timeout-signal";

import {
  AsyncMethods,
  Disposable,
  PgCommon,
  PgExplorer,
} from "../../../../../../utils";
import { importTypes } from "../../common";
import { crateLoadersWith, type CrateStatus } from "./crate-loads";
import { heldTextWith } from "./held-text";
import { PgAnalyzerStatus, trackStartWith } from "./status";
import { callsWith, quietWhenDown } from "./worker-calls";

const log = createLogger("editor:rust-analyzer");

/** Monaco language id for Rust */
const LANGUAGE_ID = "rust";

/** What each crate has been loaded as; see `CrateStatus` */
// TODO(HOO-2754): key crates by name and version so renamed and multi-version dependencies resolve generally
const cachedNames: Map<string, CrateStatus> = new Map();

/** Rust Analyzer world state */
let state: AsyncMethods<WorldState>;

/** Tracks which text the analyzer holds; see `heldTextWith` */
const heldText = heldTextWith((path, text) => state.update(path, text));

/** Generated crates that load only as a dependency of another crate, such as proc macros */
let transitiveCrates: string[] = [];

/**
 * Initialize Rust Analyzer WASM.
 *
 * Steps:
 * 1. Create a worker thread
 * 2. Initialize Rust Analyzer with default crates
 * 3. Load the current workspace in Rust Analyzer
 * 4. Load the necessary crates and set diagnostics
 *
 * @returns a disposable to dispose all events
 */
export const initRustAnalyzer = (): Promise<Disposable> => {
  // The thread pool shares memory with its workers, which the browser only
  // allows on a cross-origin isolated page (COOP + COEP, see `vercel.json`).
  // Without it the worker fails every attempt, never reports ready, and the
  // retry below spawns another 9MB worker every interval, forever.
  if (!window.crossOriginIsolated) {
    log.warn("Rust Analyzer disabled: the page is not crossOriginIsolated");
  }
  // TODO(HOO-2483): a start that throws after the worker came up leaves the
  // listeners of its finished steps running, and the worker too unless a panic
  // stopped it (`onDown`); the indicator's Reload is the recovery until the
  // start can be torn down step by step
  return trackStartWith(startRustAnalyzer)(window.crossOriginIsolated);
};

/** Loads of the default crates before Rust Analyzer gives up for the session */
const DEFAULT_CRATES_ATTEMPTS = 3;
const DEFAULT_CRATES_RETRY_MS = 2000;

/** Everything `initRustAnalyzer` does once the page can run the analyzer */
const startRustAnalyzer = async (): Promise<Disposable> => {
  // Fetched before the worker, so a checkout that never generated them (no
  // Rust toolchain, see `generate-default-crates`) spawns no 9MB worker
  let defaultCrates: string[] | undefined;
  // A missing file is a checkout without them, for good; anything else (a
  // 5xx, a dropped connection) gets two more tries before the session goes
  // without the analyzer, and is reported
  for (let attempt = 1; defaultCrates === undefined; attempt++) {
    try {
      defaultCrates = await Promise.all([
        PgCommon.fetchText("/crates/core.rs"),
        PgCommon.fetchText("/crates/alloc.rs"),
        PgCommon.fetchText("/crates/std.rs"),
      ]);
    } catch (e) {
      if (PgCommon.isFileMissing(e)) {
        log.warn(
          "Rust Analyzer disabled: the default crates are missing (`yarn generate-default-crates`)",
          { context: { error: e } }
        );
        return { dispose: () => {} };
      }
      if (attempt === DEFAULT_CRATES_ATTEMPTS) {
        log.error("Rust Analyzer disabled: the default crates did not load", {
          context: { error: e },
          report: true,
        });
        return { dispose: () => {} };
      }
      await PgCommon.sleep(DEFAULT_CRATES_RETRY_MS);
    }
  }

  // Creating thread pool with `wasm-bindgen-rayon` sometimes hangs forever for
  // unknown reasons. Retry until success in order to mitigate this problem.
  // The try interval should take into account the initial download time of the
  // Rust Analyzer WASM files(~9MB) on slower connections.
  const worker = await PgCommon.tryUntilSuccess(createWorker, 10000);
  state = worker.state;

  // A Rust panic leaves the analyzer unusable (`answerWith`). During the
  // start, an awaited call that panics rejects at once, and the start throws
  // there (the listeners of finished steps stay: TODO(HOO-2483) above); a panic
  // no awaited call saw is kept, and the start throws it at its end. Either way
  // `trackStartWith` reports it once. After the start, the analyzer is
  // stopped here and reported once.
  // TODO(HOO-2483): no test covers either branch
  let stop: (() => void) | undefined;
  let downDuringStart: Error | undefined;
  worker.onDown((e) => {
    worker.terminate();
    if (!stop) {
      downDuringStart = e;
      return;
    }
    stop();
    log.error(e, { report: true, context: { what: "Rust Analyzer panicked" } });
    PgAnalyzerStatus.set({ kind: "failed" });
  });

  transitiveCrates = await fetchTransitiveCrates();

  // Initialize and load the default crates
  await state.loadDefaultCrates(...defaultCrates);

  // Runs again when the set of files can change. `executeInitial` listens
  // before the first load: the `update` calls that follow it, here and in
  // `importTypes`, can wait on crate downloads, and files change meanwhile
  const { dispose: disposeLoadProject } = await PgCommon.executeInitial(
    (cb) =>
      PgCommon.batchChanges(cb, [
        PgExplorer.onDidInit,
        PgExplorer.onDidSwitchWorkspace,
        PgExplorer.onDidCreateItem,
        PgExplorer.onDidDeleteItem,
        PgExplorer.onDidRenameItem,
        // Another tab's changes
        PgExplorer.onDidReloadFiles,
      ]),
    () => loadProject(savedText)
  );

  // Import crates when necessary
  const { dispose: disposeImportTypes } = await importTypes(
    update,
    LANGUAGE_ID
  );

  // Text typed before `importTypes` listened fires no event above: without
  // this, a file edited during the start and left for another keeps its old text
  await loadProject(typedText);

  // Registered last, once the workspace files are loaded. The editor's text
  // still runs ahead of the analyzer's later on, so every provider asks through
  // `heldText.askWith`: a position past the analyzer's text is a panic
  const { dispose: disposeProviders } = registerProviders();

  stop = () => {
    disposeLoadProject();
    disposeImportTypes();
    disposeProviders();
  };
  if (downDuringStart) {
    stop();
    throw downDuringStart;
  }
  return { dispose: stop };
};

/**
 * Create Rust Analyzer web worker.
 *
 * @returns once the worker is ready: the world state's methods as calls to
 * the worker, `onDown` for a panic (`callsWith`), and `terminate`
 */
const createWorker = () => {
  const worker = new Worker(new URL("./worker.ts", import.meta.url));
  const calls = callsWith((call) => worker.postMessage(call));

  const proxyHandler = {
    get: (target, prop, receiver) => {
      if (prop === "then") return Reflect.get(target, prop, receiver);
      return (...args) => calls.call(prop, args);
    },
  };

  let resolve;
  worker.onmessage = (ev) => {
    if (ev.data.id === "ra-worker-ready") {
      resolve({
        state: new Proxy({}, proxyHandler),
        onDown: calls.onDown,
        terminate: () => worker.terminate(),
      });
      return;
    }

    calls.receive(ev.data);
  };

  return new Promise((res) => {
    resolve = res;
  });
};

/**
 * Fetch the transitive crate names `generate-crates.mjs` writes.
 *
 * @returns the names, or an empty list when the file is missing or malformed
 */
const fetchTransitiveCrates = async (): Promise<string[]> => {
  const url = "/crates/transitive.json";
  let names: unknown;
  try {
    names = JSON.parse(await PgCommon.fetchText(url));
  } catch (e) {
    // The SPA fallback answers a missing file with `index.html`
    log.warn(
      `Rust Analyzer: ${url} did not load, proc macros stay unresolved`,
      { context: { error: e } }
    );
    return [];
  }

  if (!Array.isArray(names)) {
    log.warn(
      `Rust Analyzer: ${url} is not a JSON array, proc macros stay unresolved`
    );
    return [];
  }

  return names;
};

/** A file's text in the explorer */
const savedText = (path: string) => PgExplorer.getFileContent(path);

/**
 * A file's text in the editor, which autosave has up to 500 ms to store. Not
 * for `onDidReloadFiles`: it fires before the editor drops its old texts.
 */
const typedText = (path: string) =>
  PgExplorer.editorBuffers?.read(path) ?? savedText(path);

/**
 * Load the open project's name and files, then the open model's text.
 *
 * @param textOf where a file's text comes from
 */
const loadProject = async (textOf: typeof savedText) => {
  // No name when no project is open: the last one was just deleted
  if (PgExplorer.isTemporary || PgExplorer.currentWorkspaceName) {
    await state.setLocalCrateName(
      PgCommon.toSnakeCase(PgExplorer.currentWorkspaceName ?? "solpg")
    );
  }

  // Also without a `lib.rs`: the last project's files must go
  await loadLocalFiles(textOf);

  const model = monaco.editor.getEditors()[0]?.getModel();
  if (model) await update(model);
};

/** Load all local Rust files in the workspace. */
const loadLocalFiles = async (textOf: typeof savedText) => {
  const files = Object.keys(PgExplorer.files)
    .filter((path) => path.endsWith(".rs"))
    .map((path) => [path, textOf(path)]);
  heldText.replaceFiles(files.map(([path]) => path));
  await state.loadLocalFiles(files);
};

/**
 * Jobs:
 * - Load crates when necessary based on the model content
 * - Set model markers for diagnostics
 *
 * @param model monaco editor model
 */
const update = async (model: monaco.editor.IModel) => {
  // The model goes with its project (the last one deleted, a switch) while
  // an update awaits the worker; reading it then throws "Model is disposed!"
  if (model.isDisposed()) return;
  const crateImportPromises = CRATES.importable
    .map((crate) => {
      const status = cachedNames.get(crate);
      if (status === "full" || status === "missing") return undefined;

      // eslint-disable-next-line security/detect-non-literal-regexp -- a crate name from CRATES, `\w` characters only
      if (new RegExp(`${crate}::`, "gm").test(model.getValue())) {
        return crates.full(crate);
      } else if (status !== "empty") {
        return crates.empty(crate);
      } else {
        return undefined;
      }
    })
    .filter(PgCommon.isNonNullish);
  if (crateImportPromises.length) {
    await Promise.all(crateImportPromises);
  }

  if (model.isDisposed()) return;
  const { diagnostics } = await heldText.send(model);
  if (model.isDisposed()) return;
  monaco.editor.setModelMarkers(model, LANGUAGE_ID, diagnostics);
};

/**
 * How long a crate file may take before its load gives up and is retried on
 * the next use. Every overlapping ask waits on the one fetch, so a request the
 * network never answers would otherwise hold up diagnostics for good. A guard
 * against a hang, not a speed limit.
 */
const CRATE_FETCH_MS = 60_000;

/** How a crate is loaded into the analyzer; see `crate-loads` */
const crates = crateLoadersWith({
  cachedNames,
  // A fresh signal per request: the time limit starts when the fetch does
  fetchText: (url) =>
    PgCommon.fetchTextWith({ signal: timeoutSignal(CRATE_FETCH_MS) })(url),
  // `state` is set once the worker is up, before any crate is asked for
  loadIntoAnalyzer: ({ name, code, manifest, transitive }) =>
    code === undefined
      ? state.loadDependency(name)
      : state.loadDependency(name, code, manifest, !!transitive),
  // A statement body: `CRATES` is replaced by an object literal at build
  // time, which an expression body would parse as a block
  isImportable: (name) => {
    return CRATES.importable.includes(name);
  },
  isTransitive: (name) => transitiveCrates.includes(name),
  isFileMissing: (error) => PgCommon.isFileMissing(error),
  warn: (message, error) => log.warn(message, { context: { error } }),
});

/**
 * Registers a Rust provider whose calls answer nothing once the analyzer is
 * down (`quietWhenDown`)
 *
 * @param register a `monaco.languages.register*Provider` function
 * @param provider the provider
 * @returns the registration's disposable
 */
const registerQuietly = (register, provider) =>
  register(LANGUAGE_ID, quietWhenDown(provider));

/**
 * Register editor providers.
 *
 * @returns a disposable to remove all registered providers
 */
const registerProviders = (): Disposable => {
  const disposables = [
    registerQuietly(monaco.languages.registerHoverProvider, {
      provideHover: async (model, pos) => {
        return await heldText.askWith(model)(() =>
          state.hover(pos.lineNumber, pos.column)
        );
      },
    }),

    registerQuietly(monaco.languages.registerCodeLensProvider, {
      provideCodeLenses: async (model) => {
        const codeLenses = await heldText.askWith(model)(() =>
          state.codeLenses()
        );
        if (!codeLenses) return;
        return {
          lenses: codeLenses.map(({ range, command }) => {
            const position = {
              column: range.startColumn,
              lineNumber: range.startLineNumber,
            };

            const references = command.positions.map((pos) => ({
              range: pos,
              uri: model.uri,
            }));
            return {
              range,
              command: {
                id: command.id,
                title: command.title,
                arguments: [model.uri, position, references],
              },
            };
          }),
          dispose: () => {},
        };
      },
    }),

    registerQuietly(monaco.languages.registerReferenceProvider, {
      // eslint-disable-next-line max-params -- Monaco defines the provider's signature
      provideReferences: async (model, pos, { includeDeclaration }) => {
        const references = await heldText.askWith(model)(() =>
          state.references(pos.lineNumber, pos.column, includeDeclaration)
        );
        if (references) {
          return references.map(({ range }) => ({ uri: model.uri, range }));
        }
      },
    }),

    registerQuietly(monaco.languages.registerInlayHintsProvider, {
      provideInlayHints: async (model) => {
        const hints = await heldText.askWith(model)(() => state.inlayHints());
        if (!hints) return;
        return {
          hints: hints.map((hint) => {
            switch (hint.hintType) {
              case 1:
                return {
                  kind: monaco.languages.InlayHintKind.Type,
                  position: {
                    column: hint.range.endColumn,
                    lineNumber: hint.range.endLineNumber,
                  },
                  label: `: ${hint.label}`,
                };

              case 2:
                return {
                  kind: monaco.languages.InlayHintKind.Parameter,
                  position: {
                    column: hint.range.startColumn,
                    lineNumber: hint.range.startLineNumber,
                  },
                  label: `${hint.label}: `,
                  paddingRight: true,
                };

              default:
                throw new Error("Unknown hint type:", hint.hintType);
            }
          }),
          dispose: () => {},
        };
      },
    }),

    registerQuietly(monaco.languages.registerDocumentHighlightProvider, {
      provideDocumentHighlights: async (model, pos) => {
        return await heldText.askWith(model)(() =>
          state.references(pos.lineNumber, pos.column, true)
        );
      },
    }),

    registerQuietly(monaco.languages.registerRenameProvider, {
      // eslint-disable-next-line max-params -- Monaco defines the provider's signature
      provideRenameEdits: async (model, pos, newName) => {
        const edits = await heldText.askWith(model)(() =>
          state.rename(pos.lineNumber, pos.column, newName)
        );
        if (edits) {
          return {
            edits: edits.map((edit) => ({
              resource: model.uri,
              textEdit: edit,
            })),
          };
        }
      },
      resolveRenameLocation: async (model, pos) => {
        return await heldText.askWith(model)(() =>
          state.prepareRename(pos.lineNumber, pos.column)
        );
      },
    }),

    registerQuietly(monaco.languages.registerCompletionItemProvider, {
      triggerCharacters: [".", ":", "="],
      provideCompletionItems: async (model, pos) => {
        const suggestions = await heldText.askWith(model)(() =>
          state.completions(pos.lineNumber, pos.column)
        );
        if (suggestions) return { suggestions };
      },
    }),

    registerQuietly(monaco.languages.registerSignatureHelpProvider, {
      signatureHelpTriggerCharacters: ["(", ","],
      provideSignatureHelp: async (model, pos) => {
        const value = await heldText.askWith(model)(() =>
          state.signatureHelp(pos.lineNumber, pos.column)
        );
        if (value) return { value, dispose: () => {} };
      },
    }),

    registerQuietly(monaco.languages.registerDefinitionProvider, {
      provideDefinition: async (model, pos) => {
        const list = await heldText.askWith(model)(() =>
          state.definition(pos.lineNumber, pos.column)
        );
        if (list) return list.map((def) => ({ ...def, uri: model.uri }));
      },
    }),

    registerQuietly(monaco.languages.registerTypeDefinitionProvider, {
      provideTypeDefinition: async (model, pos) => {
        const list = await heldText.askWith(model)(() =>
          state.typeDefinition(pos.lineNumber, pos.column)
        );
        if (list) return list.map((def) => ({ ...def, uri: model.uri }));
      },
    }),

    registerQuietly(monaco.languages.registerImplementationProvider, {
      provideImplementation: async (model, pos) => {
        const list = await heldText.askWith(model)(() =>
          state.goToImplementation(pos.lineNumber, pos.column)
        );
        if (list) return list.map((def) => ({ ...def, uri: model.uri }));
      },
    }),

    registerQuietly(monaco.languages.registerDocumentSymbolProvider, {
      provideDocumentSymbols: async (model) => {
        return await heldText.askWith(model)(() => state.documentSymbols());
      },
    }),

    registerQuietly(monaco.languages.registerOnTypeFormattingEditProvider, {
      autoFormatTriggerCharacters: [".", "="],
      // eslint-disable-next-line max-params -- Monaco defines the provider's signature
      provideOnTypeFormattingEdits: async (model, pos, ch) => {
        return await heldText.askWith(model)(() =>
          state.typeFormatting(pos.lineNumber, pos.column, ch)
        );
      },
    }),

    registerQuietly(monaco.languages.registerFoldingRangeProvider, {
      provideFoldingRanges: async (model) => {
        return await heldText.askWith(model)(() => state.foldingRanges());
      },
    }),
  ];

  return { dispose: () => disposables.forEach(({ dispose }) => dispose()) };
};
