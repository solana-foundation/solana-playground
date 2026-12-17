import { PgExplorer } from "./explorer";

/**
 * Write a whole file into the open workspace and into the editor at once.
 *
 * Writing alone is not enough: when a file is reopened, the editor reuses an
 * existing Monaco model if one exists for that path
 * (`components/Editor/Monaco/Monaco.tsx`), and that model still holds the old
 * text. So a write under the file the user is looking at would be saved
 * correctly and stay invisible until a reload, and the next autosave would
 * put the old text back. The editor's buffers write it as one undoable edit;
 * not the model's `setValue`, which Monaco 0.37 can throw inside before the
 * view hears of the new text (HOO-3223, see `playground-bridge.ts`).
 *
 * For the tutorial conversation's writes, which put code under a live editor.
 * The assistant's `applyPatch` (`playground-bridge.ts`) does the same and also
 * folds in what the user typed since its proposal.
 *
 * @param path relative to the workspace, e.g. `src/lib.rs`
 * @param content the file's whole new content
 */
export const applyFile = async (path: string, content: string) => {
  const fullPath = PgExplorer.convertToFullPath(path);

  // Write without touching tabs; the editor is synced separately below
  await PgExplorer.createItem(fullPath, content, {
    override: true,
    openOptions: { dontOpen: true },
  });

  PgExplorer.editorBuffers?.write(fullPath, content);
};
