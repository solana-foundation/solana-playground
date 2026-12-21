import { createLogger } from "@/shared/lib/logger";

import type {
  ApprovalRequest,
  ApprovalStatus,
  ChatItem,
} from "../../../views/sidebar/assistant/store";
import { TOOL_NAME } from "./tool-call";

const log = createLogger("persistence:chat-codec");

/**
 * Unchanged lines kept either side of a change.
 *
 * Matches `CONTEXT_LINES` in the assistant's `diff.ts`. Deliberately not
 * imported from there: this decides what is *stored*, and a rendering tweak
 * should not silently change the shape of data already on disk.
 */
const CONTEXT_LINES = 3;

/** One item as it is written to IndexedDB and to Postgres */
export type StoredItem = ChatItem;

/**
 * Reduce a patch to the region the approval card actually shows.
 *
 * The renderer already trims the common prefix and suffix to `CONTEXT_LINES`,
 * so storing the trimmed pair renders identically while costing a fraction of
 * the bytes -- a full `before`/`after` pair is two whole copies of the file,
 * per edit, and a long session holds dozens.
 *
 * @param before current content, or `null` for a new file
 * @param after proposed content
 */
export const trimPatch = (before: string | null, after: string) => {
  if (before === null || before === after) return { before, after };

  const oldLines = before.split("\n");
  const newLines = after.split("\n");

  let start = 0;
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start++;
  }

  let fromEnd = 0;
  while (
    fromEnd < oldLines.length - start &&
    fromEnd < newLines.length - start &&
    oldLines[oldLines.length - 1 - fromEnd] ===
      newLines[newLines.length - 1 - fromEnd]
  ) {
    fromEnd++;
  }

  const from = Math.max(0, start - CONTEXT_LINES);
  const oldTo = Math.min(
    oldLines.length,
    oldLines.length - fromEnd + CONTEXT_LINES
  );
  const newTo = Math.min(
    newLines.length,
    newLines.length - fromEnd + CONTEXT_LINES
  );

  return {
    before: oldLines.slice(from, oldTo).join("\n"),
    after: newLines.slice(from, newTo).join("\n"),
  };
};

const encodeRequest = (request: ApprovalRequest): ApprovalRequest => {
  if (request.type !== "patch") return request;

  const { before, after } = trimPatch(request.before, request.after);
  return { ...request, before, after };
};

/**
 * Prepare one item for storage.
 *
 * A `pending` approval becomes `unanswered`: the promise that blocked the
 * agent loop is gone once the session ends, so a restored pending card would
 * spin for ever with nothing able to resolve it. It is not `denied`, which
 * would report a refusal the user never made.
 */
export const encodeItem = (item: ChatItem): StoredItem => {
  if (item.kind !== "approval") return item;

  return {
    ...item,
    status: item.status === "pending" ? "unanswered" : item.status,
    request: encodeRequest(item.request),
  };
};

export const encodeThread = (items: readonly ChatItem[]): StoredItem[] =>
  items.map(encodeItem);

/** Oldest first, ties broken by id so two devices agree on the order */
const byTime = (a: ChatItem, b: ChatItem) =>
  a.createdAt === b.createdAt
    ? a.id.localeCompare(b.id)
    : a.createdAt.localeCompare(b.createdAt);

/**
 * When an item last changed, as a number a comparison can use: `updatedAt`
 * when it has one, else `createdAt`. `NaN` for a version that does not parse.
 */
export const versionOf = (item: ChatItem) =>
  Date.parse(item.updatedAt ?? item.createdAt);

