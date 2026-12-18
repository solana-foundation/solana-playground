import { report } from "@/features/persistence";
import { createLogger } from "@/shared/lib/logger";
import { PgWorkspace } from "@/utils/explorer/workspace";

import type { PlaygroundBridge } from "./bridge/playground-bridge";
import { realBridge } from "./bridge/playground-bridge";
import type { ChatItem, PatchApproval } from "./store";
import { PgAssistant } from "./store";
import { undoStrandedOutcome, wroteOutcome } from "./store";

type ApprovalItem = Extract<ChatItem, { kind: "approval" }>;

const log = createLogger("assistant:patch-undo");

/** Whether reading a file failed only because no project is open */
const isNoProjectOpen = (error: unknown) =>
  error instanceof Error &&
  (error.message === PgWorkspace.errors.CURRENT_NOT_FOUND ||
    error.message === PgWorkspace.errors.NOT_FOUND);

/**
 * What a press of Undo patch did: put the file back, found it edited since
 * Apply and wrote nothing, or had nothing it could take back
 */
export type UndoResult = "undone" | "moved-on" | "not-undoable";

/**
 * Patches this tab wrote, by card, with the whole file before and after.
 * Kept here, not read from the card: a stored card keeps just the region it
 * shows (`trimPatch`), and the thread reopens from that copy after a project
 * switch, so the card alone has nothing to put back. A reload loses them.
 */
const written = new Map<string, PatchApproval>();

/**
 * Cards whose Undo threw and left the file holding neither the patch nor
 * the original, or a file that could not be read back. Their stored outcome
 * says Undo did not finish (`undoStrandedOutcome`); this tab also offers the
 * original to copy (`PgPatchUndo.original`). In memory, like `written`: only
 * this tab holds the whole original, and a reload loses it.
 */
const stranded = new Map<string, PatchApproval>();

/** Cards whose file `can` cannot read for a reason other than no project open: reported once per outage, not per render */
const unreadable = new Set<string>();

/** Cards whose file `can` cannot read because no project is open: warned of once per outage */
const unopened = new Set<string>();

const DECLARE_ID = /declare_id!\("[^"]*"\)/;

/**
 * Whether the file still holds what the patch wrote. A build writes the
 * program's real id into `declare_id!`, which is the build's doing, not an
 * edit, so the comparison leaves it out.
 */
const holdsPatch = (now: string | null, after: string) =>
  now !== null && now.replace(DECLARE_ID, "") === after.replace(DECLARE_ID, "");

/**
 * Whether the file holds what it held before the patch (absent, for a patch
 * that created it), the build's `declare_id!` aside
 */
const holdsOriginal = (now: string | null, request: PatchApproval) =>
  request.before === null
    ? now === null
    : now !== null &&
      now.replace(DECLARE_ID, "") === request.before.replace(DECLARE_ID, "");

/**
 * `content` with the id a build wrote since Apply, so Undo keeps the real
 * one. An id that is still the one the patch wrote is the patch's, and goes
 * back with the rest of it.
 */
const keepId = ({
  content,
  now,
  after,
}: {
  content: string;
  now: string | null;
  after: string;
}) => {
  const id = now?.match(DECLARE_ID)?.[0];
  if (!id || id === after.match(DECLARE_ID)?.[0]) return content;
  return content.replace(DECLARE_ID, id);
};

/**
 * Never a silent card, while the card exists: its outcome says Undo did not
 * finish and why, stored with the thread, and this tab keeps the original
 * for the card to offer (none for a patch that created its file)
 */
const strand = ({
  item,
  request,
  why,
}: {
  item: ApprovalItem;
  request: PatchApproval;
  why: string;
}) => {
  if (!PgAssistant.items.some((i) => i.id === item.id)) {
    // The thread moved on during the write: no card is left to say it
    log.warn("an undo did not finish and its card is gone", {
      report: true,
      context: { path: request.path, why },
    });
    return;
  }
  stranded.set(item.id, request);
  PgAssistant.markUndoStranded(
    item.id,
    undoStrandedOutcome({
      path: request.path,
      why,
      created: request.before === null,
    })
  );
};

/**
 * After a write that threw: what the file holds now decides the card. Still
 * the patch: Undo is offered again. Back as it was: the card reads Undone.
 * Anything else: the card says Undo did not finish. A file that cannot be
 * read says so too, and keeps Undo for when it can. Throws nothing of its
 * own, so the caller rethrows the write's error.
 */
const settleFailedUndo = ({
  item,
  request,
  bridge,
  writeError,
}: {
  item: ApprovalItem;
  request: PatchApproval;
  bridge: PlaygroundBridge;
  writeError: unknown;
}) => {
  let now: string | null;
  try {
    now = bridge.readFile(request.path);
  } catch (readError) {
    report(
      `undo ${request.path}: read it back after the write failed`,
      readError
    );
    // Unknown, not lost: `can` reads the file again on the next render
    written.set(item.id, request);
    strand({ item, request, why: "could not be read back" });
    return;
  }
  if (holdsPatch(now, request.after)) {
    written.set(item.id, request);
    if (stranded.delete(item.id)) {
      // An earlier attempt said it did not finish; the patch is whole again
      PgAssistant.clearUndoStranded(item.id, wroteOutcome(request.path));
    }
    return;
  }
  if (!holdsOriginal(now, request)) {
    report(`undo ${request.path}: it changed while Undo wrote it`, writeError);
    strand({ item, request, why: "changed while Undo wrote it" });
    return;
  }
  finishUndo(item, request);
};

