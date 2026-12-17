import type * as monaco from "monaco-editor";

import type { Position } from "../../../utils/explorer/types";

/** What Monaco throws once its view has more lines than its model */
const DESYNC = /Illegal value for lineNumber/;

/** Re-attaches tried per model before giving up on it until it is replaced */
const MAX_HEALS = 3;
const heals = new WeakMap<monaco.editor.ITextModel, number>();

/** One attempt to put a desynced view back in step with its model */
export interface Desync {
  /** What the position read threw */
  error: unknown;
  /** 1 for the first re-attach of this model, up to `MAX_HEALS` */
  attempt: number;
  /** Whether the view read cleanly after the re-attach */
  isHealed: boolean;
  /** What the re-attach itself threw, if it did */
  healError?: unknown;
}

/**
 * The editor's position, or a re-attach of its model when the view has run
 * past it.
 *
 * Monaco's view can end up with more lines than the model under it (HOO-3063).
 * The cause found is Monaco 0.37's `setValue` throwing before it tells the
 * view, when the new text ends above the top of the viewport (HOO-3223, see
 * `shrink-under-viewport.test.ts`), so our writers edit models instead of
 * setting them whole; this stays for any other way into the state. From then
 * on reading the visible ranges, moving the cursor and rendering all throw
 * "Illegal value for lineNumber", and the position save read the ranges every
 * second. Re-attaching the model rebuilds the view from the model's lines,
 * which ended it in the reproduction below. Each attempt is passed to
 * `onDesync` with its outcome; after `MAX_HEALS` on one model the editor is
 * left alone, so a heal that does not take neither loops nor floods reports.
 * Any other error is thrown on, as before.
 *
 * @returns the position, or `undefined` when there is none to save this time:
 * no model, no selection, nothing on screen (a hidden editor), or a desync
 */
export const positionOrReattach = (
  onDesync: (desync: Desync) => void,
  editor: monaco.editor.IStandaloneCodeEditor
): Position | undefined => {
  const model = editor.getModel();
  // Disposed under the editor: the next open replaces it, and `reattach`
  // would throw on it (`validateRange` asserts the model is alive)
  if (!model || model.isDisposed()) return;

  let selection: monaco.Selection | undefined;
  try {
    selection = editor.getSelection() ?? undefined;
    const top = editor.getVisibleRanges()[0];
    if (!selection || !top) return;
    return {
      cursor: {
        from: model.getOffsetAt(selection.getStartPosition()),
        to: model.getOffsetAt(selection.getEndPosition()),
      },
      topLineNumber: top.startLineNumber,
    };
  } catch (error) {
    if (!(error instanceof Error && DESYNC.test(error.message))) throw error;
    const attempt = (heals.get(model) ?? 0) + 1;
    if (attempt > MAX_HEALS) return;
    heals.set(model, attempt);
    onDesync({ error, attempt, ...reattach(editor, { model, selection }) });
    // Not redundant: without it `noImplicitReturns` fails the build (TS7030)
    return;
  }
};

