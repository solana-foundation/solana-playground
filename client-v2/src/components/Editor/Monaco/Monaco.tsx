import * as monaco from "monaco-editor";
import { useEffect, useRef, useState } from "react";

import { editorFont } from "@/shared/lib/editor-font";
import { usePgTheme } from "@/shared/lib/hooks/use-pg-theme";
import { useViewport } from "@/shared/lib/hooks/use-viewport";
import { createLogger } from "@/shared/lib/logger";
import { onBeforeStaleReload } from "@/shared/lib/stale-release";

import { isMergeModel } from "../../../features/persistence/ui/merge-editor/scheme";
import {
  useAsyncEffect,
  useKeybind,
  useRenderOnChange,
  useSendAndReceiveCustomEvent,
} from "../../../hooks";
import { resolveColor, TRANSPARENT } from "../../../shared/lib/css-color";
import { isDsCodeColors } from "../../../themes/code-colors";
import {
  PgCommand,
  PgCommon,
  PgEditor,
  PgExplorer,
  PgLanguage,
  PgPackage,
  PgProgramInfo,
  PgSettings,
  PgTerminal,
  PgTheme,
  PgView,
  resolveTextMateTheme,
} from "../../../utils";
import { PgAssistant } from "../../../views/sidebar/assistant/store";
import { SpinnerWithBg } from "../../Loading";
import { createAutosave } from "./autosave";
import { editorBuffersOf } from "./editor-buffers";
import { positionOrReattach } from "./editor-position";
import { initLanguages } from "./languages";
import { initOutline } from "./languages/typescript/outline";
import { createMountOpen } from "./mount-open";
import { leavesFocusElsewhere } from "./open-focus";
import { rewriteRustProgramId } from "./program-id";
import { revealAtThird } from "./reveal-line";

const log = createLogger("editor:monaco");

// Before any TypeScript model exists: Monaco's own outline throws on nested
// symbols (HOO-3168)
initOutline();

/**
 * Monaco paints its own canvas and cannot read CSS variables, so the theme's
 * values are resolved to hex against the current `<html>`. Monaco has no
 * parent to inherit from, so `inherit` is drawn as nothing.
 */
const resolveEditorColors = (colors: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(colors).map(([key, color]) => [
      key,
      color === "inherit" ? TRANSPARENT : resolveColor(color),
    ])
  );

/** The diff and gutter-mark colours of the design system's look */
const DS_DIFF_COLORS = {
  "diffEditor.insertedLineBackground": "var(--code-diff-added-bg)",
  "diffEditor.insertedTextBackground": "var(--code-diff-added-mark)",
  "diffEditor.removedLineBackground": "var(--code-diff-removed-bg)",
  "diffEditor.removedTextBackground": "var(--code-diff-removed-mark)",
  "editorGutter.addedBackground": "var(--code-diff-added-edge)",
  "editorGutter.modifiedBackground": "var(--code-diff-changed-edge)",
  "editorGutter.deletedBackground": "var(--code-diff-removed-edge)",
};

/** Monaco's own scrollbar sizes, which the desktop keeps */
const DESK_SCROLLBAR = {
  verticalScrollbarSize: 14,
  horizontalScrollbarSize: 10,
  verticalSliderSize: 14,
  horizontalSliderSize: 10,
  useShadows: true,
};

/**
 * iOS's: a 3 px slider centred in a 9 px track, so it sits 3 px in, shown
 * only while the code moves (`auto` fades it out once it stops)
 */
const PHONE_SCROLLBAR = {
  vertical: "auto" as const,
  horizontal: "auto" as const,
  verticalScrollbarSize: 9,
  horizontalScrollbarSize: 9,
  verticalSliderSize: 3,
  horizontalSliderSize: 3,
  useShadows: false,
};