/**
 * Union two copies of a thread by id, keeping the newer copy of each item.
 *
 * Items change after they are created -- a reply streams in, an approval is
 * answered -- so two copies of one id can differ, and the one with the later
 * version is the more complete. Local-wins used to be the rule, which let a
 * device that pulled a reply mid-stream keep the fragment for ever over the
 * finished copy the server had since been given. A tie goes to local, so an
 * item nobody has changed is left exactly as this device has it -- the very
 * same object, which is what lets the store fold a pull into a turn that is
 * still streaming into one of them.
 *
 * Versions from two devices are compared without trusting their clocks to
 * agree, and safely: a message is only ever changed by the tab running its
 * turn -- the reply streams there, and only there can an approval be answered
 * or given an outcome, because the promise it resolves lives in that tab's
 * memory and a restored card is never pending. So both copies of an id carry
 * stamps from one clock, and the comparison never crosses devices.
 *
 * Here rather than in `chat-sync`, because the store uses it too and must not
 * import the sync client to get it.
 *
 * @param theirs the server's copy, or whichever side loses ties
 * @param local this device's copy, which wins them
 * @returns the union, oldest first
 */
export const mergeThreads = (
  theirs: readonly ChatItem[],
  local: readonly ChatItem[]
) => {
  const byId = new Map<string, ChatItem>();
  for (const item of theirs) byId.set(item.id, item);
  for (const item of local) {
    const other = byId.get(item.id);
    // `!(a > b)` rather than `a <= b`, so a version that does not parse
    // keeps the local copy instead of dropping it
    if (!other || !(versionOf(other) > versionOf(item))) {
      byId.set(item.id, item);
    }
  }
  return [...byId.values()].sort(byTime);
};

const KINDS = new Set<ChatItem["kind"]>([
  "user",
  "assistant",
  "tool",
  "approval",
  "error",
  "notice",
]);

const isStoredItem = (value: unknown): value is StoredItem => {
  if (!value || typeof value !== "object") return false;

  const item = value as Partial<ChatItem>;
  return (
    typeof item.id === "string" &&
    typeof item.createdAt === "string" &&
    typeof item.kind === "string" &&
    KINDS.has(item.kind as ChatItem["kind"])
  );
};

/**
 * Read one stored item, or `null` if it is not one.
 *
 * An `updatedAt` that does not parse is dropped rather than costing the item:
 * the item falls back to `createdAt` as its version. Kept, it would be
 * uploaded with every push of the thread, and the server refuses a whole
 * thread over one item it cannot cast. An approval card's `undo` that the
 * card cannot have is dropped too (`withValidUndo`). A tool item whose stored
 * call a replay could not send is not one (`isReplayableCall`).
 */
export const decodeItem = (stored: unknown): ChatItem | null => {
  if (!isStoredItem(stored)) return null;
  // A stored call is an item of its own, never a marker: one a replay could
  // not send goes whole, so it costs that call, not every later turn, and is
  // not drawn as a second marker either
  if (
    stored.kind === "tool" &&
    "call" in stored &&
    !isReplayableCall(stored.call)
  ) {
    // eslint-disable-next-line unicorn/no-null -- `decodeItem` answers `null` for a dropped item, as above
    return null;
  }
  return withValidUndo(withValidStatus(withValidVersion(stored)));
};

/**
 * The statuses a restored card may carry: every one but `pending`. A record
 * rather than a list, so a status added to `ApprovalStatus` fails the type
 * check here until it is placed.
 */
const SETTLED_STATUSES: Record<Exclude<ApprovalStatus, "pending">, true> = {
  allowed: true,
  denied: true,
  unanswered: true,
  failed: true,
};

const isSettledStatus = (status: string) =>
  Object.hasOwn(SETTLED_STATUSES, status);

/**
 * A restored approval card's status is a settled one. Anything else reads as
 * `unanswered`: a status a later build added (`failed` reached tabs on the
 * build before it, which drew a card with no label), or a `pending` card a
 * hand edit left, which nothing could ever resolve.
 */
const withValidStatus = (item: ChatItem): ChatItem => {
  if (item.kind !== "approval" || isSettledStatus(item.status)) return item;
  // Expected from a build ahead of or behind this one, so not a failure
  log.warn(
    `approval card ${item.id}: status ${item.status} read as unanswered`
  );
  return { ...item, status: "unanswered" };
};

/**
 * Whether a tool item's stored call can be replayed: a name and an output
 * that are non-empty text, an input that is a plain object (Anthropic refuses
 * any other, and an empty text block), and `failed` absent or `true`.
 */
