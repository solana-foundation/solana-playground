import * as monaco from "monaco-editor";

/** The part of TypeScript's `getNavigationTree` answer the outline reads */
interface NavigationTree {
  text: string;
  kind: string;
  spans: TextSpan[];
  childItems?: NavigationTree[];
}

interface TextSpan {
  start: number;
  length: number;
}

/**
 * TypeScript's navigation kinds as Monaco's own adapter maps them
 * (`outlineTypeTable` in `monaco-editor/esm/vs/language/typescript/tsMode.js`);
 * any other kind is shown as a variable, as there.
 */
const kindOf = (kind: string): monaco.languages.SymbolKind => {
  const { SymbolKind } = monaco.languages;
  const table: Record<string, monaco.languages.SymbolKind> = {
    module: SymbolKind.Module,
    class: SymbolKind.Class,
    enum: SymbolKind.Enum,
    interface: SymbolKind.Interface,
    method: SymbolKind.Method,
    property: SymbolKind.Property,
    getter: SymbolKind.Property,
    setter: SymbolKind.Property,
    var: SymbolKind.Variable,
    const: SymbolKind.Variable,
    "local var": SymbolKind.Variable,
    function: SymbolKind.Function,
    "local function": SymbolKind.Function,
  };
  return table[kind] ?? SymbolKind.Variable;
};

/**
 * Convert a navigation tree into document symbols, each child naming its
 * parent as its container.
 *
 * Monaco 0.37.1's `OutlineAdapter` does the same, but reads the symbol it is
 * building inside that symbol's own initializer, so any nested symbol threw
 * "Cannot access 'p' before initialization" (minified) in production
 * (SOLANA-PLAYGROUND-4S, HOO-3168). Here the parent's name is passed down.
 */
export const convertNavigationTree = (
  toRange: (span: TextSpan) => monaco.IRange,
  root: NavigationTree
): monaco.languages.DocumentSymbol[] => {
  const convert =
    (containerName: string | undefined) =>
    (item: NavigationTree): monaco.languages.DocumentSymbol => {
      const range = toRange(item.spans[0]);
      return {
        name: item.text,
        detail: "",
        kind: kindOf(item.kind),
        range,
        selectionRange: range,
        tags: [],
        children: item.childItems?.map(convert(item.text)),
        containerName,
      };
    };
  return root.childItems?.map(convert(undefined)) ?? [];
};

type WorkerGetter = () => Promise<
  (
    ...uris: monaco.Uri[]
  ) => Promise<monaco.languages.typescript.TypeScriptWorker>
>;

const providerFor = (
  getWorker: WorkerGetter
): monaco.languages.DocumentSymbolProvider => ({
  provideDocumentSymbols: async (model) => {
    const resource = model.uri;
    const worker = await (await getWorker())(resource);
    if (model.isDisposed()) return;
    const root: NavigationTree | undefined = await worker.getNavigationTree(
      resource.toString()
    );
    if (!root || model.isDisposed()) return;
    const toRange = (span: TextSpan) =>
      monaco.Range.fromPositions(
        model.getPositionAt(span.start),
        model.getPositionAt(span.start + span.length)
      );
    return convertNavigationTree(toRange, root);
  },
});

let isInitialized = false;

/**
 * Replace Monaco's TypeScript and JavaScript document symbol provider (Go to
 * Symbol, Ctrl+Shift+O) with one that handles nested symbols; see
 * `convertNavigationTree` for why. Only `documentSymbols` is switched off in
 * the mode configuration, so every other language feature stays Monaco's.
 *
 * Drop this when Monaco is upgraded to a version whose `OutlineAdapter` no
 * longer reads `result2` in its own initializer.
 */
export const initOutline = () => {
  if (isInitialized) return;
  isInitialized = true;

  const { typescript } = monaco.languages;
  const languages = [
    [
      "typescript",
      typescript.typescriptDefaults,
      typescript.getTypeScriptWorker,
    ],
    [
      "javascript",
      typescript.javascriptDefaults,
      typescript.getJavaScriptWorker,
    ],
  ] as const;
  for (const [languageId, defaults, getWorker] of languages) {
    defaults.setModeConfiguration({
      ...defaults.modeConfiguration,
      documentSymbols: false,
    });
    monaco.languages.registerDocumentSymbolProvider(
      languageId,
      providerFor(getWorker)
    );
  }
};
