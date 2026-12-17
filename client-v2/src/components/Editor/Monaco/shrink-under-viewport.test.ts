import type * as monaco from "monaco-editor";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { editorBuffersOf } from "./editor-buffers";

/**
 * HOO-3223: a file rewritten shorter than the top of the editor's viewport.
 *
 * Monaco 0.37's `setValue` swaps the buffer, then re-tokenizes the lines each
 * editor last had on screen before it tells the editors. Its
 * `GrammarTokens.refreshRange` clamps the end of that range to the new line
 * count but not the start, so a range that now starts past the end throws
 * "Illegal value for lineNumber" and the view never hears of the new text: it
 * keeps the old line count, and reading the visible ranges throws from then
 * on. An edit is not a flush: it never re-tokenizes the old viewport's lines,
 * so the editor's buffers write with edits, and so does the merge pane.
 *
 * This file owns that version and mechanism; the writers point here. A file of
 * its own rather than `editor-buffers.ts`'s in-source block, because it loads
 * and draws a whole Monaco editor, which that module's tests keep out on
 * purpose. The `setValue` case is a canary: when a Monaco upgrade fixes
 * `refreshRange` it turns red, and only it goes.
 */
describe("components/Editor/Monaco: a file shrunk under the viewport", () => {
  let live: typeof monaco;
  const made: monaco.IDisposable[] = [];
  const lines = (n: number) =>
    Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");

  beforeAll(async () => {
    // What jsdom lacks and a real Monaco editor reads (see `program-id.ts`)
    HTMLCanvasElement.prototype.getContext =
      (() => ({})) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    document.queryCommandSupported = () => false;
    live = (await import(
      "monaco-editor/esm/vs/editor/editor.api.js"
    )) as unknown as typeof monaco;
    // The refresh needs a tokenizer, as every language in the app has
    live.languages.register({ id: "hoo-3223" });
    live.languages.setMonarchTokensProvider("hoo-3223", {
      tokenizer: { root: [[/\w+/, "identifier"]] },
    });
  }, 60_000);

  afterEach(() => {
    made.splice(0).forEach((thing) => thing.dispose());
  });

  /** A 200-line file, its editor scrolled to the end and drawn */
  const scrolledToTheEnd = () => {
    const model = live.editor.createModel(
      lines(200),
      "hoo-3223",
      live.Uri.parse(`/ws/client/quickstart-${made.length}.ts`)
    );
    const editor = live.editor.create(document.createElement("div"), {
      // The minimap draws on a canvas, which jsdom stubs out
      minimap: { enabled: false },
    });
    made.push(editor, model);
    editor.setModel(model);
    editor.layout({ width: 800, height: 600 });
    editor.revealLine(200);
    // Draws now, which reports the lines on screen to the model
    editor.render(true);
    expect(editor.getVisibleRanges()[0].startLineNumber).toBeGreaterThan(40);
    return { model, editor };
  };

  it("leaves the view behind when the text is set whole (Monaco's bug)", () => {
    const { model, editor } = scrolledToTheEnd();

    expect(() => model.setValue(lines(40))).toThrow(
      "Illegal value for lineNumber"
    );
    expect(model.getLineCount()).toBe(40);
    expect(() => editor.getVisibleRanges()).toThrow(
      "Illegal value for lineNumber"
    );
  });

  it("keeps the view in step when the buffers write it", () => {
    const { model, editor } = scrolledToTheEnd();
    const buffers = editorBuffersOf(() => live.editor.getModels());

    buffers.write(model.uri.path, lines(40));

    expect(model.getValue()).toBe(lines(40));
    expect(editor.getVisibleRanges()[0].endLineNumber).toBeLessThanOrEqual(40);
  });

  // The merge pane's drift repair (`MergeResult._write`): one edit over the
  // whole model rather than an edit per changed run of lines
  it("keeps the view in step when one edit replaces the whole text", () => {
    const { model, editor } = scrolledToTheEnd();

    model.pushEditOperations(
      [],
      [{ range: model.getFullModelRange(), text: lines(40) }],
      // eslint-disable-next-line unicorn/no-null -- Monaco's "no selection to restore"
      () => null
    );

    expect(model.getValue()).toBe(lines(40));
    expect(editor.getVisibleRanges()[0].endLineNumber).toBeLessThanOrEqual(40);
  });
});