const isReplayableCall = (call: unknown) => {
  if (!call || typeof call !== "object") return false;
  const { name, input, output, failed } = call as Record<string, unknown>;
  return (
    typeof name === "string" &&
    TOOL_NAME.test(name) &&
    typeof output === "string" &&
    output.trim() !== "" &&
    typeof input === "object" &&
    input !== null &&
    !Array.isArray(input) &&
    (failed === undefined || failed === true)
  );
};

/**
 * An approval card keeps an undo state only where Undo patch can leave one
 * (`PgAssistant.markUndone`, `markUndoStranded`, `clearUndoStranded`): on an
 * allowed patch card, as one of its states
 */
const withValidUndo = (item: ChatItem): ChatItem => {
  if (item.kind !== "approval" || item.undo === undefined) return item;
  const valid =
    item.status === "allowed" &&
    item.request.type === "patch" &&
    (item.undo === "done" || item.undo === "stranded");
  if (valid) return item;
  const card = { ...item };
  delete card.undo;
  return card;
};

const withValidVersion = (stored: ChatItem): ChatItem => {
  if (stored.updatedAt === undefined) return stored;
  if (
    typeof stored.updatedAt === "string" &&
    !Number.isNaN(Date.parse(stored.updatedAt))
  ) {
    return stored;
  }

  const item = { ...stored };
  delete item.updatedAt;
  return item;
};

/**
 * Read a stored thread back.
 *
 * Tolerant by design: this JSON sits in the browser's own storage where a user
 * can edit it, and a corrupt entry must cost one item rather than the whole
 * conversation.
 */