/** Rebuild the view from the model, keeping the selection and the scroll */
const reattach = (
  editor: monaco.editor.IStandaloneCodeEditor,
  {
    model,
    selection,
  }: {
    model: monaco.editor.ITextModel;
    selection: monaco.Selection | undefined;
  }
): Pick<Desync, "isHealed" | "healError"> => {
  try {
    const scrollTop = editor.getScrollTop();
    // eslint-disable-next-line unicorn/no-null -- Monaco's way to detach a model
    editor.setModel(null);
    editor.setModel(model);
    if (selection) editor.setSelection(model.validateRange(selection));
    editor.setScrollTop(scrollTop);
    editor.getVisibleRanges();
    return { isHealed: true };
  } catch (healError) {
    return { isHealed: false, healError };
  }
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
    const editor = (text: monaco.editor.ITextModel) => {
      const e = track(live.editor.create(document.createElement("div"), {}));
      e.setModel(text);
      e.layout({ width: 800, height: 600 });
      return e;
    };
    const model = (lineCount: number) =>
      track(live.editor.createModel(lines(lineCount), "rust", uri()));

    /**
     * The reported state: `setValue` swaps the model's buffer, then something
     * throws before the model tells the view. In production that is the
     * re-tokenizing of the lines last on screen (HOO-3223); here it is the
     * bracket pair update, which `TextModel._emitContentChangedEvent` runs
     * just before firing the change event, and which needs no drawn editor.
     */
    const desynced = (lineCount: number) => {
      const text = model(50);
      const e = editor(text);
      e.setPosition({ lineNumber: 40, column: 1 });
      e.revealLine(40);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Monaco internals, to make `setValue` throw after the buffer swap
      const brackets = (text as any)._bracketPairs;
      const update = brackets.handleDidChangeContent;
      brackets.handleDidChangeContent = () => {
        brackets.handleDidChangeContent = update;
        throw new Error("thrown inside setValue");
      };
      expect(() => text.setValue(lines(lineCount))).toThrow();
      // The setup really is the reported state
      expect(() => e.getVisibleRanges()).toThrow(DESYNC);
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
      vi.restoreAllMocks();
      made.splice(0).forEach((thing) => thing.dispose());
    });

    it("gets the position of an editor in step with its model", () => {
      const e = editor(model(100));
      e.setSelection(new live.Range(2, 1, 2, 5));
      e.setScrollTop(e.getTopForLineNumber(30));
      const onDesync = vi.fn();

      expect(positionOrReattach(onDesync, e)).toEqual({
        cursor: { from: 7, to: 11 },
        topLineNumber: 30,
      });
      expect(onDesync).not.toHaveBeenCalled();
    });

    it("re-attaches the model when the view runs past it", () => {
      const { e, text } = desynced(30);
      const onDesync = vi.fn();

      expect(positionOrReattach(onDesync, e)).toBeUndefined();

      expect(onDesync).toHaveBeenCalledWith({
        error: expect.objectContaining({
          message: expect.stringMatching(DESYNC),
        }),
        attempt: 1,
        isHealed: true,
      });
      expect(e.getModel()).toBe(text);
      expect(e.getPosition()).toEqual(new live.Position(30, 8));
      // Healed: the next tick reads normally and reports nothing
      expect(positionOrReattach(onDesync, e)).toEqual({
        cursor: { from: 230, to: 230 },
        topLineNumber: expect.any(Number),
      });
      expect(onDesync).toHaveBeenCalledTimes(1);
    });

    it("reports a re-attach that throws, and stops after three", () => {
      const { e } = desynced(3);
      vi.spyOn(e, "setModel").mockImplementation(() => {
        throw new Error("view teardown failed");
      });
      const onDesync = vi.fn();

      for (let tick = 0; tick < 5; tick++) positionOrReattach(onDesync, e);

      expect(onDesync).toHaveBeenCalledTimes(3);
      expect(onDesync).toHaveBeenLastCalledWith(
        expect.objectContaining({
          attempt: 3,
          isHealed: false,
          healError: new Error("view teardown failed"),
        })
      );
    });

    it("throws on an error that is not a desync, healing nothing", () => {
      const e = editor(model(5));
      vi.spyOn(e, "getVisibleRanges").mockImplementation(() => {
        throw new Error("something else");
      });
      const onDesync = vi.fn();

      expect(() => positionOrReattach(onDesync, e)).toThrow("something else");
      expect(onDesync).not.toHaveBeenCalled();
    });

    it("leaves an editor on a disposed model alone", () => {
      const text = live.editor.createModel(lines(5), "rust", uri());
      const e = editor(text);
      // Monaco's own listener has detached the model by now; this one puts
      // it back, which is how an editor is left on a disposed model
      text.onWillDispose(() => e.setModel(text));
      text.dispose();
      const onDesync = vi.fn();

      expect(positionOrReattach(onDesync, e)).toBeUndefined();
      expect(onDesync).not.toHaveBeenCalled();
      // Disposing this editor throws: tearing down its view model reaches
      // into the disposed model (`TextModel.deltaDecorations`)
      made.splice(made.indexOf(e), 1);
    });
  });
}