const Monaco = () => {
  const [editor, setEditor] = useState<monaco.editor.IStandaloneCodeEditor>();
  const [isThemeSet, setIsThemeSet] = useState(false);

  const monacoRef = useRef<HTMLDivElement>(null);

  // Set default options
  useEffect(() => {
    // Compiler options
    const compilerOptions: monaco.languages.typescript.CompilerOptions = {
      lib: ["es2020"],
      // As scripts run (`TRANSPILE_OPTIONS`): BigInt literals are errors below
      // ES2020, and Kit scripts use them for every amount
      target: monaco.languages.typescript.ScriptTarget.ES2020,
      module: monaco.languages.typescript.ModuleKind.ESNext,
      moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
      allowNonTsExtensions: true,
      allowSyntheticDefaultImports: true,
    };
    monaco.languages.typescript.typescriptDefaults.setCompilerOptions(
      compilerOptions
    );
    monaco.languages.typescript.javascriptDefaults.setCompilerOptions(
      compilerOptions
    );

    // Diagnostic options
    monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions({
      diagnosticCodesToIgnore: [
        1375, // top level await
        2686, // UMD global because of module
      ],
    });
  }, []);

  const theme = usePgTheme();

  // Set theme
  useAsyncEffect(async () => {
    const editorStyles = theme.components.editor;

    // Monaco names its themes in one global registry and rejects spaces
    // ("Illegal theme name!"), so ours are prefixed and kebab-cased
    const monacoThemeName = `pg-${PgCommon.toKebabFromTitle(theme.name)}`;
    monaco.editor.defineTheme(monacoThemeName, {
      base: theme.isDark ? "vs-dark" : "vs",
      inherit: true,
      colors: resolveEditorColors({
        /////////////////////////////// General //////////////////////////////
        foreground: editorStyles.default.color,
        errorForeground: theme.colors.state.error.color,
        descriptionForeground: theme.colors.default.textSecondary,
        focusBorder: PgTheme.alpha(theme.colors.default.primary, "high"),

        /////////////////////////////// Editor ///////////////////////////////
        "editor.foreground": editorStyles.default.color,
        "editor.background": editorStyles.default.bg,
        "editorCursor.foreground": editorStyles.default.cursorColor,
        "editor.lineHighlightBackground": editorStyles.default.activeLine.bg,
        "editor.lineHighlightBorder":
          editorStyles.default.activeLine.borderColor,
        "editor.selectionBackground": editorStyles.default.selection.bg,
        "editor.inactiveSelectionBackground":
          editorStyles.default.searchMatch.bg,
        "editorGutter.background": editorStyles.gutter.bg,
        "editorLineNumber.foreground": editorStyles.gutter.color,
        "editorLineNumber.activeForeground": editorStyles.gutter.activeColor,
        "editorError.foreground": theme.colors.state.error.color,
        "editorWarning.foreground": theme.colors.state.warning.color,
        "editorUnicodeHighlight.border": theme.colors.state.warning.color,

        // Monaco's own defaults are gold and brown brackets, an orange find
        // match and a yellow line round it, which no token reaches
        "editorBracketHighlight.foreground1":
          theme.colors.default.textSecondary,
        "editorBracketHighlight.foreground2":
          theme.highlight.integer.color ?? theme.colors.default.textSecondary,
        "editorBracketHighlight.foreground3":
          theme.highlight.typeName.color ?? theme.colors.default.textSecondary,
        "editorBracketHighlight.unexpectedBracket.foreground":
          theme.colors.state.error.color,
        "editor.findMatchBackground": editorStyles.default.selection.bg,
        "editor.findMatchHighlightBackground":
          editorStyles.default.searchMatch.bg,
        "editor.rangeHighlightBackground": PgTheme.alpha(
          theme.colors.default.textSecondary,
          "low"
        ),
        "editorOverviewRuler.findMatchForeground":
          theme.colors.default.textSecondary,
        "minimap.findMatchHighlight": theme.colors.default.textSecondary,

        // The old look keeps Monaco's own red and green; the design system's
        // look draws added, removed and changed lines in `--code-diff-*`
        ...(isDsCodeColors() ? DS_DIFF_COLORS : {}),

        ////////////////////////////// Dropdown //////////////////////////////
        "dropdown.background": editorStyles.tooltip.bg,
        "dropdown.foreground": editorStyles.tooltip.color,

        /////////////////////////////// Widget ///////////////////////////////
        "editorWidget.background": editorStyles.tooltip.bg,
        "editorHoverWidget.background": editorStyles.tooltip.bg,
        "editorHoverWidget.border": editorStyles.tooltip.borderColor,

        //////////////////////////////// List ////////////////////////////////
        "list.hoverBackground": theme.colors.state.hover.bg!,
        "list.activeSelectionBackground": editorStyles.tooltip.selectedBg,
        "list.activeSelectionForeground": editorStyles.tooltip.selectedColor,
        "list.inactiveSelectionBackground": editorStyles.tooltip.bg,
        "list.inactiveSelectionForeground": editorStyles.tooltip.color,
        "list.highlightForeground": theme.colors.state.info.color,

        //////////////////////////////// Input ///////////////////////////////
        "input.background": theme.components.input.bg!,
        "input.foreground": theme.components.input.color,
        "input.border": theme.components.input.borderColor,
        "inputOption.activeBorder": PgTheme.alpha(
          theme.colors.default.primary,
          "high"
        ),
        "input.placeholderForeground": theme.colors.default.textSecondary,
        "inputValidation.infoBackground": theme.colors.state.info.bg!,
        "inputValidation.infoBorder": theme.colors.state.info.color,
        "inputValidation.warningBackground": theme.colors.state.warning.bg!,
        "inputValidation.warningBorder": theme.colors.state.warning.color,
        "inputValidation.errorBackground": theme.colors.state.error.bg!,
        "inputValidation.errorBorder": theme.colors.state.error.color,

        /////////////////////////////// Minimap //////////////////////////////
        "minimap.background": editorStyles.minimap.bg,
        "minimap.selectionHighlight": editorStyles.minimap.selectionHighlight,

        ////////////////////////////// Peek view /////////////////////////////
        "peekView.border": editorStyles.peekView.borderColor,
        "peekViewTitle.background": editorStyles.peekView.title.bg,
        "peekViewTitleLabel.foreground": editorStyles.peekView.title.labelColor,
        "peekViewTitleDescription.foreground":
          editorStyles.peekView.title.descriptionColor,
        "peekViewEditor.background": editorStyles.peekView.editor.bg,
        "peekViewEditor.matchHighlightBackground":
          editorStyles.peekView.editor.matchHighlightBg,
        "peekViewEditorGutter.background":
          editorStyles.peekView.editor.gutterBg,
        "peekViewResult.background": editorStyles.peekView.result.bg,
        "peekViewResult.lineForeground": editorStyles.peekView.result.lineColor,
        "peekViewResult.fileForeground": editorStyles.peekView.result.fileColor,
        "peekViewResult.selectionBackground":
          editorStyles.peekView.result.selectionBg,
        "peekViewResult.selectionForeground":
          editorStyles.peekView.result.selectionColor,
        "peekViewResult.matchHighlightBackground":
          editorStyles.peekView.result.matchHighlightBg,

        ////////////////////////////// Inlay hint ////////////////////////////
        "editorInlayHint.background": editorStyles.inlayHint.bg,
        "editorInlayHint.foreground": editorStyles.inlayHint.color,
        "editorInlayHint.parameterBackground":
          editorStyles.inlayHint.parameterBg,
        "editorInlayHint.parameterForeground":
          editorStyles.inlayHint.parameterColor,
        "editorInlayHint.typeBackground": editorStyles.inlayHint.typeBg,
        "editorInlayHint.typeForeground": editorStyles.inlayHint.typeColor,
      }),
      rules: [],
    });
    monaco.editor.setTheme(monacoThemeName);

    // Initialize language grammars and configurations
    const textMate = resolveTextMateTheme(
      PgTheme.convertToTextMateTheme(theme),
      resolveColor
    );
    const { dispose } = await PgCommon.transition(() => {
      return initLanguages(textMate);
    });

    setIsThemeSet(true);

    return dispose;
  }, [theme]);

  // Create editor
  useEffect(() => {
    if (editor || !isThemeSet || !monacoRef.current) return;

    setEditor(
      monaco.editor.create(monacoRef.current, {
        automaticLayout: true,
        fontLigatures: true,
        // Hovers and suggestions escape the stage panel that holds the
        // editor, which clips the editor's own overflow at its edges
        fixedOverflowWidgets: true,
      })
    );
  }, [editor, isThemeSet]);

  // Dispose editor on unmount
  useEffect(() => {
    if (!editor) return undefined;
    return () => editor.dispose();
  }, [editor]);

  // Set font: a step up on a phone (`editorFont`). A phone has no minimap:
  // at its width the map is unreadable, takes the code's room and draws a
  // band beside the lines. Its scrollbar is the phone's own: a 3 px pill 3 px
  // from the edge that shows while the code moves and fades when it stops
  // (the pill's look is `.pg-monaco[data-phone]` in index.css), no shadow
  // under the head and no overview ruler, whose border read as a stray line
  const phone = useViewport() === "phone";
  useEffect(() => {
    if (!editor) return;

    editor.updateOptions({
      fontFamily: theme.components.editor.default.fontFamily,
      ...editorFont({ phone }),
      minimap: { enabled: !phone },
      // Air above the first line and under the last, not flush with the edges
      padding: { top: 8, bottom: 8 },
      scrollbar: phone ? PHONE_SCROLLBAR : DESK_SCROLLBAR,
      overviewRulerLanes: phone ? 0 : 3,
      overviewRulerBorder: !phone,
      hideCursorInOverviewRuler: phone,
      smoothScrolling: phone,
    });
  }, [editor, theme, phone]);

  // Set tab size
  useEffect(() => {
    if (!editor) return;

    const { dispose } = editor.onDidChangeModel((ev) => {
      if (!ev.newModelUrl) return;

      const model = monaco.editor.getModel(ev.newModelUrl);
      if (!model) return;

      switch (model.getLanguageId()) {
        case "javascript":
        case "typescript":
        case "json":
          model.updateOptions({ tabSize: 2 });
      }
    });

    return dispose;
  }, [editor]);

  // Set keybinding
  const keybinding = useRenderOnChange(PgSettings.onDidChangeEditorKeybinding);
  useAsyncEffect(async () => {
    if (!editor) return;

    switch (keybinding) {
      case "default":
        return;
      case "vim": {
        const { initVimMode } = await import("monaco-vim");

        // NOTE: It is required to store the result as a variable to avoid the
        // `Cannot read properties of undefined (reading 'dispatch')` error on
        // disposal.
        //
        // TODO: Show status bar
        const vimMode = initVimMode(editor);

        // Also required to create a callback; cannot `return vimMode.dispose`
        return () => vimMode.dispose();
      }
      default:
        throw new Error(`Unhandled keybinding: ${keybinding}`);
    }
  }, [editor, keybinding]);

  // Refuse typing while a caller asks, as the tutorial's intro card does
  // for its preview of the finished program
  useEffect(() => {
    if (!editor) return;

    const apply = () => editor.updateOptions({ readOnly: PgEditor.readOnly });
    apply();
    document.addEventListener(PgEditor.events.READ_ONLY, apply);
    return () => document.removeEventListener(PgEditor.events.READ_ONLY, apply);
  }, [editor]);

  // Set other settings
  useEffect(() => {
    if (!editor) return;

    const disposables = [
      PgSettings.onDidChangeEditorWordWrap((ww) => {
        editor.updateOptions({ wordWrap: ww ? "on" : "off" });
      }),
    ];
    return () => disposables.forEach(({ dispose }) => dispose());
  }, [editor]);

  // Spec 04: Explain selection and Fix selection in the context menu, which
  // a long press opens on a phone. `precondition` also hides them with no
  // selection, since Monaco makes it the menu item's `when`
  useEffect(() => {
    if (!editor) return;

    const askFor = (verb: "Explain" | "Fix") => () => {
      const model = editor.getModel();
      const selection = editor.getSelection();
      const path = PgExplorer.currentFilePath;
      if (!model || !selection || selection.isEmpty() || !path) return;
      PgAssistant.requestPrompt(
        selectionPrompt(verb, {
          path: PgExplorer.getRelativePath(path),
          from: selection.startLineNumber,
          to: selection.endLineNumber,
          language: model.getLanguageId(),
          text: model.getValueInRange(selection),
        })
      );
    };

    const disposables = [
      editor.addAction({
        id: "assistant.explain-selection",
        label: "Explain selection",
        contextMenuGroupId: "0_assistant",
        contextMenuOrder: 1,
        precondition: "editorHasSelection",
        run: askFor("Explain"),
      }),
      editor.addAction({
        id: "assistant.fix-selection",
        label: "Fix selection",
        contextMenuGroupId: "0_assistant",
        contextMenuOrder: 2,
        precondition: "editorHasSelection",
        run: askFor("Fix"),
      }),
    ];
    // Unmounting disposes the editor first (the effect above), which takes
    // its actions with it; disposing them again throws inside Monaco
    let isEditorDisposed = false;
    const watch = editor.onDidDispose(() => {
      isEditorDisposed = true;
    });
    return () => {
      if (isEditorDisposed) return;
      watch.dispose();
      disposables.forEach(({ dispose }) => dispose());
    };
  }, [editor]);

  // Set editor state
  useEffect(() => {
    if (!editor) return;
    let positionDataIntervalId: ReturnType<typeof setInterval> | undefined;
    // `onDidOpenFile` replays the current file as it subscribes: the open
    // this mount makes, which must not take focus from a field
    const mountOpen = createMountOpen();

    const switchFile = PgExplorer.onDidOpenFile((curFile) => {
      const isMountOpen = mountOpen(curFile);

      // Clear previous state
      if (positionDataIntervalId) clearInterval(positionDataIntervalId);

      if (!curFile) return;

      // FIXME: TS assumes the file is a script(with global scoping rules) if
      // there are no `import` or `export` statements. This results with problems
      // such as conflicting declarations and getting autocompletion for variables
      // that are not actually in scope.
      //
      // `moduleDetection` compiler option has been added in TypeScript 4.7
      // (https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-7.html#control-over-module-detection)
      // but it is not yet available in Monaco editor.
      //
      // In order to fix this issue, dispose all of the other JS/TS models if
      // the current file is a JS/TS file. Unfortunately, this causes flickering
      // when switching between JS/TS files because models are being disposed and
      // recreated each time instead of only the first time.
      // https://github.com/microsoft/monaco-editor/issues/1083
      if (PgLanguage.getIsPathJsLike(curFile.path)) {
        monaco.editor
          .getModels()
          .filter((model) => {
            return (
              // The resolve view's panes are its own, and it disposes them
              !isMergeModel(model.uri) &&
              // Only check client and tests dir otherwise `target/types` model
              // will also get disposed
              (model.uri.path.includes(PgExplorer.PATHS.CLIENT_DIRNAME) ||
                model.uri.path.includes(PgExplorer.PATHS.TESTS_DIRNAME)) &&
              PgLanguage.getIsPathJsLike(model.uri.path) &&
              model.uri.path !== curFile.path &&
              !model.getValue().includes("import")
            );
          })
          .forEach((model) => model.dispose());
      }

      // Check whether the model has already been created
      const model =
        monaco.editor
          .getModels()
          .find((existing) => existing.uri.path === curFile.path) ??
        monaco.editor.createModel(
          curFile.content!,
          undefined,
          monaco.Uri.parse(curFile.path)
        );
      editor.setModel(model);

      // Get position data
      const position = PgExplorer.getEditorPosition(curFile.path);

      // Scroll to the saved line
      editor.setScrollTop(
        position.topLineNumber
          ? editor.getTopForLineNumber(position.topLineNumber)
          : 0
      );

      // Set the cursor position
      const startPosition = model.getPositionAt(position.cursor.from);
      const endPosition = model.getPositionAt(position.cursor.to);
      editor.setSelection({
        startLineNumber: startPosition.lineNumber,
        startColumn: startPosition.column,
        endLineNumber: endPosition.lineNumber,
        endColumn: endPosition.column,
      });

      // An open the user did not start -- a late mount's, sync re-opening
      // the workspace -- leaves focus in a field they are typing in; the
      // file opens, focus stays, as it does in an open dialog, popover or
      // menu. So does any open while the editor is off the screen, since
      // focus would scroll it back. One started from the explorer's tree
      // (creating a file) still ends in the editor; see
      // `leavesFocusElsewhere`.
      const open = isMountOpen ? "mount" : "later";
      if (
        leavesFocusElsewhere({
          open,
          editor: editor.getContainerDomNode(),
          tree: document.getElementById(PgView.ids.ROOT_DIR),
        })
      ) {
        log.debug("Left focus where it was", {
          context: { path: curFile.path, open },
        });
      } else {
        editor.focus();
      }

      // Save position data
      positionDataIntervalId = setInterval(() => {
        // Once a newer open has moved the editor to another model, or a
        // workspace re-read disposed this one, a tick would save another
        // file's position under this path; the next open clears this
        if (editor.getModel() !== model) return;
        const saved = positionOrReattach((desync) => {
          log.error(desync.error, {
            report: true,
            context: {
              path: curFile.path,
              modelLines: model.getLineCount(),
              reattach: desync.attempt,
              isHealed: desync.isHealed,
              healError: desync.healError && String(desync.healError),
            },
          });
        }, editor);
        if (saved) PgExplorer.saveEditorPosition(curFile.path, saved);
      }, 1000);
    });

    const disposeModelsFromPath = (path: string) => {
      // Dispose self and all child models
      monaco.editor
        .getModels()
        .filter((model) => model.uri.path.startsWith(path))
        .forEach((model) => model.dispose());
    };
    const renameItem = PgExplorer.onDidRenameItem(disposeModelsFromPath);
    const deleteItem = PgExplorer.onDidDeleteItem(disposeModelsFromPath);

    return () => {
      clearInterval(positionDataIntervalId);
      switchFile.dispose();
      renameItem.dispose();
      deleteItem.dispose();
      monaco.editor.getModels().forEach((model) => model.dispose());
    };
  }, [editor]);

  // Sync rewrites files underneath the editor -- a merge with another device,
  // or taking its copy -- and the open-file handler above reuses an existing
  // model rather than taking the file's new content. So the models have to be
  // reachable from the rewrite, or the editor keeps showing the old text and
  // autosave writes it back over the new.
  useEffect(() => {
    if (!editor) return;
    const registration = PgExplorer.registerEditorBuffers(
      editorBuffersOf(() => monaco.editor.getModels())
    );
    return () => registration.dispose();
  }, [editor]);

  // Auto save
  useEffect(() => {
    if (!editor) return;

    const save = async (path: string, content: string) => {
      // A file deleted inside the delay has its model disposed, which flushes
      // its edit here: writing it would bring the file back
      if (!PgExplorer.getFile(path)) return;

      try {
        // Save to state
        PgExplorer.saveFileToState(path, content);

        // Saving to state is enough if it's a temporary project
        if (PgExplorer.isTemporary) return;

        // Save to `indexedDB`
        await PgExplorer.fs.writeFile(path, content);
      } catch (error) {
        // Nothing awaits a save, the one made as the editor unmounts least of
        // all, so this is the only place a lost edit can be heard
        log.error(error, { report: true, context: { path } });
      }
    };
    const autosave = createAutosave({
      delay: 500,
      // `save` catches and logs its own failure, so its promise never rejects
      save: (path, content) => save(path, content),
    });

    // The pending save reads its model's buffer when it runs, so it runs
    // before that model goes: opening a JS/TS file disposes the others, and
    // unmounting the editor disposes every model
    let watched: monaco.editor.ITextModel | undefined;
    let modelWillDispose: monaco.IDisposable | undefined;
    const content = editor.onDidChangeModelContent(() => {
      const path = PgExplorer.currentFilePath;
      const model = editor.getModel();
      if (!path || !model) return;

      if (model !== watched) {
        modelWillDispose?.dispose();
        modelWillDispose = model.onWillDispose(autosave.flush);
        watched = model;
      }
      autosave.schedule(() => model.getValue(), path);
    });

    // A rename of the edited file, or of a folder above it, moves the pending
    // save's path away, so the edit is saved before it, where the rename picks
    // it up. Only the write's start is ordered: the fs runs it before the
    // rename because it runs operations in call order
    const willRename = PgExplorer.onWillRenameItem(() => autosave.flush());

    // A reload for a removed chunk can come at any moment, a chunk the save
    // shortcut's formatter asks for among them, and it disposes no model: the
    // pending edit is saved first, and the reload waits for the write
    const unregisterReload = onBeforeStaleReload(() => autosave.flush());

    return () => {
      // Unmounting disposes the models first, which has flushed already; this
      // covers a model that outlives the editor
      autosave.flush();
      modelWillDispose?.dispose();
      content.dispose();
      willRename.dispose();
      unregisterReload();
    };
  }, [editor]);

  // Editor custom events
  useEffect(() => {
    if (!editor) return;

    const handleFocus = () => {
      if (!editor.hasTextFocus()) editor.focus();
    };

    // A line asked for by name, as the tutorial's feed does: only when it is
    // in the file this editor shows
    const handleRevealLine = (e: Event) => {
      const { path, line } =
        (e as CustomEvent<{ path: string; line: number }>).detail ?? {};
      if (editor.getModel()?.uri.path !== path) return;
      revealAtThird(editor, line);
    };

    document.addEventListener(PgEditor.events.FOCUS, handleFocus);
    document.addEventListener(PgEditor.events.REVEAL_LINE, handleRevealLine);
    return () => {
      document.removeEventListener(PgEditor.events.FOCUS, handleFocus);
      document.removeEventListener(
        PgEditor.events.REVEAL_LINE,
        handleRevealLine
      );
    };
  }, [editor]);

  // Format event
  useSendAndReceiveCustomEvent(
    PgEditor.events.FORMAT,
    async (ev?: { lang: LanguageName; fromTerminal: boolean }) => {
      if (!editor) return;

      const lang = PgExplorer.getCurrentFileLanguage();
      if (!lang) return;

      let formatRust;
      const isCurrentFileRust = PgLanguage.isRust(lang);
      if (isCurrentFileRust) {
        formatRust = async () => {
          const currentContent = editor.getValue();
          const model = editor.getModel();
          if (!model) return;

          const { rustfmt } = await PgPackage.import("rustfmt");

          let result;
          try {
            result = rustfmt(currentContent);
          } catch (e: any) {
            result = { error: () => e.message };
          }
          if (result.error()) {
            PgTerminal.println(PgTerminal.error("Unable to format the file."));
            return;
          }

          const pos = editor.getPosition();
          if (!pos) return;
          let cursorOffset = model.getOffsetAt(pos);

          const currentLine = model.getLineContent(pos.lineNumber);
          const beforeLine = model.getLineContent(pos.lineNumber - 1);
          const afterLine =
            pos.lineNumber === model.getLineCount()
              ? ""
              : model.getLineContent(pos.lineNumber + 1);
          const searchText = [beforeLine, currentLine, afterLine].reduce(
            (acc, cur) => acc + cur + "\n",
            ""
          );

          const formattedCode = result.code!();
          const searchIndex = formattedCode.indexOf(searchText);
          if (searchIndex !== -1) {
            // Check if there are multiple instances of the same searchText
            const nextSearchIndex = formattedCode.indexOf(
              searchText,
              searchIndex + searchText.length
            );
            if (nextSearchIndex === -1) {
              cursorOffset =
                searchIndex +
                cursorOffset -
                model.getOffsetAt({
                  lineNumber: pos.lineNumber - 1,
                  column: 0,
                });
            }
          }

          const endLineNumber = model.getLineCount();
          const endColumn = model.getLineContent(endLineNumber).length + 1;

          // Execute edits pushes the changes to the undo stack
          editor.executeEdits(null, [
            {
              text: formattedCode,
              range: {
                startLineNumber: 1,
                endLineNumber,
                startColumn: 0,
                endColumn,
              },
            },
          ]);

          const resultPos = model.getPositionAt(cursorOffset);
          editor.setPosition(resultPos);

          if (ev?.fromTerminal) {
            PgTerminal.println(PgTerminal.success("Format successful."));
          }
        };
      }

      const isCurrentFileJsLike = PgExplorer.isCurrentFileJsLike();
      let formatJSTS;
      if (isCurrentFileJsLike) {
        formatJSTS = async () => {
          const currentContent = editor.getValue();

          const model = editor.getModel();
          if (!model) return;

          const { formatWithCursor } = await import("prettier/standalone");
          const { default: parserTypescript } = await import(
            "prettier/parser-typescript"
          );

          const pos = editor.getPosition() ?? { lineNumber: 1, column: 0 };

          const result = formatWithCursor(currentContent, {
            parser: "typescript",
            plugins: [parserTypescript],
            cursorOffset: model.getOffsetAt(pos),
          });

          const endLineNumber = model.getLineCount();
          const endColumn = model.getLineContent(endLineNumber).length + 1;

          // Execute edits pushes the changes to the undo stack
          editor.executeEdits(null, [
            {
              text: result.formatted,
              range: {
                startLineNumber: 1,
                endLineNumber,
                startColumn: 0,
                endColumn,
              },
            },
          ]);

          const resultPos = model.getPositionAt(result.cursorOffset);
          editor.setPosition(resultPos);

          if (ev?.fromTerminal) {
            PgTerminal.println(PgTerminal.success("Format successful."));
          }
        };
      }

      const isCurrentFileJSON = lang.name === "JSON";
      let formatJSON;
      if (isCurrentFileJSON) {
        formatJSON = () => {
          const model = editor.getModel();
          if (!model) return;

          const pos = editor.getPosition();
          if (!pos) return;
          let cursorOffset = model.getOffsetAt(pos);
          const currentLine = model.getLineContent(pos.lineNumber);
          const beforeLine = model.getLineContent(pos.lineNumber - 1);
          const afterLine = model.getLineContent(pos.lineNumber + 1);
          const searchText = [beforeLine, currentLine, afterLine].reduce(
            (acc, cur) => acc + cur + "\n",
            ""
          );

          const formattedCode = PgCommon.prettyJSON(
            JSON.parse(editor.getValue())
          );
          const searchIndex = formattedCode.indexOf(searchText);
          if (searchIndex !== -1) {
            // Check if there are multiple instances of the same searchText
            const nextSearchIndex = formattedCode.indexOf(
              searchText,
              searchIndex + searchText.length
            );
            if (nextSearchIndex === -1) {
              cursorOffset =
                searchIndex +
                cursorOffset -
                model.getOffsetAt({
                  lineNumber: pos.lineNumber - 1,
                  column: 0,
                });
            }
          }

          const endLineNumber = model.getLineCount();
          const endColumn = model.getLineContent(endLineNumber).length + 1;

          // Execute edits pushes the changes to the undo stack
          editor.executeEdits(null, [
            {
              text: formattedCode,
              range: {
                startLineNumber: 1,
                endLineNumber,
                startColumn: 0,
                endColumn,
              },
            },
          ]);

          const resultPos = model.getPositionAt(cursorOffset);
          editor.setPosition(resultPos);
        };
      }

      // From keybind
      if (!ev) {
        if (isCurrentFileRust) {
          formatRust && (await formatRust());
        } else if (isCurrentFileJsLike) {
          formatJSTS && (await formatJSTS());
        } else if (isCurrentFileJSON) {
          formatJSON && formatJSON();
        }

        return;
      }

      // From terminal
      switch (ev.lang) {
        case "Rust": {
          if (!isCurrentFileRust) {
            PgTerminal.println(
              PgTerminal.warning("Current file is not a Rust file.")
            );
            return;
          }

          formatRust && (await formatRust());
          break;
        }

        case "TypeScript": {
          if (!isCurrentFileJsLike) {
            PgTerminal.println(
              PgTerminal.warning("Current file is not a JS/TS file.")
            );
            return;
          }

          formatJSTS && (await formatJSTS());
        }
      }
    },
    [editor]
  );

  // Format on keybind
  useKeybind(
    "Ctrl+S",
    () => {
      if (editor?.hasTextFocus()) {
        PgTerminal.process(async () => {
          await PgCommon.sendAndReceiveCustomEvent(PgEditor.events.FORMAT);
        });
      }
    },
    [editor]
  );

  // Initialize language extensions
  useEffect(() => {
    const disposables = monaco.languages.getLanguages().map((language) => {
      return monaco.languages.onLanguage(language.id, async () => {
        try {
          // eslint-disable-next-line no-unsanitized/method -- webpack resolves the id against the folders of ./languages at build time
          const { init } = await import(`./languages/${language.id}/init`);
          await init();
        } catch (e: any) {
          if (!e.message?.includes("Cannot find module")) {
            throw new Error(`Failed to initialize '${language.id}': ${e}`);
          }
        }
      });
    });

    return () => disposables.forEach(({ dispose }) => dispose());
  }, []);

  // Update program id
  useEffect(() => {
    if (!editor) return;

    const updateId = async () => {
      // The tutorial's intro preview: a file nobody writes to until Start.
      // An act's lock does not stop it: a build needs the id written
      if (PgEditor.isReadOnlyFor("preview")) return;

      const programPkStr = PgProgramInfo.getPkStr();
      if (!programPkStr) return;

      // Update in editor
      const currentLang = PgExplorer.getCurrentFileLanguage();
      if (!PgLanguage.isRust(currentLang)) return;

      const model = editor.getModel();
      if (!model) return;

      // Reported: a program id left unwritten builds the old id, and the
      // deploy that then fails has no other clue
      try {
        rewriteRustProgramId(programPkStr)(model);
      } catch (error) {
        log.error(error, { report: true, context: { edit: "program id" } });
      }
    };

    const { dispose } = PgCommon.batchChanges(updateId, [
      PgCommand.build.onDidStart,
      PgProgramInfo.onDidChangePk,
    ]);

    return dispose;
  }, [editor]);

  return (
    <SpinnerWithBg loading={!isThemeSet} size="2rem">
      <div
        ref={monacoRef}
        className="pg-monaco h-full w-full"
        data-phone={phone || undefined}
      />
    </SpinnerWithBg>
  );
};

/** A selection the editor menu sends, with the file and lines it came from */
interface SelectionAsk {
  path: string;
  from: number;
  to: number;
  language: string;
  text: string;
}

/** What Explain selection and Fix selection send to the assistant (Spec 04) */
const selectionPrompt = (verb: "Explain" | "Fix", ask: SelectionAsk) => {
  const lines =
    ask.from === ask.to ? `line ${ask.from}` : `lines ${ask.from} to ${ask.to}`;
  const what =
    verb === "Explain"
      ? `Explain ${lines} of ${ask.path} in plain words:`
      : `Fix ${lines} of ${ask.path}:`;
  return [what, "```" + ask.language, ask.text, "```"].join("\n");
};

export default Monaco;