/** The file is back as it was: the card reads Undone, with nothing to copy */
const finishUndo = (item: ApprovalItem, request: PatchApproval) => {
  written.delete(item.id);
  stranded.delete(item.id);
  if (!PgAssistant.markUndone(item.id, undoneOutcome(request.path))) {
    // The file is back, but the thread moved on during the write (a
    // workspace switch, a sign-out), so no card says so
    log.warn("undid a patch whose card is gone", {
      report: true,
      context: { path: request.path },
    });
  }
};

/** The card's outcome once its patch is taken back */
export const undoneOutcome = (path: string) => `${path} is back as it was`;

/** Said when Undo patch would drop an edit made after Apply */
export const editedAfterApply = (path: string) =>
  `You edited ${path} after applying. Use undo in the editor.`;

/**
 * The whole patch this tab wrote for an applied card not yet undone, or
 * `undefined` when Undo has nothing to put back
 */
const heldPatch = (item: ApprovalItem) =>
  item.request.type === "patch" &&
  item.status === "allowed" &&
  item.undo !== "done"
    ? written.get(item.id)
    : undefined;

/**
 * Undo an applied patch in one step, from its card.
 *
 * Undo puts the file back as it was before Apply, and only while the file
 * still holds what the patch wrote, so it never drops an edit made after it;
 * past that, or after a reload, the editor's own undo is the way back. A
 * card whose earlier Undo did not finish, on a file that already holds the
 * original, is closed by the next press.
 */
export class PgPatchUndo {
  /**
   * Call once a patch from an approval card is written, while the card in
   * the thread still holds the whole file
   */
  static wrote(approvalId: string) {
    const item = PgAssistant.items.find((i) => i.id === approvalId);
    if (item?.kind === "approval" && item.request.type === "patch") {
      written.set(approvalId, item.request);
    }
  }

  /**
   * The file's content before the patch, for a card whose Undo could not
   * finish; `undefined` for any other card, or a patch that created its file
   */
  static original(item: ApprovalItem) {
    const request = stranded.get(item.id);
    if (!request || item.undo === "done") return undefined;
    return request.before ?? undefined;
  }

  /** Whether the card's patch can still be taken back with one press */
  static can(item: ApprovalItem) {
    return PgPatchUndo.canWith(realBridge)(item);
  }

  /** `can`, reading the file through `bridge` */
  static canWith(bridge: PlaygroundBridge) {
    return (item: ApprovalItem) => {
      const request = heldPatch(item);
      if (!request) return false;
      let now: string | null;
      try {
        now = bridge.readFile(request.path);
      } catch (error) {
        // Called while rendering: a throw here would take the panel down. No
        // project open (mid-switch, the last one deleted) is the known cause
        // and a state, not a fault, so it is logged; anything else is
        // reported. Undo comes back on the next render that can read the file
        // The warning and the report each have their own once-per-outage
        // set, so a warning about no project open never keeps a later fault
        // from being reported.
        const [said, say] = isNoProjectOpen(error)
          ? [
              unopened,
              () =>
                log.warn("no project open to offer Undo in", {
                  context: { path: request.path, error },
                }),
            ]
          : [
              unreadable,
              () =>
                report(
                  `undo ${request.path}: read the file to offer Undo`,
                  error
                ),
            ];
        if (!said.has(item.id)) {
          said.add(item.id);
          say();
        }
        return false;
      }
      // Readable again: the next outage is warned of or reported again
      unreadable.delete(item.id);
      unopened.delete(item.id);
      // A stranded attempt whose write did land: the press finishes it
      return (
        (now !== null && holdsPatch(now, request.after)) ||
        (stranded.has(item.id) && holdsOriginal(now, request))
      );
    };
  }

  static undo(item: ApprovalItem): Promise<UndoResult> {
    return PgPatchUndo.undoWith(realBridge)(item);
  }

  /** `undo`, reading and writing the file through `bridge` */
  static undoWith(bridge: PlaygroundBridge) {
    return async (item: ApprovalItem): Promise<UndoResult> => {
      const request = heldPatch(item);
      if (!request) return "not-undoable";
      const now = bridge.readFile(request.path);
      if (now === null || !holdsPatch(now, request.after)) {
        // A stranded attempt whose write did land: the file is already back
        if (stranded.has(item.id) && holdsOriginal(now, request)) {
          finishUndo(item, request);
          return "undone";
        }
        PgAssistant.addNotice(editedAfterApply(request.path));
        return "moved-on";
      }

      // Before the write, so a second press while it runs takes nothing back
      written.delete(item.id);
      try {
        if (request.before === null) await bridge.deleteFile(request.path);
        else
          await bridge.applyPatch({
            path: request.path,
            content: keepId({
              content: request.before,
              now,
              after: request.after,
            }),
          });
      } catch (error) {
        // A write can land before what follows it fails (the editor's model
        // sync), so the file says what happened: still the patch, and Undo is
        // offered again; back as it was, and the card says so; anything else,
        // or a file that cannot be read, and the card says Undo did not finish
        // and offers the original to copy, unless the patch created the file
        settleFailedUndo({ item, request, bridge, writeError: error });
        throw error;
      }
      finishUndo(item, request);
      return "undone";
    };
  }
}
