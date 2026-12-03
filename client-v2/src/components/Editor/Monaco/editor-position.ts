import type * as monaco from "monaco-editor";

/** Where the user was in a file: offsets of the selection, the top line */
export interface EditorPosition {
  cursor: { from: number; to: number };
  topLineNumber: number;
}

/**
 * Read the editor's position, or put its view back in step with its model.
 *
 * Monaco's view can end up with more lines than the model under it (HOO-3063;
 * seen after an approved assistant patch, the cause not yet pinned). From then
 * on every read of the visible ranges, every cursor move and every render
 * throws "Illegal value for lineNumber", and the position save calls one of
 * them every second. Re-attaching the model rebuilds the view from the
 * model's own lines, which ends it; `onDesync` reports that it happened, once
 * per heal, with what was thrown.
 *
 * @returns the position, or `undefined` when there is nothing to read this time
 */
export const readEditorPosition = (
  onDesync: (error: unknown) => void,
  editor: monaco.editor.IStandaloneCodeEditor
): EditorPosition | undefined => {
  const model = editor.getModel();
  // A disposed model is the open handler's to replace, and Monaco refuses to
  // detach one anyway
  if (!model || model.isDisposed()) return;
  const selection = editor.getSelection();
  if (!selection) return;

  try {
    const top = editor.getVisibleRanges()[0];
    return {
      cursor: {
        from: model.getOffsetAt(selection.getStartPosition()),
        to: model.getOffsetAt(selection.getEndPosition()),
      },
      topLineNumber: top ? top.startLineNumber : 1,
    };
  } catch (error) {
    reattach(editor, { model, selection });
    onDesync(error);
  }
};

const reattach = (
  editor: monaco.editor.IStandaloneCodeEditor,
  {
    model,
    selection,
  }: { model: monaco.editor.ITextModel; selection: monaco.Selection }
) => {
  const scrollTop = editor.getScrollTop();
  // eslint-disable-next-line unicorn/no-null -- Monaco's way to detach a model
  editor.setModel(null);
  editor.setModel(model);
  editor.setSelection(model.validateRange(selection));
  editor.setScrollTop(scrollTop);
};

if (import.meta.vitest) {
  const { afterEach, beforeAll, describe, expect, it, vi } = import.meta.vitest;
  const lines = (n: number) =>
    Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");

  describe("components/Editor/Monaco/editor-position", () => {
    let live: typeof monaco;
    const made: monaco.IDisposable[] = [];
    const track = <T extends monaco.IDisposable>(thing: T) => {
      made.push(thing);
      return thing;
    };
    const uri = () => live.Uri.parse(`/src/lib-${made.length}.rs`);
    /** Laid out, so it has lines on screen: jsdom gives it no size */
    const editor = () => {
      const e = track(live.editor.create(document.createElement("div"), {}));
      e.layout({ width: 800, height: 600 });
      return e;
    };

    /**
     * The state Sentry reports: the model's buffer is swapped by `setValue`,
     * and something throws before the view hears of it -- here the bracket
     * pair update, which runs first (`TextModel._emitContentChangedEvent`)
     */
    const desynced = (lineCount: number) => {
      const text = track(live.editor.createModel(lines(50), "rust", uri()));
      const e = editor();
      e.setModel(text);
      e.setPosition({ lineNumber: 40, column: 1 });
      e.revealLine(40);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Monaco internals, to break `setValue` where the app's broke
      const brackets = (text as any)._bracketPairs;
      const update = brackets.handleDidChangeContent;
      brackets.handleDidChangeContent = () => {
        brackets.handleDidChangeContent = update;
        throw new Error("thrown inside setValue");
      };
      expect(() => text.setValue(lines(lineCount))).toThrow();
      return { e, text };
    };

    beforeAll(async () => {
      // What jsdom lacks and a real Monaco editor reads (see `program-id.ts`)
      HTMLCanvasElement.prototype.getContext =
        (() => ({})) as unknown as typeof HTMLCanvasElement.prototype.getContext;
      document.queryCommandSupported = () => false;
      live = (await import(
        "monaco-editor/esm/vs/editor/editor.api.js"
      )) as unknown as typeof monaco;
    }, 60_000);

    afterEach(() => {
      made.splice(0).forEach((thing) => thing.dispose());
    });

    it("reads the position of an editor in step with its model", () => {
      const text = track(live.editor.createModel(lines(50), "rust", uri()));
      const e = editor();
      e.setModel(text);
      e.setSelection(new live.Range(2, 1, 2, 5));
      const onDesync = vi.fn();

      expect(readEditorPosition(onDesync, e)).toEqual({
        cursor: { from: 7, to: 11 },
        topLineNumber: 1,
      });
      expect(onDesync).not.toHaveBeenCalled();
    });

    it("re-attaches the model when the view runs past it", () => {
      const { e, text } = desynced(3);
      // The setup really is the reported state
      expect(() => e.getVisibleRanges()).toThrow(
        /Illegal value for lineNumber/
      );
      const onDesync = vi.fn();

      expect(readEditorPosition(onDesync, e)).toBeUndefined();

      expect(onDesync).toHaveBeenCalledTimes(1);
      expect(e.getModel()).toBe(text);
      expect(() => e.getVisibleRanges()).not.toThrow();
      expect(e.getPosition()).toEqual(new live.Position(3, 7));
      // Healed: the next tick reads normally and reports nothing
      expect(readEditorPosition(onDesync, e)).toEqual({
        cursor: { from: 20, to: 20 },
        // The scroll kept, as far as the shorter file allows
        topLineNumber: 3,
      });
      expect(onDesync).toHaveBeenCalledTimes(1);
    });

    it("leaves an editor on a disposed model alone", () => {
      const text = live.editor.createModel(lines(5), "rust", uri());
      const e = editor();
      e.setModel(text);
      text.onWillDispose(() => e.setModel(text));
      text.dispose();
      const onDesync = vi.fn();

      expect(readEditorPosition(onDesync, e)).toBeUndefined();
      expect(onDesync).not.toHaveBeenCalled();
      // Monaco cannot detach it either; the test's own cleanup must not try
      made.splice(made.indexOf(e), 1);
    });
  });
}