export const decodeThread = (stored: unknown): ChatItem[] =>
  Array.isArray(stored)
    ? stored.map(decodeItem).filter((item): item is ChatItem => item !== null)
    : [];

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("features/persistence/model/chat-codec", () => {
    const base = {
      id: "11111111-1111-4111-8111-111111111111",
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    const bigFile = Array.from({ length: 200 }, (_, i) => `line ${i}`).join(
      "\n"
    );

    describe("trimPatch", () => {
      it("keeps only the changed region plus context", () => {
        const after = bigFile.replace("line 100", "line one hundred");

        const trimmed = trimPatch(bigFile, after);

        expect(trimmed.before!.split("\n").length).toBeLessThan(10);
        expect(trimmed.before).toContain("line 100");
        expect(trimmed.after).toContain("line one hundred");
      });

      it("keeps enough context either side to read the change", () => {
        const after = bigFile.replace("line 100", "changed");

        const { before } = trimPatch(bigFile, after);

        expect(before).toContain("line 97");
        expect(before).toContain("line 103");
      });

      it("passes a new file through, since there is nothing to trim against", () => {
        expect(trimPatch(null, "a\nb")).toEqual({
          before: null,
          after: "a\nb",
        });
      });

      it("is a no-op when nothing changed", () => {
        expect(trimPatch("same", "same")).toEqual({
          before: "same",
          after: "same",
        });
      });

      it("handles a change at the very start", () => {
        const after = bigFile.replace("line 0", "first");
        const { after: trimmedAfter } = trimPatch(bigFile, after);

        expect(trimmedAfter).toContain("first");
        expect(trimmedAfter!.split("\n").length).toBeLessThan(10);
      });

      it("handles a change at the very end", () => {
        const after = bigFile.replace("line 199", "last");
        const { after: trimmedAfter } = trimPatch(bigFile, after);

        expect(trimmedAfter).toContain("last");
        expect(trimmedAfter!.split("\n").length).toBeLessThan(10);
      });
    });

    describe("encodeItem", () => {
      it("shrinks a patch approval to its changed region", () => {
        const item: ChatItem = {
          id: base.id,
          createdAt: base.createdAt,
          kind: "approval",
          status: "allowed",
          request: {
            type: "patch",
            path: "src/lib.rs",
            before: bigFile,
            after: bigFile.replace("line 100", "changed"),
          },
        };

        // Two whole copies of the file would be the naive encoding
        expect(JSON.stringify(encodeItem(item)).length).toBeLessThan(
          bigFile.length / 4
        );
      });

      it("keeps an undone patch undone and a reply's state", () => {
        const undone: ChatItem = {
          id: base.id,
          createdAt: base.createdAt,
          kind: "approval",
          status: "allowed",
          undo: "done",
          request: {
            type: "patch",
            path: "src/lib.rs",
            before: "a",
            after: "b",
          },
        };
        const cut: ChatItem = {
          id: base.id,
          createdAt: base.createdAt,
          kind: "assistant",
          text: "The program",
          state: "cut-off",
        };

        expect(encodeItem(undone)).toMatchObject({ undo: "done" });
        expect(encodeItem(cut)).toMatchObject({ state: "cut-off" });
        // And back, through JSON as storage and the server hold it
        const stored = JSON.parse(JSON.stringify([undone, cut]));
        expect(decodeThread(stored)).toEqual([undone, cut]);
      });

      it("stores a pending approval as unanswered, since it can never resume", () => {
        const item: ChatItem = {
          id: base.id,
          createdAt: base.createdAt,
          kind: "approval",
          status: "pending",
          request: {
            type: "command",
            name: "build",
            effect: "Builds the program",
          },
        };

        // Not `denied`: the user never said no, the session ended under the card
        expect(encodeItem(item)).toMatchObject({ status: "unanswered" });
      });

      it("leaves a settled approval's status alone", () => {
        for (const status of [
          "allowed",
          "denied",
          "unanswered",
          "failed",
        ] as const) {
          const item: ChatItem = {
            id: base.id,
            createdAt: base.createdAt,
            kind: "approval",
            status,
            request: { type: "command", name: "build", effect: "x" },
          };
          expect(encodeItem(item)).toMatchObject({ status });
        }
      });

      it("stores a command approval whole, being small already", () => {
        const request = {
          type: "command" as const,
          name: "deploy" as const,
          effect: "Spends SOL",
        };
        const item: ChatItem = {
          id: base.id,
          createdAt: base.createdAt,
          kind: "approval",
          status: "allowed",
          request,
        };

        expect(encodeItem(item)).toMatchObject({ request });
      });

      it("leaves non-approval items untouched", () => {
        const item: ChatItem = {
          id: base.id,
          createdAt: base.createdAt,
          kind: "user",
          text: "hi",
        };
        expect(encodeItem(item)).toEqual(item);
      });

      it("keeps an item's version, which the server and a pull decide on", () => {
        const updatedAt = "2026-01-01T00:00:05.000Z";
        const reply: ChatItem = {
          id: base.id,
          createdAt: base.createdAt,
          kind: "assistant",
          text: "done",
          updatedAt,
        };
        const approval: ChatItem = {
          id: base.id,
          createdAt: base.createdAt,
          kind: "approval",
          status: "allowed",
          request: { type: "command", name: "build", effect: "x" },
          updatedAt,
        };

        expect(encodeItem(reply)).toMatchObject({ updatedAt });
        expect(encodeItem(approval)).toMatchObject({ updatedAt });
        expect(
          encodeItem({
            id: approval.id,
            createdAt: approval.createdAt,
            kind: "approval",
            status: "pending",
            request: { type: "command", name: "build", effect: "x" },
            updatedAt,
          })
        ).toMatchObject({ status: "unanswered", updatedAt });
        expect(decodeItem(encodeItem(reply))).toMatchObject({ updatedAt });
      });
    });

    describe("decodeItem", () => {
      /** A stored patch card, as another build or a hand edit may have left it */
      const storedCardOf =
        (type: string) => (status: string, undo: unknown) => ({
          id: base.id,
          createdAt: base.createdAt,
          kind: "approval",
          status,
          undo,
          request:
            type === "patch"
              ? { type, path: "src/lib.rs", before: "a", after: "b" }
              : { type, name: "build" },
        });
      const storedCard = storedCardOf("patch");
      const undoOf = (item: ChatItem | null) =>
        item?.kind === "approval" ? item.undo : "not a card";

      it("reads a status it does not know as unanswered", () => {
        expect(
          decodeItem(storedCardOf("command")("superseded", undefined))
        ).toMatchObject({ status: "unanswered" });
      });

      it("reads a stored pending card as unanswered", () => {
        expect(
          decodeItem(storedCardOf("command")("pending", undefined))
        ).toMatchObject({ status: "unanswered" });
      });

      it("keeps a failed card's status", () => {
        expect(
          decodeItem(storedCardOf("command")("failed", undefined))
        ).toMatchObject({ status: "failed" });
      });

      it("keeps an allowed patch card's undo state", () => {
        expect(undoOf(decodeItem(storedCard("allowed", "stranded")))).toBe(
          "stranded"
        );
      });

      it("keeps a refused key's backend and a reply's origin, through storage and a merge", () => {
        const refused: ChatItem = {
          id: base.id,
          createdAt: base.createdAt,
          kind: "error",
          text: "OpenAI did not accept this key.",
          recover: { provider: "openai", model: "gpt-x" },
        };
        const reply: ChatItem = {
          id: "22222222-2222-4222-8222-222222222222",
          createdAt: base.createdAt,
          kind: "assistant",
          text: "hi",
          origin: { provider: "anthropic", effort: "high" },
        };

        const stored = JSON.parse(
          JSON.stringify(encodeThread([refused, reply]))
        );
        const decoded = decodeThread(stored);

        expect(decoded).toEqual([refused, reply]);
        expect(mergeThreads(decoded, [])).toEqual([refused, reply]);
      });

      it("drops an undo state the card cannot have", () => {
        expect(
          undoOf(decodeItem(storedCard("denied", "done")))
        ).toBeUndefined();
        expect(
          undoOf(decodeItem(storedCardOf("command")("allowed", "done")))
        ).toBeUndefined();
        expect(
          undoOf(decodeItem(storedCard("allowed", "maybe")))
        ).toBeUndefined();
      });
    });

    describe("decodeThread", () => {
      it("round-trips text items", () => {
        const items: ChatItem[] = [
          { id: base.id, createdAt: base.createdAt, kind: "user", text: "hi" },
          {
            createdAt: base.createdAt,
            id: "22222222-2222-4222-8222-222222222222",
            kind: "assistant",
            text: "hello",
          },
        ];

        expect(decodeThread(encodeThread(items))).toEqual(items);
      });

      it("round-trips every kind", () => {
        const items: ChatItem[] = [
          { id: base.id, createdAt: base.createdAt, kind: "user", text: "u" },
          {
            id: base.id,
            createdAt: base.createdAt,
            kind: "assistant",
            text: "a",
          },
          {
            id: base.id,
            createdAt: base.createdAt,
            kind: "tool",
            label: "read src/lib.rs",
          },
          {
            id: base.id,
            createdAt: base.createdAt,
            kind: "error",
            text: "boom",
          },
          {
            id: base.id,
            createdAt: base.createdAt,
            kind: "notice",
            text: "stopped",
          },
          {
            id: base.id,
            createdAt: base.createdAt,
            kind: "approval",
            status: "allowed",
            request: { type: "command", name: "build", effect: "x" },
          },
        ];

        expect(decodeThread(encodeThread(items))).toHaveLength(items.length);
      });

      it("keeps a tool item's stored call", () => {
        const items: ChatItem[] = [
          {
            id: base.id,
            createdAt: base.createdAt,
            kind: "tool",
            label: "read_file",
            call: {
              name: "read_file",
              input: { path: "src/lib.rs" },
              output: "fn main() {}",
              failed: true,
            },
          },
        ];

        expect(decodeThread(encodeThread(items))).toEqual(items);
      });

      it.each([
        ["a name that is not text", { name: 1, input: {}, output: "x" }],
        ["an empty name", { name: "", input: {}, output: "x" }],
        [
          "a name no backend takes",
          { name: "functions.read", input: {}, output: "x" },
        ],
        ["no input", { name: "read_file", output: "x" }],
        [
          "an input that is text",
          { name: "read_file", input: "{", output: "x" },
        ],
        [
          "an input that is a list",
          { name: "read_file", input: [], output: "x" },
        ],
        [
          "an output that is not text",
          // eslint-disable-next-line unicorn/no-null -- stored JSON: `null` is what a bad row holds
          { name: "read_file", input: {}, output: null },
        ],
        ["an empty output", { name: "read_file", input: {}, output: " " }],
        [
          "failed: false",
          { name: "read_file", input: {}, output: "x", failed: false },
        ],
        // eslint-disable-next-line unicorn/no-null -- stored JSON: `null` is what a bad row holds
        ["no call at all", null],
      ])("drops a tool item whose stored call has %s", (_, call) => {
        const stored = {
          id: base.id,
          createdAt: base.createdAt,
          kind: "tool",
          label: "read_file",
          call,
        };

        expect(decodeThread([stored])).toEqual([]);
      });

      it.each([
        ["a wrapped input", { value: "{bad" }, "x"],
        ["an omitted input", { omitted: "9000 characters of input" }, "x"],
        ["no output", {}, "(no output)"],
        // eslint-disable-next-line max-params -- `it.each` spreads each row of the table into the callback
      ])("keeps a stored call with %s through storage", (_, input, output) => {
        const record: ChatItem = {
          id: base.id,
          createdAt: base.createdAt,
          kind: "tool",
          label: "read_file",
          call: { name: "read_file", input, output, failed: true },
        };

        expect(
          decodeThread(JSON.parse(JSON.stringify(encodeThread([record]))))
        ).toEqual([record]);
      });

      it("keeps a stored call through a merge with a local copy of the same item", () => {
        const record: ChatItem = {
          id: base.id,
          createdAt: base.createdAt,
          kind: "tool",
          label: "read_file",
          call: { name: "read_file", input: {}, output: "fn main() {}" },
        };
        const pulled = decodeThread(JSON.parse(JSON.stringify([record])));

        expect(mergeThreads([record], pulled)).toEqual([record]);
        expect(mergeThreads(pulled, [record])).toEqual([record]);
      });

      it("drops hand-edited junk rather than throwing", () => {
        expect(decodeThread([{ nonsense: true }, null, 7])).toEqual([]);
        expect(decodeThread("not an array")).toEqual([]);
        expect(decodeThread(undefined)).toEqual([]);
      });

      it("keeps the good items in a partly corrupt thread", () => {
        const good = {
          id: base.id,
          createdAt: base.createdAt,
          kind: "user" as const,
          text: "hi",
        };

        expect(decodeThread([good, null, { kind: "user" }])).toEqual([good]);
      });

      it("rejects an unknown kind, which would render as nothing", () => {
        expect(
          decodeItem({
            id: base.id,
            createdAt: base.createdAt,
            kind: "wat",
            text: "x",
          })
        ).toBeNull();
      });

      it("requires an id and a timestamp, which ordering depends on", () => {
        expect(
          decodeItem({ kind: "user", text: "x", createdAt: base.createdAt })
        ).toBeNull();
        expect(decodeItem({ kind: "user", text: "x", id: base.id })).toBeNull();
      });

      it("drops an updatedAt that does not parse, keeping the item", () => {
        // The server refuses a whole thread over one item it cannot cast, so a
        // bad stamp kept would fail every push of the thread for ever
        const unstamped = {
          id: base.id,
          createdAt: base.createdAt,
          kind: "user",
          text: "hi",
        };
        /** `unstamped`, carrying `updatedAt` as stored */
        const stampedWith = (updatedAt: unknown) => ({
          id: base.id,
          createdAt: base.createdAt,
          kind: "user",
          text: "hi",
          updatedAt,
        });

        for (const updatedAt of ["yesterday", 42, null]) {
          expect(decodeItem(stampedWith(updatedAt))).toEqual(unstamped);
        }
        expect(decodeThread([stampedWith("nope")])).toEqual([unstamped]);
      });
    });
  });
}
