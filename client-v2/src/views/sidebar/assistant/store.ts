import type { AgentRefusalReason } from "@/features/agent";
import type { McpServerEntry, McpTool } from "@/features/mcp";
import {
  closeConnection,
  listGatewayServers,
  listTools,
  LOCAL_MCP_SERVERS,
  mcpTelemetry,
  sameConnection,
} from "@/features/mcp";
import type {
  ModelProvider,
  ToolDefinition,
  ToolResultEvent,
} from "@/shared/lib/ai";
import { redactKey } from "@/shared/lib/ai";
import { createLogger } from "@/shared/lib/logger";

import { PgSession } from "../../../features/auth";
import {
  isToolCallRecord,
  report,
  type ToolCallRecord,
  toToolCallRecordWith,
} from "../../../features/persistence";
import {
  mergeThreads,
  versionOf,
} from "../../../features/persistence/model/chat-codec";
import {
  capThread,
  MAX_MESSAGES_PER_THREAD,
  PgChatStorage,
} from "../../../features/persistence/model/chat-storage";
import { uuid } from "../../../shared/lib/ids";
import type { Disposable } from "../../../utils";
import type { SkillEntry } from "./grounding";
import { isAlwaysOn, listGatewaySkills, skillsTelemetry } from "./grounding";
import { type BackendParams, paramsOf } from "./model/backend-params";
import { forgetBackend, rememberBackend } from "./model/remembered-backend";
import {
  type CredentialField,
  encodeToolConfig,
  readToolConfig,
  type ToolConfig,
  writeToolConfig,
} from "./model/tool-config";
import {
  type Effort,
  isDefaultBackend,
  type KeyHold,
  PROVIDERS,
} from "./model/types";

export { isToolCallRecord, type ToolCallRecord };

const log = createLogger("assistant:store");

/**
 * What a surface hands the assistant to narrow it while it is shown, such as
 * a tutorial: its own context, its state now, its own tools, and which of the
 * assistant's tools may still run. The assistant never imports the surface.
 */
export interface AssistantMode {
  /** A name for logs and refusals: `tutorial` */
  name: string;
  /** Sent with every turn as a system message, after the project's state */
  context(): string;
  /**
   * The surface's state as it is now, sent after the thread's history as a
   * second text part of the newest message. The history keeps that message as
   * typed, so the state is never stored and each turn sends it fresh. An empty
   * or blank string adds no part: the message goes as typed
   */
  now?(): string;
  /** Tools of the surface's own, offered beside the allowed ones */
  tools: readonly ToolDefinition[];
  /** Whether one of the assistant's own tools may run; a refused one answers
   * the model with a refusal instead */
  allows(name: string): boolean;
  /** Why a refused tool cannot run here, and what to do instead, told to the model */
  refusal: string;
}

/** A change the assistant wants to make, waiting on the user */
export interface PatchApproval {
  type: "patch";
  path: string;
  /** Current content, or `null` when the file does not exist yet */
  before: string | null;
  after: string;
}

/** A command the assistant wants to run, waiting on the user */
export interface CommandApproval {
  type: "command";
  name: "build" | "deploy";
  /** Plain-language description of what running it will do */
  effect: string;
  /**
   * The card's title, a question naming the program, and for a deploy the
   * network and, when it could be estimated, the cost; absent on a card
   * saved without one, which falls back to its name
   */
  question?: string;
}

/** A tool call on an MCP server the user added, waiting on the user */
export interface ToolApproval {
  type: "tool";
  /** The server's name, as the user named it */
  server: string;
  tool: string;
  /** Where the call goes: the host of the server's URL */
  host: string;
  /** The call's arguments, as pretty-printed JSON, shown in full */
  input: string;
  /** Plain-language description of what allowing it does */
  effect: string;
  question: string;
}

export type ApprovalRequest = PatchApproval | CommandApproval | ToolApproval;

/** How an approval was answered, and which card it was asked on */
export interface ApprovalAnswer {
  id: string;
  allowed: boolean;
}

/**
 * `unanswered` exists only on a restored card: the session ended while the
 * question was still on screen. Kept apart from `denied` because the user
 * never said no, and history that puts words in their mouth is worse than
 * history that admits the turn was cut short.
 *
 * `failed` is a card the user allowed whose tool then did not do it: a write
 * that threw, a build or a deploy that failed, a deploy the network changed
 * under. Kept apart from
 * `allowed`, which the card shows as "Applied".
 */
export type ApprovalStatus =
  | "pending"
  | "allowed"
  | "denied"
  | "unanswered"
  | "failed";

/** What every rendered item carries, whatever its kind */
interface ChatItemBase {
  /**
   * Minted on the client, so appending the same item twice -- a re-sync, or a
   * second device -- collapses on the primary key instead of duplicating.
   */
  id: string;
  /** ISO 8601. Orders a restored thread; `id` breaks ties. */
  createdAt: string;
  /**
   * ISO 8601, set on every change to an item that already exists: text
   * streaming into a reply, an approval being answered or getting its
   * outcome. Absent until the first one, so an item's version is
   * `updatedAt ?? createdAt`.
   *
   * It is what lets the server and a pull keep the newer of two copies of the
   * same id: see `mergeThreads` in `chat-codec` and `appendMessages` in
   * `conversations.mjs`.
   */
  updatedAt?: string;
}

export { paramsOf };
export type { BackendParams };

export type ChatItem =
  | (ChatItemBase & { kind: "user"; text: string })
  | (ChatItemBase & {
      kind: "assistant";
      text: string;
      /**
       * What produced this reply. Absent on a thread restored from before
       * replies recorded it, and on one written while nothing was connected.
       */
      origin?: BackendParams;
      /**
       * `streaming` while a turn writes it, `cut-off` when its request failed
       * or a switch of backend cut its turn mid-reply; absent once it
       * finished. See `PgAssistant.isCutOff`.
       */
      state?: "streaming" | "cut-off";
    })
  | (ChatItemBase & {
      kind: "tool";
      label: string;
      /**
       * Present on the item `addToolResult` writes when a tool returns or
       * throws: the call as the model made it and what it read back, so a
       * provider built for this thread later replays it (`toReplayMessagesWith`).
       * The thread draws nothing for such an item; any marker the tool wrote
       * (`addToolCall`) is drawn as before.
       */
      call?: ToolCallRecord;
    })
  | (ChatItemBase & {
      kind: "approval";
      request: ApprovalRequest;
      status: ApprovalStatus;
      /** Set once the tool has actually run */
      outcome?: string;
      /**
       * Where Undo patch left an applied patch (`PgPatchUndo`): `done`, the
       * file is back as it was; `stranded`, an Undo threw and left the file
       * holding neither the patch nor the original. Only on an `allowed`
       * patch card, written only by `markUndone`, `markUndoStranded` and
       * `clearUndoStranded`, and checked again on decode (`chat-codec`). Beside
       * `status` rather than a fifth status, because `ApprovalStatus` is what
       * the codec and the server read, and the patch was allowed when it ran.
       * `outcome` is only the card's wording.
       */
      undo?: UndoState;
    })
  | (ChatItemBase & {
      kind: "error";
      text: string;
      /**
       * The backend whose key the provider refused with a 401, for Change key
       * to reopen Connect a model on it; a 403 keeps the provider's own
       * message (`isRejectedKey` in `use-turn`). Never the key.
       */
      recover?: BackendParams;
    })
  /** Something the panel did, not the model — e.g. the user stopped the turn */
  | (ChatItemBase & { kind: "notice"; text: string });

/** Whether two connections reach the same backend with the same key and choices */
const isSame = (a: Connection | null, b: Connection) =>
  !!a &&
  a.id === b.id &&
  a.apiKey === b.apiKey &&
  a.endpoint?.baseUrl === b.endpoint?.baseUrl &&
  a.endpoint?.model === b.endpoint?.model &&
  a.settings?.model === b.settings?.model &&
  a.settings?.effort === b.settings?.effort;

/**
 * Whether the turn ending at the last item already produced an approval card.
 *
 * "Make this change" is offered on a finished reply, but never on one whose
 * turn already wrote its patch — asking again just rewrites the same file.
 */
export const turnProducedApproval = (items: readonly ChatItem[]) => {
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].kind === "user") return false;
    if (items[i].kind === "approval") return true;
  }
  return false;
};

/**
 * Whether the turn ending at the last item actually wrote something.
 *
 * Stricter than `turnProducedApproval`, which counts a card the user denied
 * or whose tool failed.
 * An action offered on the strength of a rejected patch would point at code
 * that is not there.
 */
export const turnAppliedApproval = (items: readonly ChatItem[]) => {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === "user") return false;
    if (item.kind === "approval" && item.status === "allowed") return true;
  }
  return false;
};

/** A patch card's outcome once `write_file` wrote its file */
export const wroteOutcome = (path: string) => `Wrote ${path}`;

/** Where Undo patch left a card; see the approval item's `undo` */
export type UndoState = "done" | "stranded";

const UNDO_STRANDED = "Undo did not finish:";

/** A card's outcome when its Undo threw and did not finish */
export const undoStrandedOutcome = ({
  path,
  why,
  created,
}: {
  path: string;
  why: string;
  created: boolean;
}) =>
  `${UNDO_STRANDED} ${path} ${why}.` +
  (created ? " It did not exist before the patch." : "");

/** What the thread says where the user stopped a turn */
export const STOPPED_NOTICE = "Stopped.";

/** Whether `item` is the notice a stopped turn leaves */
export const isStoppedNotice = (item: ChatItem) =>
  item.kind === "notice" && item.text === STOPPED_NOTICE;

/**
 * What the thread says when the connection dropped with no reply text to
 * keep (a cut-off reply says so on the reply instead): the browser's own
 * words ("Load failed", "Failed to fetch") say nothing to the user
 */
export const CONNECTION_LOST =
  "The connection dropped. Check your connection and try again.";

/** Whether `item` is the error `CONNECTION_LOST` wrote, which offers Try again */
export const isConnectionLost = (item: ChatItem) =>
  item.kind === "error" && item.text === CONNECTION_LOST;

/** Shown when disconnecting could not remove a key an older build kept in this tab */
export const KEY_NOT_FORGOTTEN =
  "Your key could not be removed from this tab's storage. Close this tab to " +
  "remove it.";

/**
 * Above a conversation that sync put in place of the one this device held,
 * which the account had deleted (HOO-1921). Not "tutorial": a delete of any
 * live project's conversation reads the same here.
 */
export const THREAD_REPLACED =
  "This conversation was started again on another device, so this one now " +
  "shows that conversation.";

/**
 * Shown on a thread that could not be read. Its file may still be recoverable
 * by hand, so nothing is written over it -- which means nothing typed here is
 * kept either, and the user has to be told.
 */
export const THREAD_NOT_SAVED =
  "This conversation could not be read from this device's storage, so new " +
  "messages here are not saved.";

/** Whether the open thread may be written, and why not -- see `_writes` */
type ThreadWrites = "open" | "reading" | "unreadable";

/** Which backend the panel is talking to, and what it needs to reach it */
export interface Connection {
  id: ModelProvider;
  apiKey: string;
  endpoint?: { baseUrl: string; model: string };
  /** Model and effort, for backends that pick them without a base URL */
  settings?: { model: string; effort: Effort };
}

/** A prompt the panel is asked to run on the user's behalf */
export interface PromptRequest {
  text: string;
  /** `false` puts it in the composer instead, for the user to edit and send */
  send: boolean;
}

/**
 * Where asking the deployment for its hosted model stands: not asked yet, in
 * flight, failed (no answer, an error status or a bad body), or answered,
 * whether with a model or with none
 */
export type DefaultProbe = "unasked" | "checking" | "unreachable" | "answered";

/** What the panel is doing right now */
export type AssistantStatus =
  /** Waiting for the user to type */
  | "idle"
  /** A turn is in flight */
  | "running"
  /** A turn is in flight but blocked on an approval */
  | "awaiting";

/**
 * How long a cut turn may take to unwind before it is reported. Long enough
 * for a build or a deploy already under way to come back on its own.
 */
const CUT_TURN_OVERDUE_MS = 120_000;

/**
 * How long a reply another device is writing may go without a newer copy
 * arriving here before it reads as cut off. Its device pushes the finished copy at the end
 * of the turn, so a reply this quiet is one that turn left behind.
 */
const STREAM_QUIET_MS = 120_000;

const makeId = uuid;
const now = () => new Date().toISOString();

let lastCreated = 0;

/**
 * When a new item is made: now, but strictly later than the item made before
 * it in this tab. Items are ordered by `createdAt` wherever threads merge
 * (`mergeThreads`), and a tie falls to the id, which is random, so a message
 * and the reply started in the same millisecond came back either way round.
 */
const created = () => {
  lastCreated = Math.max(Date.now(), lastCreated + 1);
  return new Date(lastCreated).toISOString();
};

/**
 * Mark an existing item as changed now.
 *
 * Strictly later than its previous version, even when the clock says
 * otherwise: two deltas in one millisecond, or a clock stepped backwards,
 * would otherwise give the newer copy a version that does not beat the older
 * one, and the server would keep the shorter reply.
 *
 * In memory only. Persisting is the caller's `_emit`, which every mutator
 * makes anyway, so stamping adds no storage write of its own -- not even per
 * streamed token, where `_emit` already writes once.
 */
const stamp = (item: ChatItem) => {
  const at = now();
  // `NaN` for a version that does not parse, which compares false and so
  // falls through to the clock rather than throwing on `new Date(NaN)`
  const previous = versionOf(item);
  item.updatedAt =
    previous >= Date.parse(at) ? new Date(previous + 1).toISOString() : at;
};

/**
 * Whether `items` holds anything `stored` lacks, or a newer copy of what it
 * has. A version that does not parse counts as newer, so nothing is judged
 * already kept on a guess.
 */
const holdsNewer = (
  items: readonly ChatItem[],
  stored: readonly ChatItem[]
) => {
  const versions = new Map(stored.map((item) => [item.id, versionOf(item)]));
  return items.some(
    (item) => !(versionOf(item) <= (versions.get(item.id) ?? NaN))
  );
};

/**
 * Everything the panel renders.
 *
 * The API key is held in memory only, so a reload asks for it again; it is
 * never written to browser storage (HOO-2423). See `remembered-backend` and
 * the spec `openspec/specs/assistant-own-key/spec.md`.
 * Conversation items are durable: the open thread is mirrored to IndexedDB on
 * every change under its own thread id, which `PgThreadIndex` maps from the
 * workspace, so a reload and a project switch both come back to the right
 * conversation. See `docs/persistent-conversations-spec.md`.
 */
/** What `addToolResultWith` stores of a tool's return or throw */
type ToolResultRecord = Pick<
  ToolResultEvent,
  "toolName" | "input" | "output" | "failed"
>;

/**
 * The hosted default's limit a refusal recorded: a daily cap comes back at
 * `until`, the next 00:00 UTC; a spent pool names no time.
 */
export type LimitReached =
  | { reason: "daily-cap"; until: number }
  | { reason: "pool-exhausted" };

export class PgAssistant {
  static get items(): readonly ChatItem[] {
    return PgAssistant._items;
  }

  static get status() {
    return PgAssistant._status;
  }

  /**
   * Which backend is selected, and its key. Held in memory only;
   * `rememberBackend` keeps the backend's parameters, never the key.
   */
  static get connection() {
    return PgAssistant._connection;
  }

  static get isConnected() {
    return !!PgAssistant._connection;
  }

  /** Whether Connect a model is open; reconnects stand down while it is */
  static get isPickingBackend() {
    return PgAssistant._pickingBackend;
  }

  /**
   * Choose a backend for this tab, keeping the conversation.
   *
   * A switch to a different backend does not clear the thread: `useTurn`
   * rebuilds the provider for the new connection from the thread's messages
   * and finished tool calls (`toReplayMessagesWith`), as it does after a
   * reload, so the next turn goes to the new backend with the conversation so
   * far, and each reply's `origin` says which backend wrote it. Clearing here
   * dropped the thread from the screen whenever the user entered their key
   * again in a new tab (HOO-1719). Marks Connect a model closed.
   *
   * @param connection which provider, its key, and whatever it needs to be
   * reached — a base URL and model, or a model and effort
   */
  static connect(connection: Connection) {
    const next: Connection = {
      ...connection,
      apiKey: connection.apiKey.trim(),
    };
    const sameBackend = isSame(PgAssistant._connection, next);
    // A turn still running on the old backend is cut, not carried over: it
    // would go on spending the old key, and every reply it starts from here
    // would be stamped with the new backend's `origin`, which `threadBackend`
    // then trusts to pick where the next send goes
    if (!sameBackend) PgAssistant._cutTurn();
    // Another backend is not under the hosted default's limit
    if (!sameBackend) PgAssistant._clearLimit();
    PgAssistant._forgetProbeFailure();
    PgAssistant._connection = next;
    PgAssistant._pickingBackend = false;
    // So a later load can offer this backend again: its parameters, never
    // its key. See `remembered-backend`.
    rememberBackend(next);

    // `_emitOnly`, because nothing here is the user writing to the
    // conversation
    PgAssistant._emitOnly();
  }

  /**
   * Switch the model or effort on the connected backend, keeping the thread.
   *
   * Like `connect`, keeps the thread: the provider for the next turn is
   * rebuilt from what is rendered (`useTurn` compares connection identity),
   * so the new settings apply to the next turn and the transcript on screen
   * stays the history it works from.
   * Remembered as `connect` remembers, so the next Connect a model is preset
   * to the new model and effort. `_emitOnly` for the same reason as `connect`: nothing
   * here is the user writing to the conversation.
   *
   * @throws when `canTune(next)` is false
   */
  static tune(next: Connection) {
    if (!PgAssistant.canTune(next)) {
      throw new Error("tune changes model or effort, not the backend");
    }
    PgAssistant._connection = next;
    rememberBackend(next);
    PgAssistant._emitOnly();
  }

  /** Whether `tune(next)` would take it: the connected backend, with its key */
  static canTune(next: Connection) {
    const current = PgAssistant._connection;
    return (
      !!current && current.id === next.id && current.apiKey === next.apiKey
    );
  }

  /**
   * Whether the panel's turn is busy by its own reckoning (`useTurn`'s
   * `busy`), which runs ahead of `status`: a send still finding its backend,
   * a message waiting on a busy model. `useTurn` reports it here so every
   * Delete my key, including the one in Settings where the panel may not be
   * mounted, reads the same answer from `keyHold`.
   */
  static markTurnBusy(busy: boolean) {
    if (PgAssistant._turnBusy === busy) return;
    PgAssistant._turnBusy = busy;
    PgAssistant._emitOnly();
  }

  /** Whether Delete my key can act now, the one answer every offer of it reads */
  static get keyHold(): KeyHold {
    const id = PgAssistant._connection?.id;
    if (!PROVIDERS.find((p) => p.id === id)?.needsKey) return "none";
    const busy =
      PgAssistant._turnBusy ||
      PgAssistant._status !== "idle" ||
      PgAssistant.turnRunning;
    return busy ? "busy" : "ready";
  }

  /** Mark Connect a model open, keeping the conversation */
  static pickBackend() {
    PgAssistant._pickingBackend = true;
    PgAssistant._emit();
  }

  /**
   * Whether the connection is the default backend while nobody is signed in.
   * `/api/agent` refuses every turn then, so `useTurn` treats it as nothing
   * connected and a send opens Connect a model, which offers sign-in.
   */
  static get needsSignIn() {
    return isDefaultBackend(PgAssistant._connection?.id) && !PgSession.get();
  }

  /**
   * Why the hosted default refused the last turn under a limit in this tab,
   * or undefined once that has lifted: a daily cap holds until the next
   * 00:00 UTC, a spent pool until a turn goes through, since only the
   * upstream knows when it refills. Either clears when another backend is
   * connected, the backend is forgotten, or someone else signs in, since the
   * allowance is per user. No endpoint reports the allowance, so a reload
   * forgets it until the next refusal.
   */
  static get limitReached(): LimitReached | undefined {
    const limit = PgAssistant._limitReached;
    if (!limit || limit.userId !== PgSession.get()?.id) return undefined;
    if (limit.reached.reason === "pool-exhausted") return limit.reached;
    return Date.now() < limit.reached.until ? limit.reached : undefined;
  }

  /**
   * Record a turn the hosted default refused under its daily cap or spent
   * pool. Nothing is recorded when another backend is connected by the time
   * the refusal arrives: the limit is the hosted default's, and a key of the
   * user's own is not under it.
   */
  static markLimitReached(reason: AgentRefusalReason) {
    if (!isDefaultBackend(PgAssistant._connection?.id)) return;
    PgAssistant._clearLimit();
    const userId = PgSession.get()?.id;
    if (reason === "pool-exhausted") {
      PgAssistant._limitReached = { reached: { reason }, userId };
    } else {
      const at = new Date(Date.now());
      const until = Date.UTC(
        at.getUTCFullYear(),
        at.getUTCMonth(),
        at.getUTCDate() + 1
      );
      PgAssistant._limitReached = { reached: { reason, until }, userId };
      PgAssistant._armLimitTimer(until);
    }
    PgAssistant._emitOnly();
  }

  /**
   * A turn on the hosted default went through, so whatever refused the last
   * one has lifted: a spent pool can refill well before 00:00 UTC.
   */
  static limitLifted() {
    if (!PgAssistant._limitReached) return;
    PgAssistant._clearLimit();
    PgAssistant._emitOnly();
  }

  /** Where asking the deployment for its hosted model stands, for the status */
  static get defaultProbe(): DefaultProbe {
    return PgAssistant._defaultProbe;
  }

  /** Set by the default-backend probe as it asks and as it hears back */
  static setDefaultProbe(probe: DefaultProbe) {
    if (PgAssistant._defaultProbe === probe) return;
    PgAssistant._defaultProbe = probe;
    PgAssistant._emitOnly();
  }

  /**
   * The model the deployment's hosted default serves, by id, as its status
   * named it; `undefined` before it answers, or when it named none. The status and
   * Settings name the hosted model from it rather than say "default".
   */
  static get hostedModel(): string | undefined {
    return PgAssistant._hostedModel;
  }

  /** Set by the default-backend probe once the deployment has named its model */
  static setHostedModel(model: string | undefined) {
    if (PgAssistant._hostedModel === model) return;
    PgAssistant._hostedModel = model;
    PgAssistant._emitOnly();
  }

  /** Mark Connect a model closed without changing anything */
  static keepBackend() {
    PgAssistant._pickingBackend = false;
    PgAssistant._emit();
  }

  /**
   * Drop the backend and the key, and clear the conversation with it.
   *
   * What Delete my key does, in Settings and in the assistant head's More. If
   * a key an older build kept could not be removed from this tab's storage, a
   * notice in the panel says how to get rid of it.
   *
   * @returns whether no key is left in this tab's storage; Settings, which
   * covers the panel and its notice, says so in its own row when it is not
   */
  static disconnect() {
    PgAssistant._connection = null;
    PgAssistant._clearLimit();
    PgAssistant._forgetProbeFailure();
    PgAssistant._pickingBackend = false;
    // Disconnecting is the user saying *not* to reconnect; without this the
    // next load would quietly undo it
    const forgotten = forgetBackend();
    PgAssistant.clear();
    if (forgotten) return true;

    // `_emitOnly`, like `clear`: the notice is about this tab, and `_emit`
    // would write it over the stored conversation `clear` just left alone
    PgAssistant._items.push({
      kind: "notice",
      id: makeId(),
      createdAt: created(),
      text: KEY_NOT_FORGOTTEN,
    });
    PgAssistant._emitOnly();
    return false;
  }

  /** Every skill the server listed, on or off, in its order */
  static get skills(): readonly SkillEntry[] {
    return PgAssistant._skills;
  }

  /** Whether the last `loadSkills` failed, so the list is empty for that reason */
  static get skillsUnavailable() {
    return PgAssistant._skillsUnavailable;
  }

  /** The listed skills the model may load this session: the user's choice, else the entry's `enabled` */
  static get enabledSkills(): readonly SkillEntry[] {
    return PgAssistant._skills.filter(
      (skill) =>
        isAlwaysOn(skill) ||
        (PgAssistant._skillChoices.get(skill.id) ?? skill.enabled)
    );
  }

  /** The ids of {@link PgAssistant.enabledSkills} */
  static get enabledSkillIds(): readonly string[] {
    return PgAssistant.enabledSkills.map((skill) => skill.id);
  }

  static setSkillEnabled(id: string, enabled: boolean) {
    const skill = PgAssistant._skills.find((entry) => entry.id === id);
    if (!skill || isAlwaysOn(skill)) return;
    PgAssistant._skillChoices = new Map(PgAssistant._skillChoices).set(
      id,
      enabled
    );
    skillsTelemetry.track("skills_toggled", { id, enabled });
    PgAssistant._writeToolConfig();
    PgAssistant._emit();
  }

  /**
   * Ask the server which skills it offers. A failure leaves no skills and
   * marks the list unavailable: there is no built-in list to fall back to.
   * An answer overtaken by a later call is dropped.
   */
  static async loadSkills() {
    const seq = ++PgAssistant._skillsSeq;
    const account = PgSession.get()?.id;
    try {
      const skills = await listGatewaySkills();
      if (seq !== PgAssistant._skillsSeq) return;
      PgAssistant._skills = skills;
      PgAssistant._skillsUnavailable = false;
      PgAssistant._skillsListedFor = account;
    } catch (error) {
      if (seq !== PgAssistant._skillsSeq) return;
      // The slice logged the cause; the tab tells the user the server reported none
      log.debug("No skills: the skills route failed", {
        context: { error: String(error) },
      });
      PgAssistant._skills = [];
      PgAssistant._skillsUnavailable = true;
      PgAssistant._skillsListedFor = undefined;
    }
    PgAssistant._emit();
  }

  /**
   * Every MCP server, enabled or not: the gateway's own, then local additions.
   *
   * Held as two lists because they have different owners. The gateway decides
   * what it serves and the client cannot edit that; a local entry is an
   * addition. Merging them into one editable list would let Apply silently
   * delete a server the gateway still offers.
   *
   * Ids are unique: a local entry whose id the gateway serves is left out,
   * because tool names and connections are keyed by id.
   */
  static get mcpServers(): readonly McpServerEntry[] {
    const gatewayIds = new Set(PgAssistant._gatewayServers.map((s) => s.id));
    return [
      ...PgAssistant.gatewayMcpServers,
      ...PgAssistant._localServers.filter((s) => !gatewayIds.has(s.id)),
    ];
  }

  /** Local entries the gateway took over by serving the same id; kept for when it stops */
  static get shadowedMcpServers(): readonly McpServerEntry[] {
    const gatewayIds = new Set(PgAssistant._gatewayServers.map((s) => s.id));
    return PgAssistant._localServers.filter((s) => gatewayIds.has(s.id));
  }

  /** The gateway's own upstreams, as it reported them, with the user's on/off state applied */
  static get gatewayMcpServers(): readonly McpServerEntry[] {
    return PgAssistant._gatewayServers.map((server) =>
      PgAssistant._gatewayServersOff.has(server.id)
        ? { ...server, enabled: false }
        : server
    );
  }

  /**
   * Whether the deployment's gateway serves this server, and so its operator
   * answers for it; the user's own servers are asked about call by call
   */
  static isGatewayMcpServer(id: string): boolean {
    return PgAssistant._gatewayServers.some((server) => server.id === id);
  }

  /** Only the entries the user added, which is what the editor edits */
  static get localMcpServers(): readonly McpServerEntry[] {
    return PgAssistant._localServers;
  }

  /** Per local entry, the credentials a reload took from it, until that entry is next applied with a change */
  static get missingMcpCredentials(): ReadonlyMap<
    string,
    readonly CredentialField[]
  > {
    return PgAssistant._missingCredentials;
  }

  /** The servers a turn should actually declare */
  static get enabledMcpServers(): readonly McpServerEntry[] {
    return PgAssistant.mcpServers.filter((s) => s.enabled && s.url.trim());
  }

  /** Replace the local additions — edited as one JSON document */
  static setMcpServers(servers: readonly McpServerEntry[]) {
    const before = new Map(PgAssistant._localServers.map((s) => [s.id, s]));
    PgAssistant._replaceServers(() => {
      PgAssistant._localServers = servers;
    });
    // Applying an entry is the user's answer, with or without those fields; one they left as it was is still owed
    PgAssistant._missingCredentials = new Map(
      Array.from(PgAssistant._missingCredentials).filter(([id]) => {
        const next = servers.find((s) => s.id === id);
        return next && JSON.stringify(next) === JSON.stringify(before.get(id));
      })
    );
    PgAssistant._writeToolConfig();
    PgAssistant._emit();
  }

  /**
   * Turn one server on or off. A gateway entry keeps the gateway's own copy
   * and records the choice beside it; a local entry's `enabled` field is the
   * choice, so the editor shows the same state.
   */
  static setMcpServerEnabled(id: string, enabled: boolean) {
    const gateway = PgAssistant._gatewayServers.some(
      (server) => server.id === id
    );
    if (gateway) {
      const off = new Set(PgAssistant._gatewayServersOff);
      if (enabled) off.delete(id);
      else off.add(id);
      PgAssistant._gatewayServersOff = off;
    } else {
      PgAssistant._localServers = PgAssistant._localServers.map((server) =>
        server.id === id ? { ...server, enabled } : server
      );
    }
    mcpTelemetry.track("mcp_server_toggled", {
      server: gateway ? "gateway" : "user",
      enabled,
    });
    PgAssistant._writeToolConfig();
    PgAssistant._emit();
  }

  /**
   * Apply a change to either server list, closing the connection of every id
   * it removes or points at another URL, and dropping that id's cached tools.
   */
  private static _replaceServers(change: () => void) {
    const before = PgAssistant.mcpServers;
    change();
    const after = new Map(PgAssistant.mcpServers.map((s) => [s.id, s]));
    // Another connection under the same id (an edit, or the gateway taking over a local id) is another server's session and tools
    const gone = before
      .filter((server) => {
        const next = after.get(server.id);
        return !next || !sameConnection(next, server);
      })
      .map((server) => server.id);
    for (const id of gone) closeConnection(id);
    if (gone.length) {
      const tools = { ...PgAssistant._mcpTools };
      for (const id of gone) delete tools[id];
      PgAssistant._mcpTools = tools;
    }
  }

  /**
   * Ask the gateway what it serves.
   *
   * Failure is not surfaced: running under a plain `craco start` there is no
   * `/api`, and that should leave the panel working with local additions and
   * skills rather than showing an error nobody can act on. An answer overtaken
   * by a later call is dropped.
   */
  static async loadMcpServers() {
    const seq = ++PgAssistant._gatewayServersSeq;
    const account = PgSession.get()?.id;
    try {
      const gateway = await listGatewayServers();
      if (seq !== PgAssistant._gatewayServersSeq) return;
      PgAssistant._gatewayServersListedFor = account;
      PgAssistant._replaceServers(() => {
        PgAssistant._gatewayServers = gateway;
      });
      PgAssistant._emit();
    } catch (err) {
      if (seq === PgAssistant._gatewayServersSeq) {
        PgAssistant._gatewayServersListedFor = undefined;
      }
      log.warn("MCP gateway unavailable; using local servers only", {
        context: { error: err },
      });
    }
  }

  /**
   * Learn which skills and servers exist, and what the servers offer. Tool
   * discovery waits on the server list only, never on the skills route.
   * The user's stored edits come first, so nothing is asked of a server they
   * turned off. Safe to call again, as on every mount and session change.
   */
  static async initMcp() {
    await PgAssistant._readToolConfig();
    await Promise.all([
      PgAssistant.loadMcpServers().then(() => PgAssistant.discoverMcpTools()),
      PgAssistant.loadSkills(),
    ]);
  }

  /** Layer the stored edits under anything already edited this session, once per page */
  private static _readToolConfig() {
    PgAssistant._toolConfigRead ??= readToolConfig()
      .then((read) => {
        PgAssistant._canWriteToolConfig = read.kind !== "unreadable";
        // Storage failing may pass, so the next write reads again
        if (read.kind === "unreadable") PgAssistant._toolConfigRead = undefined;
        if (read.kind === "found") PgAssistant._layerToolConfig(read.config);
      })
      // Remembered for the page, so a throw here would stop every later `initMcp` and write
      .catch((e) => report("apply tool config", e));
    return PgAssistant._toolConfigRead;
  }

  private static _layerToolConfig(config: ToolConfig) {
    PgAssistant._skillChoices = new Map(
      Array.from(config.skillChoices).concat(
        Array.from(PgAssistant._skillChoices)
      )
    );
    PgAssistant._gatewayServersOff = new Set(
      Array.from(config.gatewayServersOff).concat(
        Array.from(PgAssistant._gatewayServersOff)
      )
    );
    const edited = new Set(PgAssistant._localServers.map((s) => s.id));
    PgAssistant._replaceServers(() => {
      PgAssistant._localServers = config.servers
        .filter((s) => !edited.has(s.id))
        .concat(PgAssistant._localServers);
    });
    PgAssistant._missingCredentials = new Map(
      Array.from(config.missing).filter(([id]) => !edited.has(id))
    );
    PgAssistant._emit();
  }

  /**
   * Store the delta, after the read so an early edit cannot replace what is
   * stored with itself alone, and on the write queue so writes keep their order.
   * An id is unknown only against the whole list of the account signed in now:
   * a signed-out list lacks `signedIn` sources, and a failed one lacks them all.
   */
  private static _writeToolConfig() {
    PgAssistant._lastWrite = PgAssistant._afterWrites()
      .then(() => PgAssistant._readToolConfig())
      .then(() => {
        // Storage failed the read: what it holds may be fine, and this delta lacks it
        if (!PgAssistant._canWriteToolConfig) return;
        const account = PgSession.get()?.id;
        return writeToolConfig(
          encodeToolConfig({
            skillChoices: PgAssistant._skillChoices,
            skills: PgAssistant._skills,
            skillsListed: !!account && PgAssistant._skillsListedFor === account,
            gatewayServersOff: PgAssistant._gatewayServersOff,
            gatewayServerIds: PgAssistant._gatewayServers.map((s) => s.id),
            gatewayServersListed:
              !!account && PgAssistant._gatewayServersListedFor === account,
            servers: PgAssistant._localServers,
            missing: PgAssistant._missingCredentials,
          })
        );
      });
  }

  /** The mode narrowing the assistant to one surface, or null (`AssistantMode`) */
  static get mode(): AssistantMode | null {
    // eslint-disable-next-line unicorn/no-null -- tutorial flow v2 predates this rule; cleanup tracked from SF#94
    return PgAssistant._modes[PgAssistant._modes.length - 1] ?? null;
  }

  /**
   * Narrow the assistant while a surface is shown, as the tutorial feed does
   * (`tutorial-flow-v2` 3.6). The next turn reads it; a turn in flight keeps
   * the tools it started with.
   *
   * Modes stack: the latest set is the one in force. Clearing one, in any
   * order, leaves the latest of those still set in force, so a surface
   * unmounting never lifts another's narrowing.
   *
   * @returns clears this mode
   */
  static setMode(mode: AssistantMode): Disposable {
    PgAssistant._modes.push(mode);
    return {
      dispose: () => {
        const at = PgAssistant._modes.lastIndexOf(mode);
        if (at !== -1) PgAssistant._modes.splice(at, 1);
      },
    };
  }

  /**
   * Tools discovered from each server, by server id.
   *
   * Cached because discovery is a network round trip and `createTools()` is
   * synchronous — a server missing from here contributes no tools this turn
   * rather than blocking it.
   */
  static get mcpTools(): Readonly<Record<string, readonly McpTool[]>> {
    return PgAssistant._mcpTools;
  }

  /**
   * Discover one server's tools and cache them under its id.
   *
   * The result is dropped when the id now names another connection or is off,
   * so a discovery that outlived a takeover or an edit cannot restore the old tools.
   *
   * @throws what {@link listTools} throws
   */
  static async discoverToolsOf(server: McpServerEntry) {
    const tools = await listTools(server);
    const current = PgAssistant.enabledMcpServers.find(
      (s) => s.id === server.id
    );
    if (!current || !sameConnection(current, server)) {
      log.debug("Dropped tools discovered on a replaced MCP server", {
        context: { server: server.id },
      });
      return;
    }
    PgAssistant._mcpTools = { ...PgAssistant._mcpTools, [server.id]: tools };
    PgAssistant._emit();
  }

  /**
   * Discover tools for every enabled server.
   *
   * Called when the panel mounts, not only from the Sources tab: `createTools`
   * reads this cache, so a model connected before discovery ran would simply
   * not be offered any MCP tool — with nothing on screen to explain why.
   *
   * Failures are left out rather than raised: a server being unreachable is a
   * fact about that server, and the console is where it gets explained.
   *
   * @param force re-read servers already cached, for when the config changed
   */
  static async discoverMcpTools(force = false) {
    const servers = PgAssistant.enabledMcpServers.filter(
      (server) => force || !PgAssistant._mcpTools[server.id]
    );

    await Promise.all(
      servers.map(async (server) => {
        try {
          await PgAssistant.discoverToolsOf(server);
        } catch (err) {
          log.warn(`MCP server ${server.id}: tool discovery failed`, {
            context: { error: err },
          });
        }
      })
    );
  }

  static setStatus(status: AssistantStatus) {
    PgAssistant._status = status;
    PgAssistant._emit();
  }

  /**
   * Register the turn in flight, so that closing the open thread cuts it off.
   *
   * The panel owns the turn, but the thread can close under it from outside
   * (`closeThread`: a workspace switch, sign-out, a thread the server
   * deleted). Left running, a turn would keep calling the backend, and its
   * tool rows, notices and errors would land in whichever thread opened next
   * -- under sign-out, the previous user's turn in the next account's
   * conversation.
   *
   * @param controller aborts the turn's request; the store aborts it when the
   * thread closes, or on `stopTurn`
   */
  static beginTurn(controller: AbortController) {
    PgAssistant._turn = { controller, cut: false, replies: [] };
  }

  /**
   * Unregister the turn.
   *
   * Settles the replies the turn opened: `streaming` is dropped from each,
   * so only one a reload or a closed tab left behind reads as cut off. When
   * the turn was cut, its last reply with text is marked `cut-off` instead:
   * a switch of backend (`connect`) cuts the turn and keeps the thread, and
   * that partial reply would otherwise read as finished, with nothing to try
   * again. The replies before it finished before a tool step, and one with
   * no text shows nothing to mark, as in `useTurn`'s own `markCutOff`.
   *
   * @param controller the one passed to `beginTurn`
   * @returns `true` when the turn ran to its end uncut; `false` when a closed
   * thread, `stopTurn` or a switch of backend cut it off, or `controller` is not the turn
   * registered. On `false` the caller must not push the thread open now as
   * this turn's result: it holds nothing of the turn.
   */
  static endTurn(controller: AbortController) {
    const turn = PgAssistant._turn;
    if (turn?.controller !== controller) return false;
    if (turn.overdue) clearTimeout(turn.overdue);
    PgAssistant._turn = null;
    // Not written here: the caller sets the status next, which writes it
    const streaming = turn.replies
      .map((id) => PgAssistant._items.find((i) => i.id === id))
      .filter(
        (i): i is Extract<ChatItem, { kind: "assistant" }> =>
          i?.kind === "assistant" && i.state === "streaming"
      );
    const cutOff = turn.cut
      ? streaming.filter((i) => i.text).at(-1)
      : undefined;
    for (const item of streaming) {
      if (item === cutOff) item.state = "cut-off";
      else delete item.state;
      stamp(item);
    }
    return !turn.cut;
  }

  /**
   * Whether a turn is in flight, including one cut off and still unwinding.
   *
   * The panel reads this, not its own state, to decide whether it may start
   * another: leaving a thread resets `status` to idle, and a remounted panel
   * has lost its controller, while the cut turn can still write. A new turn
   * begun over it would replace `_turn` and let those writes through.
   */
  static get turnRunning() {
    return PgAssistant._turn !== null;
  }

  /**
   * Cut off the turn in flight whether or not a thread is open.
   *
   * For sign-out: the panel works with no thread open, and `closeThread` then
   * has nothing to close, so a turn running there would carry on for the next
   * account. Opening a thread does not cut a turn: that thread adopts what
   * the turn has written and what it writes next.
   */
  static stopTurn() {
    PgAssistant._cutTurn();
    // Not persisted: with a thread open the caller is leaving it, and with
    // none open there is nowhere to write
    PgAssistant._emitOnly();
  }

  /**
   * Stop the turn writing to the panel: abort its request and refuse the
   * items it would add (`_dropsCut`) until it ends.
   *
   * Aborting stops the request, but a provider unwinds on its own schedule: a
   * tool already running reports, and the stream's last chunk may already be
   * read. Writes into items the turn made before the cut miss because the
   * caller replaces `_items` (`closeThread`) or drops them (`clear`). No new
   * turn can overlap: the panel starts none while `turnRunning`.
   */
  private static _cutTurn() {
    const turn = PgAssistant._turn;
    if (!turn || turn.cut) return;
    turn.cut = true;
    turn.controller.abort();
    // Denied here as well as by `closeThread`, which returns early with no
    // thread open: an approval the cut turn waits on holds the turn open
    PgAssistant._denyPending();
    // The panel refuses new turns until this one ends, so one whose provider
    // ignores the abort (a hung tool, a fetch without the signal) is a bug
    // the team has to hear of
    turn.overdue = setTimeout(() => {
      log.error(new Error("a cut turn has not ended"), {
        report: true,
        context: { afterMs: CUT_TURN_OVERDUE_MS },
      });
    }, CUT_TURN_OVERDUE_MS);
  }

  /**
   * Whether a write now comes from a cut turn, and is to be dropped. Logged,
   * since anything else that writes while the turn unwinds is dropped too.
   */
  private static _dropsCut(kind: ChatItem["kind"], text: string) {
    if (!PgAssistant._turn?.cut) return false;
    log.debug(`dropped a ${kind} written while a cut turn unwinds`, {
      context: { text },
    });
    return true;
  }

  /**
   * Bumped whenever what is rendered is dropped while the same thread (or
   * none) stays open, so a provider seeded from it starts afresh: `threadId`
   * alone does not change then.
   */
  static get conversation() {
    return PgAssistant._conversation;
  }

  static addUserMessage(text: string) {
    PgAssistant._items.push({
      kind: "user",
      id: makeId(),
      createdAt: created(),
      text,
    });
    PgAssistant._emit();
  }

  /**
   * Ask the panel to send a prompt on the user's behalf - e.g. "Fix with
   * assistant" on a build error card.
   *
   * The panel itself owns the actual send (its provider lives in a ref
   * inside `useTurn`), so this only notifies; it does not append a message
   * itself.
   *
   * Observers subscribe too and never send: `Flow` reopens the panel when it
   * is collapsed, `Assistant` switches to the chat tab. `useTurn` is the only
   * subscriber that can act on a request, so with none registered the request
   * is buffered in `_pendingPrompt` until one mounts a moment later and claims
   * it -- which is exactly the collapsed-panel case.
   *
   * @param text the prompt to send
   * @param opts `send: false` leaves it in the composer for the user to edit,
   * which is what a prompt they did not type themselves wants
   */
  static requestPrompt(text: string, opts?: { send?: boolean }) {
    const request = { text, send: opts?.send !== false };
    PgAssistant._pendingPrompt = PgAssistant._promptSenders.size
      ? null
      : request;
    for (const cb of PgAssistant._promptListeners) cb(request);
  }

  /**
   * @param cb runs whenever `requestPrompt` is called. Not called on
   * subscribe with anything new - this is an event, not state, same as
   * `onDidChange` - except a prompt left buffered by `requestPrompt` (see
   * above), which only a `sends` subscriber claims, since an observer cannot
   * act on it.
   * @param opts `sends: true` marks the subscriber that can actually run a
   * prompt, and so the one whose absence makes a request worth buffering
   * @returns a disposable to clear the event
   */
  static onDidRequestPrompt(
    cb: (request: PromptRequest) => void,
    opts?: { sends?: boolean }
  ): Disposable {
    PgAssistant._promptListeners.add(cb);
    if (opts?.sends) PgAssistant._promptSenders.add(cb);

    if (opts?.sends && PgAssistant._pendingPrompt !== null) {
      const pending = PgAssistant._pendingPrompt;
      PgAssistant._pendingPrompt = null;
      cb(pending);
    }

    return {
      dispose: () => {
        PgAssistant._promptListeners.delete(cb);
        PgAssistant._promptSenders.delete(cb);
      },
    };
  }

  /** Start an assistant message and return its id so text can stream into it */
  static startAssistantMessage() {
    const id = makeId();
    // An id all the same: the provider streams into it, and finds nothing
    if (PgAssistant._dropsCut("assistant", "")) return id;
    // Stamped here because this is the only moment the panel knows what is
    // answering. A thread records the backend it was created with; a reply
    // records the one that wrote it, and the two differ as soon as the user
    // switches backends. Spread rather than assigned, so a reply written with
    // nothing connected has no `origin` key at all rather than an empty one.
    const origin = paramsOf(PgAssistant._connection);
    // Marked while a turn writes it, so a copy stored mid-reply says so after
    // a reload (`isCutOff`)
    const turn = PgAssistant._turn;
    turn?.replies.push(id);
    PgAssistant._items.push({
      kind: "assistant",
      id,
      createdAt: created(),
      text: "",
      ...(origin ? { origin } : {}),
      ...(turn ? { state: "streaming" as const } : {}),
    });
    PgAssistant._emit();
    return id;
  }

  static appendToAssistantMessage(id: string, delta: string) {
    const item = PgAssistant._items.find((i) => i.id === id);
    if (item?.kind === "assistant") {
      item.text += delta;
      stamp(item);
      PgAssistant._emit();
    }
  }

  /**
   * The running turn's reply that was streaming when it failed: its latest,
   * still the thread's last item, and with text. `null` otherwise -- a turn
   * that failed in a tool step, after a finished reply, cut nothing off.
   */
  static turnReplyWithText() {
    const id = PgAssistant._turn?.replies.at(-1);
    const last = PgAssistant._items[PgAssistant._items.length - 1];
    if (!id || last?.id !== id || last.kind !== "assistant" || !last.text) {
      return undefined;
    }
    return id;
  }

  /** Record that a reply was cut off mid-stream; it keeps its text */
  static markCutOff(id: string) {
    const item = PgAssistant._items.find((i) => i.id === id);
    if (item?.kind !== "assistant") return;
    item.state = "cut-off";
    stamp(item);
    PgAssistant._emit();
  }

  /**
   * Whether a reply was cut off: marked so when its request failed or a
   * switch of backend cut its turn (`endTurn`), or still
   * marked streaming while no turn in this tab writes it, which is what a
   * reload or a closed tab mid-reply leaves stored.
   *
   * Read, never written back: another device that pulls a reply mid-stream
   * holds the same mark until the finished copy folds in, and a notice
   * stored there would outlive it.
   */
  static isCutOff(item: ChatItem) {
    if (item.kind !== "assistant") return false;
    if (item.state === "cut-off") return true;
    if (
      item.state !== "streaming" ||
      PgAssistant._turn?.replies.includes(item.id)
    ) {
      return false;
    }
    // Another device may still be writing it: Try again would ask the same
    // question twice, on the user's key, so it waits for the reply to go quiet
    const received = PgAssistant._elsewhere.get(item.id);
    if (received === undefined) return true;
    return Date.now() - received >= STREAM_QUIET_MS;
  }

  static addToolCall(label: string) {
    if (PgAssistant._dropsCut("tool", label)) return;
    PgAssistant._items.push({
      kind: "tool",
      id: makeId(),
      createdAt: created(),
      label,
    });
    PgAssistant._emit();
  }

  /**
   * Store a tool call that finished (returned or threw), so a provider built
   * for this thread later replays it. Its label is the tool's name, so a tab
   * still on the code before this record draws it as one more plain marker.
   * A cut turn stores none, as it writes no marker (`_dropsCut`).
   *
   * Never throws: the tool has already run, and a record that cannot be
   * stored must not fail the turn that ran it. Such a call is reported and
   * left out of the replay.
   *
   * @param apiKey the key of the connection whose turn ran the tool, redacted
   */
  static addToolResultWith(apiKey: string | undefined) {
    return (result: ToolResultRecord) => {
      if (PgAssistant._dropsCut("tool", result.toolName)) return;
      let call: ToolCallRecord;
      try {
        call = toToolCallRecordWith(apiKey)(result);
      } catch (error) {
        log.error(error, {
          report: true,
          context: { what: "store a tool call", tool: result.toolName },
        });
        return;
      }
      PgAssistant._items.push({
        kind: "tool",
        id: makeId(),
        createdAt: created(),
        label: result.toolName,
        call,
      });
      PgAssistant._emit();
    };
  }

  /** `addToolResultWith` the key of the connection open now */
  static addToolResult(result: ToolResultRecord) {
    PgAssistant.addToolResultWith(PgAssistant._connection?.apiKey)(result);
  }

  static addNotice(text: string) {
    if (PgAssistant._dropsCut("notice", text)) return;
    PgAssistant._items.push({
      kind: "notice",
      id: makeId(),
      createdAt: created(),
      text,
    });
    PgAssistant._emit();
  }

  static addError(text: string) {
    PgAssistant.addErrorWith(undefined)(text);
  }

  /** `addError`, offering to reconnect to `recover` when there is one */
  static addErrorWith(recover: BackendParams | undefined) {
    return (text: string) => PgAssistant._addError(text, recover);
  }

  private static _addError(text: string, recover: BackendParams | undefined) {
    if (PgAssistant._dropsCut("error", text)) return;
    PgAssistant._items.push({
      kind: "error",
      id: makeId(),
      createdAt: created(),
      text: redactKey(text, PgAssistant._connection?.apiKey),
      // Spread, like `origin`: an error with nothing to recover has no key
      ...(recover ? { recover } : {}),
    });
    PgAssistant._emit();
  }

  /**
   * Ask the user to approve something.
   *
   * The promise settles when they click, which is what holds the agent loop
   * open — the tool's `run` does not return until then.
   *
   * The card's id comes back with the answer so the caller can record the
   * outcome on *this* card. Looking up "the latest card" afterwards found
   * whichever card was added last, and the Anthropic runner executes a
   * turn's tool calls concurrently: with two gated tools, both outcomes landed
   * on the second card and the first got none.
   *
   * A cut turn (`stopTurn`, or its thread closed) is refused without a card:
   * nobody is left to answer it, and the tool must not run.
   *
   * @param request what needs approving
   * @returns the card's id, and whether the user allowed it
   */
  static requestApproval(request: ApprovalRequest): Promise<ApprovalAnswer> {
    const id = makeId();
    if (PgAssistant._dropsCut("approval", request.type)) {
      return Promise.resolve({ id, allowed: false });
    }
    PgAssistant._items.push({
      kind: "approval",
      id,
      createdAt: created(),
      request,
      status: "pending",
    });
    PgAssistant._status = "awaiting";
    PgAssistant._emit();

    return new Promise((resolve) => {
      PgAssistant._pending.set(id, (allowed) => resolve({ id, allowed }));
    });
  }

  /** Resolve a pending approval */
  static resolveApproval(id: string, allowed: boolean) {
    const item = PgAssistant._items.find((i) => i.id === id);
    if (item?.kind !== "approval" || item.status !== "pending") return;

    item.status = allowed ? "allowed" : "denied";
    stamp(item);
    PgAssistant._status = "running";
    PgAssistant._emit();

    PgAssistant._pending.get(id)?.(allowed);
    PgAssistant._pending.delete(id);
  }

  /** Record what happened after an approved tool actually ran */
  static setApprovalOutcome(id: string, outcome: string) {
    const item = PgAssistant._items.find((i) => i.id === id);
    if (item?.kind === "approval") {
      item.outcome = outcome;
      stamp(item);
      PgAssistant._emit();
    }
  }

  /**
   * Record that an applied patch was taken back, with what the card says now.
   * Stamped, so the account keeps the newer copy.
   *
   * @returns `false` when the open thread no longer holds that applied card
   */
  static markUndone(id: string, outcome: string) {
    return PgAssistant._setUndo(id, { undo: "done", outcome });
  }

  /**
   * Record that an Undo did not finish, with what the card says now. Never
   * over a finished one.
   *
   * @returns `false` when the open thread no longer holds that applied card,
   * or its Undo already finished
   */
  static markUndoStranded(id: string, outcome: string) {
    return PgAssistant._setUndo(id, { undo: "stranded", outcome });
  }

  /** A stranded card whose patch is whole again: Undo is simply offered */
  static clearUndoStranded(id: string, outcome: string) {
    return PgAssistant._setUndo(id, { undo: undefined, outcome });
  }

  private static _setUndo(
    id: string,
    { undo, outcome }: { undo: UndoState | undefined; outcome: string }
  ) {
    const item = PgAssistant._items.find((i) => i.id === id);
    if (
      item?.kind !== "approval" ||
      item.status !== "allowed" ||
      item.request.type !== "patch" ||
      (item.undo === "done" && undo !== "done")
    ) {
      return false;
    }
    if (undo) item.undo = undo;
    else delete item.undo;
    item.outcome = outcome;
    stamp(item);
    PgAssistant._emit();
    return true;
  }

  /**
   * Record that an approved tool ran and did not do what the card proposed,
   * with the reason, so the card says so whether or not the model relays it.
   * Only an allowed card can fail: a declined one never ran.
   *
   * @returns `false` when the open thread no longer holds that allowed card
   */
  static setApprovalFailure(id: string, outcome: string) {
    const item = PgAssistant._items.find((i) => i.id === id);
    if (item?.kind !== "approval" || item.status !== "allowed") return false;
    item.status = "failed";
    item.outcome = outcome;
    stamp(item);
    PgAssistant._emit();
    return true;
  }

  /** Deny everything still waiting — used when a turn is abandoned */
  static cancelPending() {
    PgAssistant._denyPending();
    PgAssistant._emit();
  }

  /**
   * Deny what is waiting, without notifying or writing back.
   *
   * Leaving a thread has to resolve its blocked promises, but must not persist
   * on the way out: at that moment the items still belong to the thread being
   * left while the caller is already pointing elsewhere. The stored copy needs
   * no fixing either — the codec writes a pending approval as `unanswered`,
   * because nothing could ever resolve it after a reload.
   */
  private static _denyPending() {
    for (const [id, resolve] of PgAssistant._pending) {
      const item = PgAssistant._items.find((i) => i.id === id);
      // Stamped too: `cancelPending` persists this, and a stopped turn's card
      // reading as denied is a change the account should keep
      if (item?.kind === "approval") {
        item.status = "denied";
        stamp(item);
      }
      resolve(false);
    }
    PgAssistant._pending.clear();
    PgAssistant._status = "idle";
  }

  /**
   * Drop what is rendered, keeping the stored thread.
   *
   * Called by a disconnect and by sign-out, to drop what the panel holds with
   * no thread open, which the next account's thread would otherwise adopt;
   * `conversation` changes, so the provider forgets it too. Not the user
   * deleting anything, so it deliberately does not write back: `_emitOnly`
   * rather than `_emit` is what makes that true.
   */
  static clear() {
    PgAssistant._closes++;
    PgAssistant._conversation++;
    PgAssistant._forgetElsewhere();
    PgAssistant._denyPending();
    // Not while a read is out: what is rendered then is only what was typed
    // during it, written nowhere yet, and the read adopts it from this very
    // list -- a new one would leave it, and anything typed after, unkept
    if (PgAssistant._writes !== "reading") PgAssistant._items = [];
    PgAssistant._status = "idle";
    PgAssistant._replaced = false;
    PgAssistant._emitOnly();
  }

  /**
   * Whether the panel names a replacement: sync found the account had
   * deleted the conversation this device held for the open project, and
   * moved the panel to the account's (HOO-1921).
   *
   * Panel state, never a chat item: an item is written with the thread and
   * uploaded with it, and the account's conversation would then carry the
   * notice to the device that deleted it, where it is false. So it lives in
   * this tab's memory only, and a reload drops it. It goes on Dismiss, when
   * the panel leaves the conversation (`closeThread`) and on `clear`; a
   * reopen or a move to the account's thread id (`repointThread`) keeps it.
   */
  static get replaced() {
    return PgAssistant._replaced;
  }

  /** Name a replacement above the conversation; see `replaced` */
  static markReplaced() {
    if (PgAssistant._replaced) return;
    PgAssistant._replaced = true;
    PgAssistant._emitOnly();
  }

  /** The user dismissed the notice, or the conversation it named is gone */
  static dismissReplaced() {
    if (!PgAssistant._replaced) return;
    PgAssistant._replaced = false;
    PgAssistant._emitOnly();
  }

  /** Which thread is open, or `null` before one has been chosen */
  static get threadId() {
    return PgAssistant._threadId;
  }

  /**
   * Whether the open thread could not be read, so nothing typed into it is
   * saved. The panel shows `THREAD_NOT_SAVED` while it is.
   */
  static get unsaved() {
    return PgAssistant._writes === "unreadable";
  }

  /**
   * Close the open thread without touching what is stored.
   *
   * Called whenever the panel leaves a thread: a workspace switch, no
   * workspace to key a conversation on, sign-out, a thread the server
   * deleted. The panel still renders and still works with none open, it just
   * has nowhere to persist to, so it must not keep writing into whichever
   * thread happened to be open last.
   *
   * With a thread open, a turn still running is cut off (`_cutTurn`): its
   * request is aborted and what it adds is dropped until it ends. With none
   * open only the replacement notice goes (`replaced`) and the turn runs on;
   * sign-out cuts it with `stopTurn`.
   */
  static closeThread() {
    PgAssistant._closes++;
    // Nothing open is nothing to close, the notice aside. Clearing anyway would throw away
    // messages typed before the first thread finished resolving -- the ones
    // `loadThread` is about to adopt -- and the explorer announces a switch
    // late enough for that to be an ordinary sequence, not a rare one.
    if (PgAssistant._threadId === null) {
      // Still the notice: it is raised with no thread open, and the open
      // it was raised for may never come
      PgAssistant.dismissReplaced();
      return;
    }
    PgAssistant._forgetElsewhere();

    PgAssistant._cutTurn();
    PgAssistant._denyPending();
    PgAssistant._threadId = null;
    // A read still out for the closed thread is stale from here on, even if
    // the same thread opens again before it lands
    PgAssistant._loadSeq++;
    PgAssistant._writes = "open";
    PgAssistant._items = [];
    PgAssistant._status = "idle";
    PgAssistant._replaced = false;
    PgAssistant._emitOnly();
  }

  /**
   * Open a thread, replacing whatever is rendered.
   *
   * Called when the workspace changes, after `closeThread`. Anything still
   * awaiting approval is denied rather than carried across. A running turn is
   * not cut: a workspace switch has cut it in `closeThread` already, and a
   * turn started with no thread open carries on into the thread opened. Sync
   * moving the open workspace to another thread id uses `repointThread`
   * instead, which keeps memory while it reads.
   *
   * The id is claimed before the read so a second switch landing mid-read can
   * be detected and its result discarded — otherwise a slow read for project A
   * would repaint the panel after the user has already moved to B.
   *
   * A call for the thread that is already open does nothing -- but waits for
   * that thread's read when it is still out. Returning at once let a caller
   * act on the empty list standing in for it: `foldIn` merged the server's
   * copy into that list, and the read then landing appended the stored
   * thread to it as though every item had arrived mid-read, so each synced
   * message appeared twice.
   *
   * @param threadId the thread to open
   * @param force re-read even if this thread is already open, for when sync
   * has just rewritten it underneath
   */
  static async loadThread(threadId: string, force = false) {
    if (!force && PgAssistant._threadId === threadId) {
      await PgAssistant._settled(threadId);
      return;
    }

    const loading = { threadId, done: PgAssistant._load(threadId) };
    PgAssistant._loading = loading;
    try {
      await loading.done;
    } finally {
      if (PgAssistant._loading === loading) PgAssistant._loading = null;
    }
  }

  /**
   * Move the open thread to another id, keeping the conversation in memory.
   *
   * For sync adopting the account's thread for the open workspace
   * (`openThread`): the same conversation under the id the account knows,
   * possibly mid-turn. `loadThread` replaced memory with an empty list while
   * it read the new id, so chunks streamed meanwhile found no message to
   * append to and the saved reply had a hole; it also denied the approval the
   * turn waited on. Here what is rendered stays in memory, `to`'s stored copy
   * is merged into it as `foldIn` merges the server's, and the turn, the
   * status and pending approvals carry on untouched.
   *
   * `from`'s file is removed once its queued writes land. `adoptAccountThread`
   * has already merged it into `to` and removed it, but a write the turn
   * queued before the move would bring it back as a thread no workspace
   * points at.
   *
   * @param from the thread open now
   * @param to the thread the workspace points at instead
   * @returns whether `from` was open and the panel is now on `to`
   */
  static async repointThread(from: string, to: string) {
    await PgAssistant._settled(from);
    if (PgAssistant._threadId !== from) return false;

    PgAssistant._threadId = to;
    const seq = ++PgAssistant._loadSeq;
    // Closed to writes until `to` is read: memory lacks what `to` holds, and
    // a write now would replace it
    PgAssistant._writes = "reading";
    // Registered as `to`'s read, so a `foldIn` or `loadThread` of `to` waits
    // for the merge instead of landing in the middle of it
    const loading = { threadId: to, done: PgAssistant._repoint(from, to, seq) };
    PgAssistant._loading = loading;
    try {
      return await loading.done;
    } finally {
      if (PgAssistant._loading === loading) PgAssistant._loading = null;
    }
  }

  private static async _repoint(from: string, to: string, seq: number) {
    // Captured for an overtaken move: the close or load overtaking it
    // replaces `_items`, and what was typed in the meantime is `to`'s
    const live = PgAssistant._items;

    await PgAssistant._afterThreadWrites(to);
    const stored = await PgChatStorage.read(to);
    if (PgAssistant._loadSeq !== seq) {
      PgAssistant._keepOvertaken(to, live);
      return false;
    }

    // As in `_load`: an unreadable `to` is shown from memory but not written
    // over, and `from` is kept, since it may hold what `to` cannot give back
    PgAssistant._writes = stored === null ? "unreadable" : "open";
    PgAssistant._items = capThread(
      to,
      mergeThreads(stored ?? [], live),
      Math.max(MAX_MESSAGES_PER_THREAD, live.length)
    );
    PgAssistant._emit();
    if (stored !== null) PgAssistant._dropMoved(from, to);
    return true;
  }

  /**
   * Remove `from` once `to`, as stored, holds every item of it at least as
   * new.
   *
   * Checked against storage rather than trusting the write queued for `to`:
   * `PgChatStorage.write` reports a failure and returns, and `from` may then
   * hold the only stored copy of what the turn wrote last.
   */
  private static _dropMoved(from: string, to: string) {
    PgAssistant._enqueue(from, async () => {
      const [left, moved] = await Promise.all([
        PgChatStorage.read(from),
        PgChatStorage.read(to),
      ]);
      if (left === null || moved === null) return;

      if (!holdsNewer(left, moved)) {
        await PgChatStorage.remove(from);
        return;
      }
      // `report` appends "failed" to this
      report(`move ${from} to ${to}: ${from} kept, as ${to} lacks it`, null);
    });
  }

  /** Once `threadId`'s read has landed, if one is in flight */
  private static async _settled(threadId: string) {
    const loading = PgAssistant._loading;
    if (loading?.threadId === threadId) await loading.done;
  }

  private static async _load(threadId: string) {
    // Messages sitting in a panel with no thread open belong to nothing yet:
    // the thread that opens adopts them, rather than what the user typed
    // vanishing because a read was still in flight. On a switch there *is* a
    // previous thread and its messages stay with it, which is why this is
    // conditional -- see `effects/chat-thread`, which closes the old thread
    // before resolving the new one so the gap has no owner.
    const orphans = PgAssistant._threadId === null ? PgAssistant._items : [];

    PgAssistant._denyPending();
    PgAssistant._threadId = threadId;
    const seq = ++PgAssistant._loadSeq;
    // Kept by reference: messages sent during the read are pushed onto it,
    // and it is what holds them if the read is overtaken before it lands
    const gap: ChatItem[] = [];
    PgAssistant._items = gap;
    PgAssistant._status = "idle";
    // Closed to writes until the read lands. `_items` is a stand-in for the
    // thread until then, and any `_emit` in the gap -- MCP discovery on a
    // reload, say -- would write it over the stored thread, behind a read
    // that still returns the old content: memory right, storage `[]`.
    // Messages sent meanwhile are adopted when the read lands, and written
    // unless it failed.
    PgAssistant._writes = "reading";
    PgAssistant._emitOnly();

    // After this thread's queued writes, such as what `_keepOvertaken` kept
    // for it: a read issued first would come back without them, and the next
    // write from memory would replace the file that had them. Only this
    // thread's, so another thread's write that is slow, or never settles,
    // does not hold a load with nothing of its own queued behind it
    await PgAssistant._afterThreadWrites(threadId);
    const items = await PgChatStorage.read(threadId);
    // By load, not by thread id: A -> B -> A faster than a read leaves the
    // same id open, and the first read passing for the current one dropped
    // what was typed in its gap and handed the second read its whole thread
    // to adopt, so every item showed twice
    if (PgAssistant._loadSeq !== seq) {
      PgAssistant._keepOvertaken(threadId, [...orphans, ...gap]);
      return;
    }

    // A thread that could not be read renders as empty -- there is nothing
    // else the panel can show -- but it must not be *persisted* as empty. The
    // next `_persist()` would write this back over a file that may still be
    // recoverable, so the thread stays closed to writes until it reads
    // cleanly, and the panel says so (`unsaved`).
    // `__pgChatStorage.lastFailure` says why. A clean read is also what opens
    // the thread to writes again, closed since the read began. Set before the
    // emit below, which is where `_persist` reads it.
    PgAssistant._writes = items === null ? "unreadable" : "open";

    // Whatever is in `_items` now arrived during the read, for this thread
    const adopted = [...orphans, ...PgAssistant._items];
    PgAssistant._items = [...(items ?? []), ...adopted];
    // `_emit` rather than `_emitOnly` when something was adopted: those
    // messages have never been written down under this thread. On an
    // unreadable thread `_persist` declines regardless, so they stay on
    // screen without overwriting a file that may still be recoverable.
    if (adopted.length) PgAssistant._emit();
    else PgAssistant._emitOnly();
  }

  /**
   * Keep what was typed during a read that was overtaken before it landed,
   * or what an overtaken `repointThread` held.
   *
   * With writes closed it was never written, and the close or the next load
   * took it off screen: it belongs to `threadId`, so it is not dropped. An
   * item already stored is written again when this copy is newer.
   *
   * - The same thread is open again: it goes onto what is rendered, where
   *   that load adopts it, or writes it now if its read has landed.
   * - Another thread, or none, is open: it is written after what is stored
   *   by then, on the write queue.
   * - The thread could not be read: nothing is written over it, and the loss
   *   is reported, since nothing else would say so.
   */
  private static _keepOvertaken(threadId: string, unwritten: ChatItem[]) {
    if (!unwritten.length) return;

    if (PgAssistant._threadId === threadId) {
      // In place, in the order they were typed: a newer load of this thread
      // may still hold this list, and what was typed during it is newer
      const all = mergeThreads(PgAssistant._items, unwritten);
      PgAssistant._items.splice(0, PgAssistant._items.length, ...all);
      PgAssistant._emit();
      return;
    }

    // Merged into the thread as it is when the write's turn comes, not into
    // the copy this read saw: two overtaken reads of one thread saw the same
    // copy, and writing each one's own let the second replace the first
    PgAssistant._enqueue(threadId, async () => {
      const stored = await PgChatStorage.read(threadId);
      if (stored === null) {
        // `report` appends "failed" to this
        report(
          `keep ${unwritten.length} message(s) typed while ${threadId} was unreadable`,
          null
        );
        return;
      }
      // A newer copy of a stored item is owed as much as a new one: an
      // overtaken `repointThread` hands over a reply that streamed on, or an
      // approval answered, under an id the thread already has
      if (holdsNewer(unwritten, stored)) {
        await PgChatStorage.write(threadId, mergeThreads(stored, unwritten));
      }
    });
  }

  /**
   * Merge the server's copy of the open thread into what is rendered.
   *
   * Instead of re-reading the thread from storage, which `loadThread(id,
   * true)` does and which is wrong for a thread that is already open: it
   * denies the card the user has not answered, drops the status to idle in
   * the middle of a turn, and replaces memory with a copy on disk that can lag
   * it -- the store's writes are queued, and a pull's storage write was not
   * on that queue, so a message sent during the request could vanish.
   *
   * Here the merge is newest-wins by version with ties to this tab, like the
   * pull's. Status and pending approvals are left exactly as they are, and an
   * item this tab holds keeps its object, so a reply still streaming into it
   * carries on. The result persists through `_emit`, on the same chain as
   * every other write, which is what makes memory the source of truth.
   *
   * Capped like storage: the server keeps every message, and without the cap
   * a long thread rendered all of them under a notice saying the earlier ones
   * are not on this device, and replayed them all to the provider. The cap
   * never trims below what is already in memory, so a session that has grown
   * past it keeps showing what it showed.
   *
   * Waits for the thread's read when one is still out, for the same reason
   * as `loadThread`: merged into the empty list standing in for it, the read
   * landing afterwards would duplicate every item.
   *
   * @param threadId the thread the server's copy belongs to
   * @param fromServer the server's items for it
   * @returns whether that thread was open, so the copy is now in memory
   */
  static async foldIn(threadId: string, fromServer: readonly ChatItem[]) {
    await PgAssistant._settled(threadId);
    if (PgAssistant._threadId !== threadId) return false;

    const items = PgAssistant._items;
    const merged = capThread(
      threadId,
      mergeThreads(fromServer, items),
      Math.max(MAX_MESSAGES_PER_THREAD, items.length)
    );
    // Every ordinary reopen lands here with nothing new, and a write per
    // reopen is a write for nothing
    const unchanged =
      merged.length === items.length &&
      merged.every((item, i) => item === items[i]);
    if (unchanged) {
      PgAssistant._watchReopened(fromServer);
      return true;
    }

    PgAssistant._items = merged;
    PgAssistant._watchElsewhere(fromServer);
    PgAssistant._emit();
    return true;
  }

  /**
   * Notes the replies the server's copy brought in still streaming, which
   * another device is writing, and redraws once each has been quiet for
   * `STREAM_QUIET_MS`, when `isCutOff` starts reading it as cut off
   */
  private static _watchElsewhere(fromServer: readonly ChatItem[]) {
    for (const item of fromServer) {
      if (
        item.kind !== "assistant" ||
        item.state !== "streaming" ||
        PgAssistant._turn?.replies.includes(item.id) ||
        !PgAssistant._items.includes(item)
      ) {
        continue;
      }
      PgAssistant._watch(item.id);
    }
  }

  /**
   * Starts the wait again for a reply still streaming that the server's copy
   * confirms unchanged, once per open of the thread. `closeThread` forgot the
   * wait and `loadThread` restored the reply from storage, so without this a
   * project switch and back showed a reply another device is still writing as
   * cut off, and Try again asked the same question twice on the user's key.
   * A reply already watched keeps its clock, so one that went quiet still
   * reads as cut off however often the same copy folds in.
   */
  private static _watchReopened(fromServer: readonly ChatItem[]) {
    for (const item of fromServer) {
      if (
        item.kind !== "assistant" ||
        item.state !== "streaming" ||
        PgAssistant._elsewhere.has(item.id) ||
        PgAssistant._turn?.replies.includes(item.id)
      ) {
        continue;
      }
      const shown = PgAssistant._items.find((i) => i.id === item.id);
      if (shown?.kind === "assistant" && shown.state === "streaming") {
        PgAssistant._watch(item.id);
      }
    }
  }

  /** Notes a reply as written elsewhere now, and redraws once it goes quiet */
  private static _watch(id: string) {
    // By this device's clock: the two devices' clocks need not agree
    PgAssistant._elsewhere.set(id, Date.now());
    const previous = PgAssistant._quietTimers.get(id);
    if (previous) clearTimeout(previous);
    PgAssistant._quietTimers.set(
      id,
      setTimeout(() => {
        PgAssistant._quietTimers.delete(id);
        PgAssistant._emitOnly();
        // A margin: a timer can fire a little before `Date.now()` agrees
      }, STREAM_QUIET_MS + 50)
    );
  }

  /** Forgets the replies `_watchElsewhere` watched, with their timers */
  private static _forgetElsewhere() {
    for (const timer of PgAssistant._quietTimers.values()) clearTimeout(timer);
    PgAssistant._quietTimers.clear();
    PgAssistant._elsewhere.clear();
  }

  /**
   * @param cb runs whenever anything changes. Deliberately not called on
   * subscribe: consumers read the getters directly while rendering, and firing
   * synchronously here caused React state updates during mount/unmount.
   * @returns a disposable to clear the event
   */
  static onDidChange(cb: () => void): Disposable {
    PgAssistant._listeners.add(cb);
    return { dispose: () => PgAssistant._listeners.delete(cb) };
  }

  private static _items: ChatItem[] = [];
  private static _status: AssistantStatus = "idle";
  private static _connection: Connection | null = null;
  private static _pickingBackend = false;
  private static _skills: readonly SkillEntry[] = [];
  private static _skillsUnavailable = false;
  // A session change reloads the list, and the older session's answer must not land over it
  private static _skillsSeq = 0;
  private static _gatewayServersSeq = 0;
  // Kept apart from the listed skills, which `loadSkills` replaces whole
  private static _skillChoices: ReadonlyMap<string, boolean> = new Map();
  // The account `_skills` is the whole list of; undefined while signed out or after a failure
  private static _skillsListedFor: string | undefined;
  private static _gatewayServersListedFor: string | undefined;
  private static _toolConfigRead: Promise<void> | undefined;
  private static _canWriteToolConfig = true;
  private static _missingCredentials: ReadonlyMap<
    string,
    readonly CredentialField[]
  > = new Map();
  private static _turnBusy = false;
  private static _limitReached:
    | {
        reached: LimitReached;
        userId: string | undefined;
      }
    | undefined;
  private static _limitTimer: ReturnType<typeof setTimeout> | undefined;
  private static _defaultProbe: DefaultProbe = "unasked";
  private static _hostedModel: string | undefined;
  private static _gatewayServers: readonly McpServerEntry[] = [];
  // Kept apart from the gateway's list, which `loadMcpServers` replaces whole
  private static _gatewayServersOff: ReadonlySet<string> = new Set();
  // Copied, so editing a server in the UI never mutates the registry default
  private static _localServers: readonly McpServerEntry[] =
    LOCAL_MCP_SERVERS.map((server) => ({ ...server }));
  private static _mcpTools: Readonly<Record<string, readonly McpTool[]>> = {};
  /** Every mode a surface has set and not cleared, the one in force last */
  private static _modes: AssistantMode[] = [];
  /**
   * The turn in flight, if `beginTurn` registered one. `cut` once its thread
   * has closed, until the turn ends.
   */
  private static _turn: {
    controller: AbortController;
    cut: boolean;
    /** The replies it opened, oldest first: what `endTurn` settles */
    replies: string[];
    /** Reports a cut turn that has not ended in `CUT_TURN_OVERDUE_MS` */
    overdue?: ReturnType<typeof setTimeout>;
  } | null = null;
  /**
   * Replies another device was still writing when its copy folded in
   * (`foldIn`), each with when the latest copy arrived here. In memory: a copy
   * this device stored and reloaded mid-reply reads as cut off at once.
   */
  private static readonly _elsewhere = new Map<string, number>();
  /** The redraw each of `_elsewhere` gets once it has gone quiet */
  private static readonly _quietTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private static _conversation = 0;
  private static readonly _pending = new Map<
    string,
    (allowed: boolean) => void
  >();
  private static readonly _listeners = new Set<() => void>();
  private static readonly _promptListeners = new Set<
    (request: PromptRequest) => void
  >();
  /** The subset of `_promptListeners` that can actually run a prompt */
  private static readonly _promptSenders = new Set<
    (request: PromptRequest) => void
  >();
  // Set by `requestPrompt` when `useTurn` is not around to receive it live;
  // claimed and cleared by the next `onDidRequestPrompt` subscriber.
  private static _pendingPrompt: PromptRequest | null = null;

  /** See `replaced` */
  private static _replaced = false;

  /** Bumped by every `closeThread` and `clear`, see `closes` */
  private static _closes = 0;

  /**
   * How many times the panel has left a conversation (`closeThread`,
   * `clear`). Compared across a wait, it tells whether the panel left the
   * thread meanwhile, whatever thread it is on now: an adoption repoints the
   * open thread to another id without leaving it (HOO-1921).
   */
  static get closes() {
    return PgAssistant._closes;
  }

  private static _threadId: string | null = null;
  /**
   * Whether the open thread may be written: not while its read is out, nor
   * after that read failed, since in both cases `_items` is not the thread
   */
  private static _writes: ThreadWrites = "open";
  /** Bumped by every load and close, so a read can tell it was overtaken */
  private static _loadSeq = 0;
  private static _lastWrite: Promise<void> = Promise.resolve();
  /** Each thread's latest step on the write queue, while it is out */
  private static readonly _threadWrites = new Map<string, Promise<void>>();
  /** The thread read `loadThread` or `repointThread` has out, if any */
  private static _loading: {
    threadId: string;
    done: Promise<unknown>;
  } | null = null;

  /**
   * Resolves once every pending write has landed.
   *
   * Persistence is deliberately fire-and-forget -- no mutator can usefully
   * wait on a disk write -- so this is how a caller that *does* care (a test,
   * or sync before sign-out) finds out.
   */
  static whenPersisted() {
    return PgAssistant._lastWrite;
  }

  /**
   * Mirror the open thread to storage.
   *
   * Fired and not awaited: every mutator calls `_emit` synchronously and none
   * can usefully wait on a disk write. Failures are swallowed inside
   * `PgChatStorage` — a lost write must not take the panel down.
   */
  private static _persist() {
    if (!PgAssistant._threadId) return;
    // The open thread is still being read, or could not be: either way what
    // is in memory is not the stored thread, and writing it back would
    // replace that thread, or a file that may still be recoverable by hand
    if (PgAssistant._writes !== "open") return;

    PgAssistant._queueWrite(PgAssistant._threadId, [...PgAssistant._items]);
  }

  /**
   * Chained rather than fired independently, so writes cannot land out of
   * order -- two quick messages must not race into the second overwriting
   * the first with a shorter list
   */
  private static _queueWrite(threadId: string, items: readonly ChatItem[]) {
    PgAssistant._enqueue(threadId, () => PgChatStorage.write(threadId, items));
  }

  /**
   * Put a step for `threadId` on the write queue, and remember it as that
   * thread's latest until it settles, for `_afterThreadWrites`
   */
  private static _enqueue(threadId: string, step: () => Promise<void>) {
    const done = PgAssistant._afterWrites().then(step);
    PgAssistant._lastWrite = done;
    PgAssistant._threadWrites.set(threadId, done);
    // Both ways rather than `finally`, whose own promise would reject
    // unhandled with `done`; a failure is `_settle`'s to report
    const forget = () => {
      if (PgAssistant._threadWrites.get(threadId) === done) {
        PgAssistant._threadWrites.delete(threadId);
      }
    };
    void done.then(forget, forget);
  }

  /** Once `threadId`'s queued writes have settled; at once if it has none */
  private static async _afterThreadWrites(threadId: string) {
    const pending = PgAssistant._threadWrites.get(threadId);
    if (pending) await PgAssistant._settle(pending);
  }

  /** Once every write queued so far has settled, however it went */
  private static _afterWrites() {
    return PgAssistant._settle(PgAssistant._lastWrite);
  }

  private static _settle(write: Promise<void>) {
    return write.catch((e) => {
      // Nothing on the queue rejects today: `PgChatStorage` catches and
      // reports its own failures. If something ever did, it is reported here
      // and the queue goes on, since one failed write must not stop the rest
      report("chat write queue", e);
    });
  }

  /** Notify and write back. Every mutator goes through here. */
  private static _emit() {
    PgAssistant._persist();
    PgAssistant._emitOnly();
  }

  /**
   * Nothing else renders the status when the limit comes back, in a tab left
   * open. A timer can fire before the wall clock reaches `until` (the clock
   * was set back, or a sleep skewed it), so it waits again rather than tell
   * the status about a limit that still holds.
   */
  private static _armLimitTimer(until: number) {
    PgAssistant._limitTimer = setTimeout(() => {
      if (Date.now() < until) PgAssistant._armLimitTimer(until);
      else PgAssistant._emitOnly();
    }, until - Date.now());
  }

  /**
   * A failed asking of the deployment is about the moment it happened; once
   * the user connects or forgets a backend, the AI reads Off until a send
   * asks again, rather than a red "Not responding" from before. Each caller
   * emits after its own change.
   */
  private static _forgetProbeFailure() {
    if (PgAssistant._defaultProbe === "unreachable") {
      PgAssistant._defaultProbe = "unasked";
    }
  }

  private static _clearLimit() {
    if (PgAssistant._limitTimer) clearTimeout(PgAssistant._limitTimer);
    PgAssistant._limitReached = undefined;
  }

  /** Notify without writing back — for changes that came *from* storage */
  private static _emitOnly() {
    for (const cb of PgAssistant._listeners) cb();
  }
}

// A handle on the panel's state for the browser console and the e2e tests,
// which drive the thread and the connection through it without a live model
// call.
//
// Development only: `craco build` sets NODE_ENV to production, so this is
// dropped from the shipped bundle rather than merely unused in it.
if (process.env.NODE_ENV !== "production") {
  (window as unknown as { __pgAssistant?: typeof PgAssistant }).__pgAssistant =
    PgAssistant;
}

if (import.meta.vitest) {
  const { describe, it, expect, vi, beforeAll, beforeEach, afterEach } =
    import.meta.vitest;
  describe("views/sidebar/assistant/store", () => {
    let MIN_REDACTED_KEY_LENGTH: typeof import("@/shared/lib/ai").MIN_REDACTED_KEY_LENGTH;
    let REDACTED_KEY: typeof import("@/shared/lib/ai").REDACTED_KEY;
    let isDefaultBackendRemembered: typeof import("./model/remembered-backend").isDefaultBackendRemembered;
    let rememberedChoice: typeof import("./model/remembered-backend").rememberedChoice;
    let truncationNoticeId: typeof import("../../../features/persistence/model/chat-storage").truncationNoticeId;
    let PgFs: typeof import("@/utils/explorer/fs").PgFs;
    let storedValues: typeof import("../../../test-utils/stored-values").storedValues;
    beforeAll(async () => {
      ({ MIN_REDACTED_KEY_LENGTH, REDACTED_KEY } = await import(
        "@/shared/lib/ai"
      ));
      ({ isDefaultBackendRemembered, rememberedChoice } = await import(
        "./model/remembered-backend"
      ));
      ({ truncationNoticeId } = await import(
        "../../../features/persistence/model/chat-storage"
      ));
      // Through `@/` on purpose: this dynamic import fails if vitest stops resolving `@/` through tsconfig `paths`
      ({ PgFs } = await import("@/utils/explorer/fs"));
      ({ storedValues } = await import("../../../test-utils/stored-values"));
    });

    /** Storage writes are fired and forgotten; this waits for them to land */
    const settled = () => PgAssistant.whenPersisted();

    /** The texts of a stored thread, in order */
    const storedTexts = (items: readonly ChatItem[] | null) =>
      (items ?? []).map((i) => (i as { text?: string }).text);

    /** The id of the approval card added most recently */
    const latestCard = () =>
      PgAssistant.items.filter((i) => i.kind === "approval").slice(-1)[0].id;

    const at = "2026-01-01T00:00:00.000Z";

    const user = (text: string): ChatItem => ({
      kind: "user",
      id: "u",
      createdAt: at,
      text,
    });
    const assistant = (text: string): ChatItem => ({
      kind: "assistant",
      id: "a",
      createdAt: at,
      text,
    });
    const approval: ChatItem = {
      kind: "approval",
      id: "p",
      createdAt: at,
      request: { type: "patch", path: "src/lib.rs", before: "a", after: "b" },
      status: "allowed",
    };

    describe("turnAppliedApproval", () => {
      const asked: ChatItem = {
        kind: "user",
        id: "u",
        createdAt: at,
        text: "go",
      };
      const failed: ChatItem = {
        kind: "approval",
        id: "f",
        createdAt: at,
        request: { type: "patch", path: "src/lib.rs", before: "a", after: "b" },
        status: "failed",
      };

      it("counts a card the user allowed", () => {
        expect(turnAppliedApproval([asked, approval, assistant("done")])).toBe(
          true
        );
      });

      it("does not count a card whose action failed", () => {
        expect(turnAppliedApproval([asked, failed, assistant("done")])).toBe(
          false
        );
      });

      it("stops at the turn's user message", () => {
        expect(turnAppliedApproval([approval, asked, assistant("done")])).toBe(
          false
        );
      });
    });

    describe("undoStrandedOutcome", () => {
      it("says which file, why, and whether it existed before", () => {
        expect(
          undoStrandedOutcome({
            path: "src/new.rs",
            why: "changed",
            created: true,
          })
        ).toBe(
          "Undo did not finish: src/new.rs changed. It did not exist before the patch."
        );
      });
    });

    describe("a patch card's undo state", () => {
      /** A patch card answered `allowed`, as the store holds it */
      const card = (allowed: boolean) => {
        void PgAssistant.requestApproval({
          type: "patch",
          path: "src/lib.rs",
          before: "old",
          after: "new",
        });
        const { id } = PgAssistant.items[PgAssistant.items.length - 1];
        PgAssistant.resolveApproval(id, allowed);
        return id;
      };
      const undoOf = (id: string) => {
        const item = PgAssistant.items.find((i) => i.id === id);
        return item?.kind === "approval" ? item.undo : "missing";
      };

      beforeEach(() => PgAssistant.clear());

      it("is set apart from the outcome's wording", () => {
        const id = card(true);

        expect(PgAssistant.markUndoStranded(id, "anything at all")).toBe(true);

        expect(undoOf(id)).toBe("stranded");
      });

      it("reads done once Undo finishes, stranded or not", () => {
        const id = card(true);
        PgAssistant.markUndoStranded(
          id,
          undoStrandedOutcome({ path: "a", why: "b", created: false })
        );

        PgAssistant.markUndone(id, "undone");

        expect(undoOf(id)).toBe("done");
      });

      it("never reads stranded after it finished", () => {
        const id = card(true);
        PgAssistant.markUndone(id, "undone");

        expect(PgAssistant.markUndoStranded(id, "late")).toBe(false);

        expect(undoOf(id)).toBe("done");
      });

      it("clears a stranded mark once the patch is whole again", () => {
        const id = card(true);
        PgAssistant.markUndoStranded(id, "stranded");

        PgAssistant.clearUndoStranded(id, wroteOutcome("src/lib.rs"));

        expect(undoOf(id)).toBeUndefined();
      });

      it("is never set on a card that was not allowed", () => {
        const id = card(false);

        expect(PgAssistant.markUndone(id, "undone")).toBe(false);
        expect(PgAssistant.markUndoStranded(id, "stranded")).toBe(false);

        expect(undoOf(id)).toBeUndefined();
      });
    });

    describe("PgAssistant defaultProbe", () => {
      afterEach(() => {
        PgAssistant.disconnect();
        PgAssistant.setDefaultProbe("unasked");
      });

      it("forgets a failed asking once a backend is connected or forgotten", () => {
        // The deployment did not answer, then the user brought a key and
        // forgot it: the old failure is no longer what the AI reads
        PgAssistant.setDefaultProbe("unreachable");
        PgAssistant.connect({ id: "openai", apiKey: "sk-test" });
        expect(PgAssistant.defaultProbe).toBe("unasked");
        PgAssistant.setDefaultProbe("unreachable");
        PgAssistant.disconnect();
        expect(PgAssistant.defaultProbe).toBe("unasked");
      });

      it("keeps an answer the deployment gave", () => {
        PgAssistant.setDefaultProbe("answered");
        PgAssistant.connect({ id: "openai", apiKey: "sk-test" });
        PgAssistant.disconnect();
        expect(PgAssistant.defaultProbe).toBe("answered");
      });
    });

    describe("PgAssistant limitReached", () => {
      // The limit is the hosted default's, so a refusal is only ever marked on it
      beforeEach(() => {
        PgAssistant.connect({ id: "default", apiKey: "" });
      });

      afterEach(() => {
        vi.useRealTimers();
        PgAssistant.disconnect();
      });

      it("holds until the next 00:00 UTC, then reads undefined", () => {
        vi.useFakeTimers();
        vi.setSystemTime(Date.UTC(2026, 10, 4, 22, 30));
        PgAssistant.markLimitReached("daily-cap");
        expect(PgAssistant.limitReached).toEqual({
          reason: "daily-cap",
          until: Date.UTC(2026, 10, 5),
        });
        vi.setSystemTime(Date.UTC(2026, 10, 5, 0, 0));
        expect(PgAssistant.limitReached).toBeUndefined();
      });

      it("tells the status when the limit comes back, in a tab left open", () => {
        vi.useFakeTimers();
        vi.setSystemTime(Date.UTC(2026, 10, 4, 23, 0));
        PgAssistant.markLimitReached("daily-cap");
        const listener = vi.fn();
        const sub = PgAssistant.onDidChange(listener);
        vi.advanceTimersByTime(60 * 60 * 1000);
        expect(listener).toHaveBeenCalledOnce();
        expect(PgAssistant.limitReached).toBeUndefined();
        sub.dispose();
      });

      it("holds a spent pool with no time until a turn goes through", () => {
        vi.useFakeTimers();
        vi.setSystemTime(Date.UTC(2026, 10, 4, 22, 30));
        PgAssistant.markLimitReached("pool-exhausted");
        expect(PgAssistant.limitReached).toEqual({ reason: "pool-exhausted" });
        // 00:00 UTC is the daily cap's reset, not the pool's
        vi.setSystemTime(Date.UTC(2026, 10, 5, 1, 0));
        expect(PgAssistant.limitReached).toEqual({ reason: "pool-exhausted" });
        PgAssistant.limitLifted();
        expect(PgAssistant.limitReached).toBeUndefined();
      });

      it("clears on connecting another backend, not on the same one", () => {
        PgAssistant.connect({ id: "default", apiKey: "" });
        PgAssistant.markLimitReached("daily-cap");
        PgAssistant.connect({ id: "default", apiKey: "" });
        expect(PgAssistant.limitReached).toBeDefined();
        PgAssistant.connect({ id: "openai", apiKey: "sk-test" });
        expect(PgAssistant.limitReached).toBeUndefined();
      });

      it("does not hold for someone else signing in", async () => {
        await PgSession.refreshWith({
          id: "u1",
          name: "One",
          image: undefined,
          login: undefined,
        });
        PgAssistant.markLimitReached("daily-cap");
        expect(PgAssistant.limitReached).toBeDefined();
        await PgSession.refreshWith({
          id: "u2",
          name: "Two",
          image: undefined,
          login: undefined,
        });
        expect(PgAssistant.limitReached).toBeUndefined();
        PgSession.reset();
      });

      it("clears on Forget key", () => {
        PgAssistant.markLimitReached("daily-cap");
        PgAssistant.disconnect();
        expect(PgAssistant.limitReached).toBeUndefined();
      });

      it("is not marked on a backend other than the hosted default", () => {
        // A default turn refused after the user had already switched to a key
        PgAssistant.connect({ id: "openai", apiKey: "sk-test" });
        PgAssistant.markLimitReached("daily-cap");
        expect(PgAssistant.limitReached).toBeUndefined();
      });

      it("lifts once a turn on the hosted default goes through", () => {
        PgAssistant.markLimitReached("daily-cap");
        const listener = vi.fn();
        const sub = PgAssistant.onDidChange(listener);
        PgAssistant.limitLifted();
        expect(PgAssistant.limitReached).toBeUndefined();
        expect(listener).toHaveBeenCalledOnce();
        PgAssistant.limitLifted();
        expect(listener).toHaveBeenCalledOnce();
        sub.dispose();
      });

      it("waits again when its timer fires before the clock reaches 00:00 UTC", () => {
        vi.useFakeTimers();
        vi.setSystemTime(Date.UTC(2026, 10, 4, 23, 0));
        PgAssistant.markLimitReached("daily-cap");
        const listener = vi.fn();
        const sub = PgAssistant.onDidChange(listener);
        // The wall clock is set back a minute while the timer runs
        vi.setSystemTime(Date.UTC(2026, 10, 4, 22, 59));
        vi.advanceTimersByTime(60 * 60 * 1000);
        expect(PgAssistant.limitReached).toBeDefined();
        expect(listener).not.toHaveBeenCalled();
        vi.advanceTimersByTime(60 * 1000);
        expect(PgAssistant.limitReached).toBeUndefined();
        expect(listener).toHaveBeenCalledOnce();
        sub.dispose();
      });
    });

    describe("turnProducedApproval", () => {
      it("is false for a turn that only replied", () => {
        expect(turnProducedApproval([user("hi"), assistant("hello")])).toBe(
          false
        );
      });

      it("is true when this turn wrote a patch before replying", () => {
        expect(
          turnProducedApproval([
            user("write it"),
            approval,
            assistant("I added the hello instruction."),
          ])
        ).toBe(true);
      });

      it("does not look past the start of the current turn", () => {
        expect(
          turnProducedApproval([
            user("write it"),
            approval,
            assistant("done"),
            user("what does it do?"),
            assistant("it logs a message"),
          ])
        ).toBe(false);
      });

      it("is false for an empty conversation", () => {
        expect(turnProducedApproval([])).toBe(false);
      });
    });

    const UUID_RE =
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

    describe("PgAssistant item identity", () => {
      beforeEach(() => PgAssistant.clear());

      it("gives every item a uuid, not a session counter", () => {
        PgAssistant.addUserMessage("hi");

        expect(PgAssistant.items[0].id).toMatch(UUID_RE);
      });

      it("stamps every item with a creation time", () => {
        PgAssistant.addUserMessage("hi");

        expect(Number.isNaN(Date.parse(PgAssistant.items[0].createdAt))).toBe(
          false
        );
      });

      it("does not reuse ids across a clear, unlike the old counter", () => {
        PgAssistant.addUserMessage("first");
        const first = PgAssistant.items[0].id;

        PgAssistant.clear();
        PgAssistant.addUserMessage("second");

        expect(PgAssistant.items[0].id).not.toBe(first);
      });

      it("gives items made in one millisecond increasing times", () => {
        // A tie in `createdAt` is ordered by id, which is random, so a merge put
        // a message and the reply started in the same millisecond either way
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
          vi.setSystemTime(new Date("2026-03-01T00:00:00.000Z"));
          PgAssistant.addUserMessage("asked");
          PgAssistant.startAssistantMessage();

          const [asked, reply] = PgAssistant.items;
          expect(Date.parse(reply.createdAt)).toBeGreaterThan(
            Date.parse(asked.createdAt)
          );
        } finally {
          vi.useRealTimers();
        }
      });

      it("stamps every kind of item, not just user messages", () => {
        PgAssistant.addUserMessage("hi");
        PgAssistant.startAssistantMessage();
        PgAssistant.addToolCall("read src/lib.rs");
        PgAssistant.addNotice("stopped");
        PgAssistant.addError("boom");

        expect(PgAssistant.items).toHaveLength(5);
        for (const item of PgAssistant.items) {
          expect(item.id).toMatch(UUID_RE);
          expect(Number.isNaN(Date.parse(item.createdAt))).toBe(false);
        }
      });

      it("keeps ids unique across many items", () => {
        for (let i = 0; i < 50; i++) PgAssistant.addUserMessage(`m${i}`);

        const ids = new Set(PgAssistant.items.map((i) => i.id));
        expect(ids.size).toBe(50);
      });
    });

    /**
     * Items change after they are created -- a reply streams in, an approval is
     * answered -- and the server keeps whichever copy of an id is newer. So every
     * change to an existing item has to say when it happened.
     */
    describe("PgAssistant item versions", () => {
      beforeEach(() => PgAssistant.clear());

      /** An item's version in milliseconds: when it last changed, or when it was made */
      const versionTimeOf = (item: ChatItem) =>
        Date.parse(item.updatedAt ?? item.createdAt);

      const find = (id: string) => PgAssistant.items.find((i) => i.id === id)!;

      it("leaves a new item unstamped, so its version is its creation", () => {
        PgAssistant.addUserMessage("hi");
        const id = PgAssistant.startAssistantMessage();

        expect(PgAssistant.items[0].updatedAt).toBeUndefined();
        expect(find(id).updatedAt).toBeUndefined();
      });

      it("stamps a reply each time text streams into it", () => {
        const id = PgAssistant.startAssistantMessage();
        const createdTime = versionTimeOf(find(id));

        PgAssistant.appendToAssistantMessage(id, "Hel");
        const first = versionTimeOf(find(id));
        PgAssistant.appendToAssistantMessage(id, "lo");
        const second = versionTimeOf(find(id));

        expect(first).toBeGreaterThan(createdTime);
        // Strictly, even when two deltas land in the same millisecond: a tie
        // would let the server keep the shorter copy
        expect(second).toBeGreaterThan(first);
      });

      it("stamps an approval when the user answers it", () => {
        void PgAssistant.requestApproval({
          type: "command",
          name: "build",
          effect: "builds",
        });
        const id = latestCard();
        const createdTime = versionTimeOf(find(id));

        PgAssistant.resolveApproval(id, true);

        expect(versionTimeOf(find(id))).toBeGreaterThan(createdTime);
      });

      it("stamps an approval when its outcome is recorded", () => {
        void PgAssistant.requestApproval({
          type: "command",
          name: "build",
          effect: "builds",
        });
        const id = latestCard();
        PgAssistant.resolveApproval(id, true);
        const answered = versionTimeOf(find(id));

        PgAssistant.setApprovalOutcome(id, "built");

        expect(versionTimeOf(find(id))).toBeGreaterThan(answered);
      });

      it("marks an approval failed with its reason, and stamps it", () => {
        void PgAssistant.requestApproval({
          type: "command",
          name: "deploy",
          effect: "deploys",
        });
        const id = latestCard();
        PgAssistant.resolveApproval(id, true);
        const answered = versionOf(find(id));

        PgAssistant.setApprovalFailure(id, "deploy failed: no wallet");

        expect(find(id)).toMatchObject({
          status: "failed",
          outcome: "deploy failed: no wallet",
        });
        expect(versionOf(find(id))).toBeGreaterThan(answered);
      });

      it("never marks a declined approval failed", () => {
        void PgAssistant.requestApproval({
          type: "command",
          name: "deploy",
          effect: "deploys",
        });
        const id = latestCard();
        PgAssistant.resolveApproval(id, false);

        expect(PgAssistant.setApprovalFailure(id, "deploy failed")).toBe(false);
        expect(find(id)).toMatchObject({ status: "denied" });
      });

      it("stamps an approval denied because the turn was stopped", () => {
        void PgAssistant.requestApproval({
          type: "command",
          name: "deploy",
          effect: "deploys",
        });
        const id = latestCard();
        const createdTime = versionTimeOf(find(id));

        PgAssistant.cancelPending();

        expect(versionTimeOf(find(id))).toBeGreaterThan(createdTime);
      });

      it("writes the stamp to storage with the item", async () => {
        PgAssistant.closeThread();
        (PgFs as unknown as { __files: Map<string, string> }).__files.clear();
        await PgAssistant.loadThread("versions");
        const id = PgAssistant.startAssistantMessage();
        PgAssistant.appendToAssistantMessage(id, "done");
        await settled();

        const [stored] = (await PgChatStorage.read("versions"))!;
        expect(stored.updatedAt).toEqual(expect.any(String));
        expect(stored.updatedAt).toBe(find(id).updatedAt);
        PgAssistant.closeThread();
      });
    });

    /**
     * The server's copy of the open thread, merged into memory rather than
     * reloaded from storage -- a reload denies pending approvals, resets the
     * status, and replaces memory with a copy on disk that can lag it.
     */
    describe("PgAssistant.foldIn", () => {
      const files = () =>
        (PgFs as unknown as { __files: Map<string, string> }).__files;

      beforeEach(async () => {
        files().clear();
        PgAssistant.closeThread();
        PgAssistant.clear();
        await PgAssistant.loadThread("fold");
      });

      afterEach(() => PgAssistant.closeThread());

      const reply = (text: string, updatedAt?: string): ChatItem => {
        const id = "66666666-6666-4666-8666-666666666666";
        if (!updatedAt) return { kind: "assistant", id, createdAt: at, text };
        return { kind: "assistant", id, createdAt: at, text, updatedAt };
      };

      const texts = () =>
        PgAssistant.items.map((i) => ("text" in i ? i.text : i.kind));

      it("adds the server's items and keeps the ones only this tab has", async () => {
        PgAssistant.addUserMessage("local only");

        await PgAssistant.foldIn("fold", [reply("from the server")]);

        expect(texts()).toEqual(["from the server", "local only"]);
        await settled();
        expect(await PgChatStorage.read("fold")).toHaveLength(2);
      });

      it("takes the server's copy of an item when it is newer", async () => {
        await PgAssistant.foldIn("fold", [
          reply("Do", "2026-01-01T00:00:01.000Z"),
        ]);

        await PgAssistant.foldIn("fold", [
          reply("Done.", "2026-01-01T00:00:05.000Z"),
        ]);

        expect(texts()).toEqual(["Done."]);
      });

      it("keeps this tab's copy when it is newer, or on a tie", async () => {
        await PgAssistant.foldIn("fold", [
          reply("Done.", "2026-01-01T00:00:05.000Z"),
        ]);

        await PgAssistant.foldIn("fold", [
          reply("Do", "2026-01-01T00:00:01.000Z"),
        ]);
        await PgAssistant.foldIn("fold", [
          reply("other", "2026-01-01T00:00:05.000Z"),
        ]);

        expect(texts()).toEqual(["Done."]);
      });

      it("leaves a running turn running, and its approval waiting", async () => {
        PgAssistant.setStatus("running");
        const id = PgAssistant.startAssistantMessage();
        const decision = PgAssistant.requestApproval({
          type: "command",
          name: "build",
          effect: "builds",
        });
        const card = latestCard();

        // The server's copy of the card reads as unanswered: the codec stores a
        // pending one that way. Same version, so this tab's copy stands.
        const asked = PgAssistant.items.find((i) => i.id === card)!;
        await PgAssistant.foldIn("fold", [
          {
            kind: "approval",
            id: asked.id,
            createdAt: asked.createdAt,
            request: { type: "command", name: "build", effect: "builds" },
            status: "unanswered",
          },
        ]);

        expect(PgAssistant.status).toBe("awaiting");
        expect(PgAssistant.items.find((i) => i.id === card)).toMatchObject({
          status: "pending",
        });

        // The reply still streams into the item the turn is holding
        PgAssistant.appendToAssistantMessage(id, "Hi");
        expect(texts()).toContain("Hi");

        PgAssistant.resolveApproval(card, true);
        await expect(decision).resolves.toEqual({ id: card, allowed: true });
      });

      it("writes nothing when the server had nothing new", async () => {
        PgAssistant.addUserMessage("hi");
        await settled();
        const write = vi.spyOn(PgChatStorage, "write");

        await PgAssistant.foldIn("fold", Array.from(PgAssistant.items));
        await settled();

        expect(write).not.toHaveBeenCalled();
        write.mockRestore();
      });

      it("does nothing for a thread that is not open", async () => {
        expect(await PgAssistant.foldIn("other", [reply("elsewhere")])).toBe(
          false
        );

        expect(PgAssistant.items).toHaveLength(0);
      });

      it("waits for the thread's read, so the stored items are not added twice", async () => {
        // A fold into the empty list standing in for the thread, followed by the
        // read landing, appended the stored thread to the server's copy as though
        // every item had arrived mid-read
        const stored = reply("stored");
        await PgChatStorage.write("racy", [stored]);
        PgAssistant.closeThread();

        const loading = PgAssistant.loadThread("racy");
        const folded = PgAssistant.foldIn("racy", [stored]);
        await Promise.all([loading, folded]);

        expect(texts()).toEqual(["stored"]);
      });

      describe("a reply another device is still writing", () => {
        /** The other device's copy, pushed mid-reply, last written at `updatedAt` */
        const midReply = (updatedAt: string): ChatItem => ({
          kind: "assistant",
          id: "77777777-7777-4777-8777-777777777777",
          createdAt: at,
          text: "The program",
          state: "streaming",
          updatedAt,
        });
        const folded = () => {
          const shown = PgAssistant.items.find((i) => i.kind === "assistant");
          if (!shown) throw new Error("the thread holds no shown");
          return shown;
        };

        afterEach(() => vi.useRealTimers());

        it("does not read as cut off while it is fresh", async () => {
          await PgAssistant.foldIn("fold", [
            midReply(new Date().toISOString()),
          ]);

          expect(PgAssistant.isCutOff(folded())).toBe(false);
        });

        it("reads as cut off once it has gone quiet here", async () => {
          vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
          await PgAssistant.foldIn("fold", [
            midReply(new Date().toISOString()),
          ]);

          vi.advanceTimersByTime(2 * 60_000);

          expect(PgAssistant.isCutOff(folded())).toBe(true);
        });

        it("waits by this device's clock, whatever the other device's says", async () => {
          // The writing device's clock runs ten minutes behind
          const behind = new Date(Date.now() - 10 * 60_000).toISOString();

          await PgAssistant.foldIn("fold", [midReply(behind)]);

          expect(PgAssistant.isCutOff(folded())).toBe(false);
        });

        it("redraws when a fresh one goes quiet", async () => {
          vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
          await PgAssistant.foldIn("fold", [
            midReply(new Date().toISOString()),
          ]);
          const changed = vi.fn();
          const listener = PgAssistant.onDidChange(changed);

          vi.advanceTimersByTime(2 * 60_000 + 50);

          expect(changed).toHaveBeenCalled();
          expect(PgAssistant.isCutOff(folded())).toBe(true);
          listener.dispose();
        });

        it("keeps waiting after a project switch brings the thread back unchanged", async () => {
          const copy = midReply(new Date().toISOString());
          await PgAssistant.foldIn("fold", [copy]);
          await settled();
          PgAssistant.closeThread();
          await PgAssistant.loadThread("fold");

          await PgAssistant.foldIn("fold", [copy]);

          expect(PgAssistant.isCutOff(folded())).toBe(false);
        });

        it("reads as cut off once quiet after a project switch", async () => {
          vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
          const copy = midReply(new Date().toISOString());
          await PgAssistant.foldIn("fold", [copy]);
          await settled();
          PgAssistant.closeThread();
          await PgAssistant.loadThread("fold");
          await PgAssistant.foldIn("fold", [copy]);

          vi.advanceTimersByTime(2 * 60_000 + 50);

          expect(PgAssistant.isCutOff(folded())).toBe(true);
        });
      });

      describe("on a thread longer than this device keeps", () => {
        /** `n` server messages, oldest first, a second apart */
        const history = (n: number) =>
          Array.from(
            { length: n },
            (_, i): ChatItem => ({
              kind: "user",
              id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
              createdAt: new Date(Date.UTC(2025, 0, 1, 0, 0, i)).toISOString(),
              text: `m${i}`,
            })
          );

        it("keeps only the newest, as storage would", async () => {
          // The server keeps every message; memory held all of them under a
          // notice saying the earlier ones were not on this device
          await PgAssistant.foldIn(
            "fold",
            history(MAX_MESSAGES_PER_THREAD + 50)
          );

          expect(PgAssistant.items).toHaveLength(MAX_MESSAGES_PER_THREAD);
          expect(PgAssistant.items[0].id).toBe(truncationNoticeId("fold"));
          expect(texts()).toContain(`m${MAX_MESSAGES_PER_THREAD + 49}`);
        });

        it("writes nothing when folding the same history again", async () => {
          const server = history(MAX_MESSAGES_PER_THREAD + 50);
          await PgAssistant.foldIn("fold", server);
          await settled();
          const write = vi.spyOn(PgChatStorage, "write");

          await PgAssistant.foldIn("fold", server);

          expect(write).not.toHaveBeenCalled();
          write.mockRestore();
        });

        it("never trims what a long session already shows", async () => {
          const server = history(MAX_MESSAGES_PER_THREAD);
          await PgAssistant.foldIn("fold", server);
          for (let i = 0; i < 20; i++) PgAssistant.addUserMessage(`new ${i}`);
          const shown = PgAssistant.items.map((i) => i.id).sort();

          await PgAssistant.foldIn("fold", server);

          expect(PgAssistant.items.map((i) => i.id).sort()).toEqual(shown);
        });
      });
    });

    describe("PgAssistant reply provenance", () => {
      beforeEach(() => {
        localStorage.clear();
        PgAssistant.disconnect();
        PgAssistant.clear();
      });

      it("records the backend that wrote a reply", () => {
        PgAssistant.connect({
          id: "openai",
          apiKey: "sk-test",
          endpoint: { baseUrl: "https://api.openai.com/v1", model: "gpt-5.1" },
        });

        PgAssistant.startAssistantMessage();

        expect(PgAssistant.items[0]).toMatchObject({
          origin: {
            provider: "openai",
            model: "gpt-5.1",
            baseUrl: "https://api.openai.com/v1",
          },
        });
      });

      it("never records the key", () => {
        PgAssistant.connect({ id: "anthropic", apiKey: "sk-ant-secret" });

        PgAssistant.startAssistantMessage();

        expect(JSON.stringify(PgAssistant.items)).not.toContain(
          "sk-ant-secret"
        );
      });

      it("records nothing when nothing is connected", () => {
        PgAssistant.startAssistantMessage();

        expect(PgAssistant.items[0]).not.toHaveProperty("origin");
      });

      it("cuts a turn still running when the backend changes", () => {
        PgAssistant.connect({ id: "default", apiKey: "" });
        const controller = new AbortController();
        PgAssistant.beginTurn(controller);

        PgAssistant.connect({ id: "anthropic", apiKey: "k" });
        PgAssistant.startAssistantMessage();

        expect(controller.signal.aborted).toBe(true);
        expect(PgAssistant.items).toEqual([]);
        PgAssistant.endTurn(controller);
      });

      it("leaves a running turn alone when the same backend is picked again", () => {
        PgAssistant.connect({ id: "anthropic", apiKey: "k" });
        const controller = new AbortController();
        PgAssistant.beginTurn(controller);

        PgAssistant.connect({ id: "anthropic", apiKey: "k" });

        expect(controller.signal.aborted).toBe(false);
        PgAssistant.endTurn(controller);
      });

      it("follows the user switching backends mid-thread", () => {
        PgAssistant.connect({ id: "default", apiKey: "" });
        PgAssistant.startAssistantMessage();

        PgAssistant.connect({
          id: "gemini",
          apiKey: "k",
          endpoint: { baseUrl: "https://g", model: "gemini-3.6-flash" },
        });
        PgAssistant.startAssistantMessage();

        // Switching backends keeps the conversation: each reply carries the
        // backend that produced it
        expect(PgAssistant.items.map((item) => item.kind)).toEqual([
          "assistant",
          "assistant",
        ]);
        expect(PgAssistant.items[0]).toMatchObject({
          origin: { provider: "default" },
        });
        expect(PgAssistant.items[1]).toMatchObject({
          origin: { provider: "gemini", model: "gemini-3.6-flash" },
        });
      });
    });

    describe("PgAssistant backend memory", () => {
      beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
        PgAssistant.disconnect();
      });

      it("remembers the default backend, so the next load reconnects itself", () => {
        PgAssistant.connect({ id: "default", apiKey: "" });
        expect(isDefaultBackendRemembered()).toBe(true);
      });

      it("does not remember a key-based backend as the default", () => {
        PgAssistant.connect({ id: "anthropic", apiKey: "sk-test" });
        expect(isDefaultBackendRemembered()).toBe(false);
      });

      it("forgets the default once the user switches away from it", () => {
        PgAssistant.connect({ id: "default", apiKey: "" });
        PgAssistant.connect({ id: "anthropic", apiKey: "sk-test" });
        expect(isDefaultBackendRemembered()).toBe(false);
      });

      it("forgets the default when the user disconnects", () => {
        PgAssistant.connect({ id: "default", apiKey: "" });
        PgAssistant.disconnect();
        expect(isDefaultBackendRemembered()).toBe(false);
      });
    });

    describe("PgAssistant when the session changes", () => {
      const signedIn = (name: string | undefined) =>
        PgSession.refreshWith({
          id: "u1",
          name,
          image: undefined,
          login: undefined,
        });

      const signedOutAndDisconnected = () => {
        PgAssistant.disconnect();
        localStorage.clear();
        sessionStorage.clear();
        PgSession.reset();
      };

      beforeEach(signedOutAndDisconnected);
      afterEach(signedOutAndDisconnected);

      it("needs sign-in for the default backend once the session ends", async () => {
        await signedIn(undefined);
        PgAssistant.connect({ id: "default", apiKey: "" });
        expect(PgAssistant.needsSignIn).toBe(false);

        await PgSession.refreshWith(undefined);

        expect(PgAssistant.needsSignIn).toBe(true);
        // Nothing opens on its own: the next send asks (`useTurn`)
        expect(PgAssistant.isPickingBackend).toBe(false);
      });

      it("never needs sign-in for a key-based backend", async () => {
        await signedIn(undefined);
        PgAssistant.connect({ id: "openai", apiKey: "sk-test" });

        await PgSession.refreshWith(undefined);

        expect(PgAssistant.needsSignIn).toBe(false);
        // Signing out leaves the backend and its key where they were
        expect(PgAssistant.connection).toMatchObject({
          id: "openai",
          apiKey: "sk-test",
        });
      });

      it("closes Connect a model even while the default backend has no session", async () => {
        await signedIn(undefined);
        PgAssistant.connect({ id: "default", apiKey: "" });
        await PgSession.refreshWith(undefined);
        PgAssistant.pickBackend();

        PgAssistant.keepBackend();

        // The dialog's cleanup ends the mark this way, and `openConnectDialog`
        // opens nothing while it is set
        expect(PgAssistant.isPickingBackend).toBe(false);
      });
    });

    describe("PgAssistant threads", () => {
      beforeEach(() => {
        // Straight at the mock's store: `PgChatStorage.clear()` swallows its own
        // failures, so a clear that silently did nothing would look identical
        (PgFs as unknown as { __files: Map<string, string> }).__files.clear();
        // `clear` keeps the open thread on purpose, so close it explicitly or a
        // previous test's thread keeps receiving writes
        PgAssistant.closeThread();
        // And `closeThread` leaves items alone when no thread is open, so that a
        // message typed before one resolves is adopted rather than dropped --
        // which means a previous case's orphan would follow us in here
        PgAssistant.clear();
      });

      it("writes the open thread through to storage on every change", async () => {
        await PgAssistant.loadThread("t1");
        PgAssistant.addUserMessage("hi");
        await settled();

        expect(await PgChatStorage.read("t1")).toHaveLength(1);
      });

      it("does not write back over a thread it could not read", async () => {
        // The panel renders an unreadable thread as empty, because there is
        // nothing else it can show -- but persisting that empty list would
        // replace a file that may still be recoverable by hand with nothing.
        const files = (PgFs as unknown as { __files: Map<string, string> })
          .__files;
        const corrupt = "{ not json";
        files.set("/.config/chats/t1.json", corrupt);

        await PgAssistant.loadThread("t1");
        PgAssistant.addUserMessage("hi");
        await settled();

        expect(files.get("/.config/chats/t1.json")).toBe(corrupt);
      });

      it("says a thread it could not read is not being saved", async () => {
        // Every message after a failed read stays in memory only; without this
        // the panel looked like any other conversation while nothing was kept
        const files = (PgFs as unknown as { __files: Map<string, string> })
          .__files;
        const corrupt = "{ not json";
        files.set("/.config/chats/t1.json", corrupt);

        await PgAssistant.loadThread("t1");
        PgAssistant.addUserMessage("hi");
        await settled();

        expect(PgAssistant.unsaved).toBe(true);
        expect(files.get("/.config/chats/t1.json")).toBe(corrupt);
      });

      it("still says so after the panel resets on a backend switch", async () => {
        const files = (PgFs as unknown as { __files: Map<string, string> })
          .__files;
        files.set("/.config/chats/t1.json", "{ not json");
        await PgAssistant.loadThread("t1");

        // `clear` empties what is rendered; the thread is no more saved than before
        PgAssistant.clear();

        expect(PgAssistant.unsaved).toBe(true);
      });

      it("does not say so while a thread is only being read", async () => {
        const loading = PgAssistant.loadThread("t1");
        expect(PgAssistant.unsaved).toBe(false);
        await loading;
      });

      it("stops saying so once the thread reads cleanly", async () => {
        const files = (PgFs as unknown as { __files: Map<string, string> })
          .__files;
        files.set("/.config/chats/t1.json", "{ not json");
        await PgAssistant.loadThread("t1");

        files.delete("/.config/chats/t1.json");
        await PgAssistant.loadThread("t1", true);

        expect(PgAssistant.unsaved).toBe(false);
      });

      it("writes again once a thread reads cleanly", async () => {
        const files = (PgFs as unknown as { __files: Map<string, string> })
          .__files;
        files.set("/.config/chats/t1.json", "{ not json");
        await PgAssistant.loadThread("t1");

        await PgAssistant.loadThread("t2");
        PgAssistant.addUserMessage("hi");
        await settled();

        expect(await PgChatStorage.read("t2")).toHaveLength(1);
      });

      it("loads a stored thread when switching to it", async () => {
        await PgAssistant.loadThread("t1");
        PgAssistant.addUserMessage("in one");
        await settled();

        await PgAssistant.loadThread("t2");
        expect(PgAssistant.items).toHaveLength(0);

        await PgAssistant.loadThread("t1");
        expect(
          PgAssistant.items.map((i) => (i as { text: string }).text)
        ).toEqual(["in one"]);
      });

      it("keeps threads separate rather than mixing them", async () => {
        await PgAssistant.loadThread("t1");
        PgAssistant.addUserMessage("one");
        await settled();
        await PgAssistant.loadThread("t2");
        PgAssistant.addUserMessage("two");
        await settled();

        expect(await PgChatStorage.read("t1")).toHaveLength(1);
        expect(await PgChatStorage.read("t2")).toHaveLength(1);
      });

      it("does not persist anything when no thread is open", async () => {
        PgAssistant.addUserMessage("orphan");
        await settled();

        expect(await PgChatStorage.threadIds()).toEqual([]);
      });

      it("gives the thread that opens the messages typed before it did", async () => {
        // The panel is mounted before the workspace announces itself, so a
        // message can be sent with nowhere yet to put it. Losing it would be the
        // user watching what they typed disappear.
        PgAssistant.addUserMessage("typed while it was still opening");
        await PgAssistant.loadThread("t1");
        await settled();

        expect(await PgChatStorage.read("t1")).toHaveLength(1);
      });

      it("leaves the previous conversation behind when switching thread", async () => {
        await PgAssistant.loadThread("t1");
        PgAssistant.addUserMessage("in one");
        await settled();

        await PgAssistant.loadThread("t2");
        await settled();

        // Adoption is for messages with no thread, never for another thread's
        expect(PgAssistant.items).toHaveLength(0);
        expect(await PgChatStorage.read("t2")).toHaveLength(0);
      });

      it("does not write over a thread while it is still being read", async () => {
        // A reload restores the thread while the panel's mount effects land:
        // MCP discovery calls `_emit` with nothing in the conversation changed.
        // Landing mid-read, that wrote the empty list standing in for the thread
        // over the stored one, behind a read that still returned it -- so memory
        // held the conversation and storage held `[]` (HOO-2109)
        await PgChatStorage.write("t1", [
          {
            kind: "user",
            id: "55555555-5555-4555-8555-555555555555",
            createdAt: at,
            text: "remember me",
          },
        ]);

        const loading = PgAssistant.loadThread("t1");
        PgAssistant.keepBackend();
        await loading;
        await settled();

        expect(storedTexts(await PgChatStorage.read("t1"))).toEqual([
          "remember me",
        ]);

        // And open to writes again once the read has landed
        PgAssistant.addUserMessage("after");
        await settled();
        expect(storedTexts(await PgChatStorage.read("t1"))).toEqual([
          "remember me",
          "after",
        ]);
      });

      // Passes without the HOO-2109 fix too: it guards the adoption that fix
      // relies on, since with writes closed nothing else would write the message
      it("writes a message sent while the thread was being read, after the stored ones", async () => {
        await PgChatStorage.write("t1", [
          {
            kind: "user",
            id: "66666666-6666-4666-8666-666666666666",
            createdAt: at,
            text: "stored",
          },
        ]);

        const loading = PgAssistant.loadThread("t1");
        PgAssistant.addUserMessage("sent mid-read");
        await loading;
        await settled();

        expect(storedTexts(await PgChatStorage.read("t1"))).toEqual([
          "stored",
          "sent mid-read",
        ]);
      });

      it("keeps a message sent mid-read when the thread closes before the read lands", async () => {
        await PgChatStorage.write("t1", [
          {
            kind: "user",
            id: "77777777-7777-4777-8777-777777777777",
            createdAt: at,
            text: "stored",
          },
        ]);

        const loading = PgAssistant.loadThread("t1");
        PgAssistant.addUserMessage("sent mid-read");
        // A workspace switch or a sign-out, before the read is back
        PgAssistant.closeThread();
        await loading;
        await settled();

        expect(storedTexts(await PgChatStorage.read("t1"))).toEqual([
          "stored",
          "sent mid-read",
        ]);
      });

      it("does not write a message sent mid-read over a thread it could not read", async () => {
        const files = (PgFs as unknown as { __files: Map<string, string> })
          .__files;
        const corrupt = "{ not json";
        files.set("/.config/chats/t1.json", corrupt);

        const loading = PgAssistant.loadThread("t1");
        PgAssistant.addUserMessage("sent mid-read");
        await loading;
        await settled();

        expect(files.get("/.config/chats/t1.json")).toBe(corrupt);
        // Still on screen, with the panel saying it is not saved
        expect(storedTexts(PgAssistant.items)).toEqual(["sent mid-read"]);
        expect(PgAssistant.unsaved).toBe(true);
      });

      it("reads a reopened thread after the write that kept its overtaken message", async () => {
        // Overtaken by a switch, A's message is queued behind B's writes. A reopen
        // reading before that write was issued came back without it, and the next
        // write from memory then replaced the file that had it
        await PgChatStorage.write("tA", [
          {
            kind: "user",
            id: "99999999-9999-4999-8999-999999999999",
            createdAt: at,
            text: "stored",
          },
        ]);
        // Each write waits on the gate in place when it is issued, so the queue
        // can be held twice: behind B's write, then behind the kept message
        const gates: Array<() => void> = [];
        let hold: Promise<void> = Promise.resolve();
        const holdWrites = () => {
          hold = new Promise<void>((resolve) => gates.push(resolve));
        };
        const releaseAll = () => gates.forEach((resolve) => resolve());
        const realWrite = PgChatStorage.write.bind(PgChatStorage);
        const write = vi
          .spyOn(PgChatStorage, "write")
          .mockImplementation(async (threadId, items) => {
            await hold;
            return realWrite(threadId, items);
          });

        try {
          await PgAssistant.loadThread("tB");
          holdWrites();
          PgAssistant.addUserMessage("in B");

          // A's read is overtaken by going back to B, so its message is queued
          const first = PgAssistant.loadThread("tA");
          PgAssistant.addUserMessage("sent mid-read");
          const backToB = PgAssistant.loadThread("tB", true);
          // B's write must have taken the first gate before the second goes up
          await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
          const releaseB = gates[0];
          holdWrites();
          releaseB();
          await Promise.all([first, backToB]);

          // Reopened while that write is still held
          const reopened = PgAssistant.loadThread("tA");
          releaseAll();
          await reopened;
          PgAssistant.addUserMessage("later");
          await settled();
        } finally {
          releaseAll();
          write.mockRestore();
        }

        expect(storedTexts(await PgChatStorage.read("tA"))).toEqual([
          "stored",
          "sent mid-read",
          "later",
        ]);
      });

      it("opens a thread while another thread's write is still out", async () => {
        // Only this thread's own writes are waited for: a write of another thread
        // that never settles used to hold every later load at "reading"
        await PgChatStorage.write("tA", [
          {
            kind: "user",
            id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            createdAt: at,
            text: "stored",
          },
        ]);
        let release = () => {};
        const hold = new Promise<void>((resolve) => (release = resolve));
        const realWrite = PgChatStorage.write.bind(PgChatStorage);
        const write = vi
          .spyOn(PgChatStorage, "write")
          .mockImplementation(async (threadId, items) => {
            await hold;
            return realWrite(threadId, items);
          });

        try {
          await PgAssistant.loadThread("tB");
          PgAssistant.addUserMessage("in B");
          await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));

          void PgAssistant.loadThread("tA");
          await vi.waitFor(() =>
            expect(storedTexts(PgAssistant.items)).toEqual(["stored"])
          );
        } finally {
          release();
          write.mockRestore();
        }
      });

      it("keeps what was typed mid-read across a clear", async () => {
        // `clear` (a backend switch, before HOO-1719) replaced the stand-in
        // list, so messages typed after it were on no list an overtaken read
        // could keep
        await PgChatStorage.write("t1", [
          {
            kind: "user",
            id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            createdAt: at,
            text: "stored",
          },
        ]);

        const loading = PgAssistant.loadThread("t1");
        PgAssistant.addUserMessage("before the clear");
        PgAssistant.clear();
        PgAssistant.addUserMessage("after the clear");
        PgAssistant.closeThread();
        await loading;
        await settled();

        expect(storedTexts(await PgChatStorage.read("t1"))).toEqual([
          "stored",
          "before the clear",
          "after the clear",
        ]);
      });

      it("puts messages kept from an overtaken read in the order they were typed", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
          await PgChatStorage.write("t1", [
            {
              kind: "user",
              id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
              createdAt: at,
              text: "stored",
            },
          ]);

          vi.setSystemTime(new Date("2026-02-01T00:00:00.000Z"));
          const first = PgAssistant.loadThread("t1");
          PgAssistant.addUserMessage("earlier");
          PgAssistant.closeThread();
          const second = PgAssistant.loadThread("t1");
          vi.setSystemTime(new Date("2026-02-01T00:00:01.000Z"));
          PgAssistant.addUserMessage("later");
          await Promise.all([first, second]);
          await settled();

          expect(storedTexts(PgAssistant.items)).toEqual([
            "stored",
            "earlier",
            "later",
          ]);
          expect(storedTexts(await PgChatStorage.read("t1"))).toEqual([
            "stored",
            "earlier",
            "later",
          ]);
        } finally {
          vi.useRealTimers();
        }
      });

      it("keeps the messages of two overtaken reads of one thread", async () => {
        // A -> B -> A -> C with a message typed in each read of A: both reads
        // are overtaken, and writing each one's own snapshot let the second
        // replace the first
        await PgChatStorage.write("tA", [
          {
            kind: "user",
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            createdAt: at,
            text: "stored",
          },
        ]);

        const first = PgAssistant.loadThread("tA");
        PgAssistant.addUserMessage("first read");
        const toB = PgAssistant.loadThread("tB");
        const second = PgAssistant.loadThread("tA");
        PgAssistant.addUserMessage("second read");
        const toC = PgAssistant.loadThread("tC");
        await Promise.all([first, toB, second, toC]);
        await settled();

        expect(storedTexts(await PgChatStorage.read("tA"))).toEqual([
          "stored",
          "first read",
          "second read",
        ]);
      });

      it("keeps a message sent mid-read when the same thread is reopened before the read lands", async () => {
        // A -> B -> A faster than a read: the first read used to pass for the
        // current one, since the thread id matched again. The message typed in
        // its gap was dropped by the close, and the second read adopted the
        // first's whole thread as though it had arrived mid-read: every item twice
        await PgChatStorage.write("t1", [
          {
            kind: "user",
            id: "88888888-8888-4888-8888-888888888888",
            createdAt: at,
            text: "stored",
          },
        ]);

        const first = PgAssistant.loadThread("t1");
        PgAssistant.addUserMessage("sent mid-read");
        PgAssistant.closeThread();
        const second = PgAssistant.loadThread("t1");
        await Promise.all([first, second]);
        await settled();

        expect(storedTexts(PgAssistant.items)).toEqual([
          "stored",
          "sent mid-read",
        ]);
        expect(storedTexts(await PgChatStorage.read("t1"))).toEqual([
          "stored",
          "sent mid-read",
        ]);
      });

      it("does not overwrite a thread when the panel resets on backend switch", async () => {
        await PgAssistant.loadThread("t1");
        PgAssistant.addUserMessage("keep me");
        await settled();

        // `clear` is a render reset, not a conversation the user deleted
        PgAssistant.clear();
        await settled();

        expect(await PgChatStorage.read("t1")).toHaveLength(1);
      });

      it("keeps the restored conversation when a backend is connected", async () => {
        await PgChatStorage.write("t1", [
          {
            kind: "user",
            id: "44444444-4444-4444-8444-444444444444",
            createdAt: at,
            text: "from before the reload",
          },
        ]);

        // A reload starts with no connection in memory, so the first thing the
        // user does is connect, and connecting never clears a restored thread
        PgAssistant.disconnect();
        await PgAssistant.loadThread("t1");
        expect(PgAssistant.items).toHaveLength(1);

        PgAssistant.connect({ id: "anthropic", apiKey: "k" });
        await settled();

        expect(PgAssistant.items).toHaveLength(1);
      });

      it("does not overwrite the stored thread when a backend is connected", async () => {
        await PgAssistant.loadThread("t1");
        PgAssistant.addUserMessage("keep me");
        await settled();

        // `clear` leaves storage alone, but whatever follows it must too
        PgAssistant.disconnect();
        PgAssistant.connect({ id: "anthropic", apiKey: "k" });
        await settled();

        expect(await PgChatStorage.read("t1")).toHaveLength(1);
      });

      it("reloads the same thread when forced, after a pull rewrote it", async () => {
        await PgAssistant.loadThread("t1");
        expect(PgAssistant.items).toHaveLength(0);

        await PgChatStorage.write("t1", [
          {
            kind: "user",
            id: "33333333-3333-4333-8333-333333333333",
            createdAt: at,
            text: "from elsewhere",
          },
        ]);

        // Without `force` the unchanged id short-circuits
        await PgAssistant.loadThread("t1");
        expect(PgAssistant.items).toHaveLength(0);

        await PgAssistant.loadThread("t1", true);
        expect(PgAssistant.items).toHaveLength(1);
      });
    });

    /** HOO-1921: sync replaced the conversation; named once, never stored */
    describe("PgAssistant replaced notice", () => {
      const files = () =>
        (PgFs as unknown as { __files: Map<string, string> }).__files;

      beforeEach(() => {
        files().clear();
        PgAssistant.closeThread();
        PgAssistant.clear();
        PgAssistant.dismissReplaced();
      });

      it("counts every leave of a conversation in closes", () => {
        const before = PgAssistant.closes;
        PgAssistant.closeThread();
        PgAssistant.clear();
        expect(PgAssistant.closes).toBe(before + 2);
      });

      it("is off until sync marks a replacement", async () => {
        await PgAssistant.loadThread("t1");
        expect(PgAssistant.replaced).toBe(false);

        const listener = vi.fn();
        const sub = PgAssistant.onDidChange(listener);
        PgAssistant.markReplaced();
        sub.dispose();

        expect(PgAssistant.replaced).toBe(true);
        expect(listener).toHaveBeenCalled();
      });

      it("goes on Dismiss", async () => {
        await PgAssistant.loadThread("t1");
        PgAssistant.markReplaced();

        PgAssistant.dismissReplaced();

        expect(PgAssistant.replaced).toBe(false);
      });

      it("goes when the panel leaves the conversation", async () => {
        await PgAssistant.loadThread("t1");
        PgAssistant.markReplaced();

        PgAssistant.closeThread();

        expect(PgAssistant.replaced).toBe(false);
      });

      it("goes on a close with no thread open", () => {
        // Raised for an open that never came: the next close must not
        // carry it over to another project
        PgAssistant.markReplaced();

        PgAssistant.closeThread();

        expect(PgAssistant.replaced).toBe(false);
      });

      it("goes when the conversation is cleared", async () => {
        await PgAssistant.loadThread("t1");
        PgAssistant.markReplaced();

        PgAssistant.clear();

        expect(PgAssistant.replaced).toBe(false);
      });

      it("survives the reopen and the move to the account's thread", async () => {
        // `replaceDeleted` marks it with no thread open, then opens a fresh
        // one, which `openThread` may repoint at the account's
        PgAssistant.markReplaced();
        await PgAssistant.loadThread("t1");
        await PgAssistant.repointThread("t1", "t2");

        expect(PgAssistant.threadId).toBe("t2");
        expect(PgAssistant.replaced).toBe(true);
      });

      it("is never written with the thread", async () => {
        await PgAssistant.loadThread("t1");
        PgAssistant.markReplaced();
        PgAssistant.addUserMessage("hi");
        await settled();

        expect(await PgChatStorage.read("t1")).toEqual([
          expect.objectContaining({ kind: "user", text: "hi" }),
        ]);
        for (const content of files().values()) {
          expect(content).not.toContain("another device");
        }
      });
    });

    /** A turn is cut off when the panel closes its thread, or on `stopTurn` */
    describe("PgAssistant turns", () => {
      let turn: AbortController;
      let logger: typeof import("../../../shared/lib/logger");

      beforeAll(async () => {
        logger = await import("../../../shared/lib/logger");
      });

      beforeEach(async () => {
        (PgFs as unknown as { __files: Map<string, string> }).__files.clear();
        PgAssistant.closeThread();
        PgAssistant.clear();
        await PgAssistant.loadThread("t1");
        turn = new AbortController();
        PgAssistant.beginTurn(turn);
      });

      afterEach(() => {
        PgAssistant.endTurn(turn);
        PgAssistant.closeThread();
        vi.useRealTimers();
        logger.resetLogger();
      });

      describe("a reply's state", () => {
        const reply = (id: string) => {
          const found = PgAssistant.items.find(
            (i): i is Extract<ChatItem, { kind: "assistant" }> => i.id === id
          );
          if (!found) throw new Error(`the thread holds no reply ${id}`);
          return found;
        };

        it("streams while its turn runs and settles when the turn ends", () => {
          const id = PgAssistant.startAssistantMessage();
          PgAssistant.appendToAssistantMessage(id, "Hel");
          expect(reply(id).state).toBe("streaming");
          expect(PgAssistant.isCutOff(reply(id))).toBe(false);

          const streamed = versionOf(reply(id));
          PgAssistant.endTurn(turn);

          expect(reply(id).state).toBeUndefined();
          expect(versionOf(reply(id))).toBeGreaterThan(streamed);
          expect(PgAssistant.isCutOff(reply(id))).toBe(false);
        });

        /** Connects a backend other than the current one, which cuts the turn */
        const switchBackend = () =>
          PgAssistant.connect({
            id: "anthropic",
            apiKey: `${PgAssistant.connection?.apiKey ?? "sk"}-next`,
          });

        it("reads as cut off when a switch of backend cut its turn", () => {
          const id = PgAssistant.startAssistantMessage();
          PgAssistant.appendToAssistantMessage(id, "Hel");
          // A different backend cuts the turn and keeps the thread
          switchBackend();
          PgAssistant.endTurn(turn);

          expect(reply(id).state).toBe("cut-off");
          expect(PgAssistant.isCutOff(reply(id))).toBe(true);
        });

        it("marks only the last reply with text when a switch of backend cut its turn", () => {
          // A tool step between them: the first reply finished before it
          const finished = PgAssistant.startAssistantMessage();
          PgAssistant.appendToAssistantMessage(finished, "Let me read lib.rs");
          const partial = PgAssistant.startAssistantMessage();
          PgAssistant.appendToAssistantMessage(partial, "It decla");
          // Opened, no text yet: nothing on screen to call cut off
          const empty = PgAssistant.startAssistantMessage();
          switchBackend();
          PgAssistant.endTurn(turn);

          expect(reply(finished).state).toBeUndefined();
          expect(reply(partial).state).toBe("cut-off");
          expect(reply(empty).state).toBeUndefined();
        });

        it("reads as cut off once marked, and stays so when the turn ends", () => {
          const id = PgAssistant.startAssistantMessage();
          PgAssistant.appendToAssistantMessage(id, "Hel");
          PgAssistant.markCutOff(id);
          PgAssistant.endTurn(turn);

          expect(reply(id).state).toBe("cut-off");
          expect(PgAssistant.isCutOff(reply(id))).toBe(true);
        });

        it("reads as cut off when it is still streaming and no turn here wrote it", async () => {
          const id = PgAssistant.startAssistantMessage();
          PgAssistant.appendToAssistantMessage(id, "Hel");
          await settled();

          // A reload: the stored copy comes back with nothing running
          PgAssistant.closeThread();
          PgAssistant.endTurn(turn);
          await PgAssistant.loadThread("t1");

          expect(reply(id).state).toBe("streaming");
          expect(PgAssistant.isCutOff(reply(id))).toBe(true);
        });

        it("names the running turn's latest reply with text", () => {
          expect(PgAssistant.turnReplyWithText()).toBeUndefined();
          const empty = PgAssistant.startAssistantMessage();
          expect(PgAssistant.turnReplyWithText()).toBeUndefined();
          PgAssistant.appendToAssistantMessage(empty, "Hel");
          expect(PgAssistant.turnReplyWithText()).toBe(empty);
        });
      });

      it("stops when its thread closes", () => {
        PgAssistant.closeThread();
        PgAssistant.addToolCall("listed the project");

        expect(turn.signal.aborted).toBe(true);
        expect(PgAssistant.items).toEqual([]);
        expect(PgAssistant.endTurn(turn)).toBe(false);
      });

      /**
       * `openThread` adopting the account's thread: the same conversation
       * under another id, with a reply still streaming into it
       */
      describe("when sync repoints the workspace at another thread", () => {
        const onAccount: ChatItem = {
          kind: "user",
          id: "66666666-6666-4666-8666-666666666666",
          createdAt: "2026-01-01T00:00:00.000Z",
          text: "from the account",
        };

        const texts = () =>
          PgAssistant.items.map((i) => ("text" in i ? i.text : i.kind));

        /** Holds the read of `threadId` until the returned gate opens */
        const holdRead = (threadId: string) => {
          let open = () => {};
          const gate = new Promise<void>((resolve) => (open = resolve));
          const realRead = PgChatStorage.read.bind(PgChatStorage);
          const read = vi
            .spyOn(PgChatStorage, "read")
            .mockImplementation(async (id) => {
              if (id === threadId) await gate;
              return realRead(id);
            });
          return { open, read };
        };

        /**
         * What `adoptAccountThread` does before the move: the local thread
         * merged into the account's, and removed
         */
        const adopt = async () => {
          await PgAssistant.whenPersisted();
          const local = (await PgChatStorage.read("t1")) ?? [];
          await PgChatStorage.write("t2", mergeThreads([onAccount], local));
          await PgChatStorage.remove("t1");
        };

        const storedTextsOf = async (threadId: string) =>
          (await PgChatStorage.read(threadId))?.map((i) =>
            "text" in i ? i.text : i.kind
          );

        it("streams the reply on without losing text mid-move", async () => {
          PgAssistant.addUserMessage("build it");
          const id = PgAssistant.startAssistantMessage();
          PgAssistant.appendToAssistantMessage(id, "Hel");
          await adopt();
          const { open, read } = holdRead("t2");

          try {
            const moving = PgAssistant.repointThread("t1", "t2");
            await vi.waitFor(() => expect(read).toHaveBeenCalledWith("t2"));
            PgAssistant.appendToAssistantMessage(id, "lo, ");
            open();
            await moving;
            PgAssistant.appendToAssistantMessage(id, "world");
          } finally {
            read.mockRestore();
          }

          expect(PgAssistant.threadId).toBe("t2");
          expect(texts()).toEqual([
            "from the account",
            "build it",
            "Hello, world",
          ]);
          await PgAssistant.whenPersisted();
          expect(await storedTextsOf("t2")).toEqual([
            "from the account",
            "build it",
            "Hello, world",
          ]);
          expect(turn.signal.aborted).toBe(false);
          expect(PgAssistant.endTurn(turn)).toBe(true);
        });

        it("leaves the approval the turn waits on to the user", async () => {
          const decision = PgAssistant.requestApproval({
            type: "command",
            name: "build",
            effect: "builds",
          });

          await PgAssistant.repointThread("t1", "t2");
          const [card] = PgAssistant.items;
          PgAssistant.resolveApproval(card.id, true);

          expect(await decision).toEqual({ id: card.id, allowed: true });
        });

        it("drops the thread it moved from once its writes land", async () => {
          // `adoptAccountThread` has removed it already; a write queued for it
          // before the move would bring it back, pointed at by no workspace
          PgAssistant.addUserMessage("build it");

          await PgAssistant.repointThread("t1", "t2");
          await PgAssistant.whenPersisted();

          expect(await PgChatStorage.threadIds()).toEqual(["t2"]);
        });

        it("keeps the thread it moved from when the move's write fails", async () => {
          // `PgChatStorage.write` reports a failure and returns: removing the
          // source on that would lose what only the source holds
          PgAssistant.addUserMessage("build it");
          await PgAssistant.whenPersisted();
          const realWrite = PgChatStorage.write.bind(PgChatStorage);
          const write = vi
            .spyOn(PgChatStorage, "write")
            .mockImplementation(async (threadId, items) => {
              if (threadId !== "t2") await realWrite(threadId, items);
            });

          try {
            await PgAssistant.repointThread("t1", "t2");
            await PgAssistant.whenPersisted();
          } finally {
            write.mockRestore();
          }

          expect(await storedTextsOf("t1")).toEqual(["build it"]);
        });

        describe("overtaken by a switch before the read lands", () => {
          it("keeps text streamed into a reply the account already has", async () => {
            // Every id is already stored, so only the newer version says
            // anything is owed
            PgAssistant.addUserMessage("build it");
            const id = PgAssistant.startAssistantMessage();
            PgAssistant.appendToAssistantMessage(id, "Hel");
            await adopt();
            const { open, read } = holdRead("t2");

            try {
              const moving = PgAssistant.repointThread("t1", "t2");
              await vi.waitFor(() => expect(read).toHaveBeenCalledWith("t2"));
              PgAssistant.appendToAssistantMessage(id, "lo");
              PgAssistant.closeThread();
              open();
              expect(await moving).toBe(false);
              await PgAssistant.whenPersisted();
            } finally {
              read.mockRestore();
            }

            expect(await storedTextsOf("t2")).toEqual([
              "from the account",
              "build it",
              "Hello",
            ]);
          });

          it("keeps the answer to an approval the account already has", async () => {
            void PgAssistant.requestApproval({
              type: "command",
              name: "build",
              effect: "builds",
            });
            await adopt();
            const { open, read } = holdRead("t2");

            try {
              const moving = PgAssistant.repointThread("t1", "t2");
              await vi.waitFor(() => expect(read).toHaveBeenCalledWith("t2"));
              // Denies the card, which nobody is left to answer
              PgAssistant.closeThread();
              open();
              await moving;
              await PgAssistant.whenPersisted();
            } finally {
              read.mockRestore();
            }

            const stored = await PgChatStorage.read("t2");
            const card = stored?.find((i) => i.kind === "approval");
            expect(card).toMatchObject({ status: "denied" });
          });
        });
      });

      it("carries on into the thread that opens when none was", async () => {
        PgAssistant.endTurn(turn);
        PgAssistant.closeThread();
        turn = new AbortController();
        PgAssistant.beginTurn(turn);

        await PgAssistant.loadThread("t2");
        PgAssistant.addToolCall("listed the project");

        expect(turn.signal.aborted).toBe(false);
        expect(PgAssistant.items.map((i) => i.kind)).toEqual(["tool"]);
        expect(PgAssistant.endTurn(turn)).toBe(true);
      });

      it("reports a cut turn that does not end", () => {
        vi.useFakeTimers();
        const logged = logger.memoryProvider();
        logger.initLogger({ providers: [logged] });

        PgAssistant.closeThread();
        vi.advanceTimersByTime(CUT_TURN_OVERDUE_MS);

        expect(logged.entries).toEqual([
          expect.objectContaining({
            ns: "assistant:store",
            level: "error",
            report: true,
          }),
        ]);
      });

      it("reports nothing for a cut turn that ends in time", () => {
        vi.useFakeTimers();
        const logged = logger.memoryProvider();
        logger.initLogger({ providers: [logged] });

        PgAssistant.closeThread();
        PgAssistant.endTurn(turn);
        vi.advanceTimersByTime(CUT_TURN_OVERDUE_MS);

        expect(logged.entries.filter((e) => e.level === "error")).toEqual([]);
      });

      it("carries on when the same thread is re-read after a pull", async () => {
        await PgAssistant.loadThread("t1", true);
        PgAssistant.addToolCall("listed the project");

        expect(turn.signal.aborted).toBe(false);
        expect(PgAssistant.items.map((i) => i.kind)).toEqual(["tool"]);
        expect(PgAssistant.endTurn(turn)).toBe(true);
      });

      it("writes again once the stopped turn has ended", async () => {
        PgAssistant.closeThread();
        PgAssistant.endTurn(turn);
        await PgAssistant.loadThread("t2");

        PgAssistant.addNotice("Stopped.");

        expect(PgAssistant.items.map((i) => i.kind)).toEqual(["notice"]);
      });

      it("counts as running until it ends, even once cut off", () => {
        expect(PgAssistant.turnRunning).toBe(true);
        PgAssistant.closeThread();

        expect(PgAssistant.status).toBe("idle");
        expect(PgAssistant.turnRunning).toBe(true);
        PgAssistant.endTurn(turn);
        expect(PgAssistant.turnRunning).toBe(false);
      });

      it("stops on sign-out with no thread open", async () => {
        PgAssistant.endTurn(turn);
        PgAssistant.closeThread();
        turn = new AbortController();
        PgAssistant.beginTurn(turn);
        const decision = PgAssistant.requestApproval({
          type: "command",
          name: "build",
          effect: "builds",
        });

        PgAssistant.stopTurn();
        PgAssistant.addToolCall("listed the project");

        expect(turn.signal.aborted).toBe(true);
        await expect(decision).resolves.toMatchObject({ allowed: false });
        expect(PgAssistant.items.map((i) => i.kind)).toEqual(["approval"]);
        expect(PgAssistant.endTurn(turn)).toBe(false);
      });
    });

    describe("PgAssistant.addToolResult", () => {
      const KEY = "sk-test-record-0123456789";

      beforeEach(async () => {
        (PgFs as unknown as { __files: Map<string, string> }).__files.clear();
        PgAssistant.disconnect();
        PgAssistant.closeThread();
        PgAssistant.clear();
        await PgAssistant.loadThread("records");
      });

      afterEach(async () => {
        await settled();
        PgAssistant.disconnect();
        PgAssistant.closeThread();
      });

      const records = () =>
        PgAssistant.items.flatMap((item) =>
          isToolCallRecord(item) ? [item.call] : []
        );

      it("stores a tool's result as a record on a tool item", () => {
        PgAssistant.addToolResult({
          toolName: "read_file",
          input: { path: "src/lib.rs" },
          output: "fn main() {}",
          failed: false,
        });

        const [item] = PgAssistant.items;
        expect(item.kind).toBe("tool");
        expect((item as { label: string }).label).toBe("read_file");
        expect(records()).toEqual([
          {
            name: "read_file",
            input: { path: "src/lib.rs" },
            output: "fn main() {}",
          },
        ]);
      });

      it("marks a failed call", () => {
        PgAssistant.addToolResult({
          toolName: "read_file",
          input: { path: "nope" },
          output: "Not found",
          failed: true,
        });

        expect(records()).toEqual([
          {
            name: "read_file",
            input: { path: "nope" },
            output: "Not found",
            failed: true,
          },
        ]);
      });

      it("cuts a 10,000-character result to 4,000 and says 6,000 were cut", () => {
        PgAssistant.addToolResult({
          toolName: "read_file",
          input: {},
          output: "x".repeat(10_000),
          failed: false,
        });

        expect(records()[0].output).toBe(
          `${"x".repeat(4_000)} … [6000 characters cut]`
        );
      });

      it("cuts a long input value and keeps the other fields whole", () => {
        PgAssistant.addToolResult({
          toolName: "write_file",
          input: { path: "src/lib.rs", content: "y".repeat(3_000) },
          output: "wrote src/lib.rs",
          failed: false,
        });

        expect(records()[0].input).toEqual({
          path: "src/lib.rs",
          content: `${"y".repeat(1_000)} … [2000 characters cut]`,
        });
      });

      it("replaces an input still over 2,000 characters with a note of its size", () => {
        const input = { lines: Array.from({ length: 1_000 }, () => "abcdef") };

        PgAssistant.addToolResult({
          toolName: "probe",
          input,
          output: "ok",
          failed: false,
        });

        expect(records()[0].input).toEqual({
          omitted: `${JSON.stringify(input).length} characters of input`,
        });
      });

      it("redacts the connection's key from a stored call", () => {
        PgAssistant.connect({ id: "anthropic", apiKey: KEY });

        PgAssistant.addToolResult({
          toolName: "probe",
          input: { token: KEY },
          output: `echoed ${KEY}`,
          failed: false,
        });

        expect(JSON.stringify(PgAssistant.items)).not.toContain(KEY);
        expect(records()[0].output).toBe(`echoed ${REDACTED_KEY}`);
      });

      it("reports a call it cannot store and lets the turn go on", async () => {
        const logger = await import("../../../shared/lib/logger");
        const logged = logger.memoryProvider();
        logger.initLogger({ providers: [logged] });

        expect(() =>
          PgAssistant.addToolResult({
            toolName: "probe",
            input: {},
            // What a broken tool event could carry, against its type
            output: undefined as unknown as string,
            failed: false,
          })
        ).not.toThrow();

        expect(records()).toEqual([]);
        expect(logged.entries).toEqual([
          expect.objectContaining({
            ns: "assistant:store",
            level: "error",
            report: true,
          }),
        ]);
        logger.resetLogger();
      });

      it("writes no record while a cut turn unwinds", () => {
        const turn = new AbortController();
        PgAssistant.beginTurn(turn);
        PgAssistant.stopTurn();

        PgAssistant.addToolResult({
          toolName: "probe",
          input: {},
          output: "late",
          failed: false,
        });

        expect(records()).toEqual([]);
        PgAssistant.endTurn(turn);
      });
    });

    describe("the user's own key", () => {
      const KEY = "sk-test-store-0123456789";
      const openai = {
        id: "openai" as const,
        apiKey: KEY,
        endpoint: { baseUrl: "https://api.example.test/v1", model: "gpt-x" },
      };

      beforeEach(async () => {
        PgAssistant.disconnect();
        sessionStorage.clear();
        localStorage.clear();
        await PgAssistant.loadThread("own-key");
      });

      const errorTexts = () =>
        PgAssistant.items.flatMap((item) =>
          item.kind === "error" ? [item.text] : []
        );

      it("is held in memory and written to no storage", async () => {
        PgAssistant.connect(openai);
        PgAssistant.addUserMessage("hello");
        await settled();

        expect(PgAssistant.connection?.apiKey).toBe(KEY);
        expect(JSON.stringify(storedValues(sessionStorage))).not.toContain(KEY);
        expect(JSON.stringify(storedValues(localStorage))).not.toContain(KEY);
        expect(
          JSON.stringify(await PgChatStorage.read("own-key"))
        ).not.toContain(KEY);
      });

      it("is redacted from a provider error before it is stored", async () => {
        PgAssistant.connect(openai);
        PgAssistant.addError(`401: Incorrect API key provided: ${KEY}. Retry.`);
        await settled();

        expect(JSON.stringify(PgAssistant.items)).not.toContain(KEY);
        expect(JSON.stringify(PgAssistant.items)).toContain(REDACTED_KEY);
        expect(
          JSON.stringify(await PgChatStorage.read("own-key"))
        ).not.toContain(KEY);
      });

      it("is redacted from an error at exactly the minimum length", () => {
        const apiKey = "a".repeat(MIN_REDACTED_KEY_LENGTH);
        PgAssistant.connect({
          id: "openai",
          apiKey,
          endpoint: openai.endpoint,
        });
        PgAssistant.addError(`rejected ${apiKey} here`);

        expect(errorTexts()).toEqual([`rejected ${REDACTED_KEY} here`]);
      });

      it("is left alone in an error when it is one short of the minimum", () => {
        const apiKey = "a".repeat(MIN_REDACTED_KEY_LENGTH - 1);
        PgAssistant.connect({
          id: "openai",
          apiKey,
          endpoint: openai.endpoint,
        });
        PgAssistant.addError(`rejected ${apiKey} here`);

        expect(errorTexts()).toEqual([`rejected ${apiKey} here`]);
      });

      it("is forgotten on disconnect, with what an older build kept", () => {
        PgAssistant.connect(openai);
        sessionStorage.setItem("assistant.connection", JSON.stringify(openai));
        PgAssistant.disconnect();
        expect(PgAssistant.connection).toBeNull();
        expect(sessionStorage.getItem("assistant.connection")).toBeNull();
        expect(PgAssistant.items).toEqual([]);
      });

      it("tells the user to close the tab when disconnecting cannot remove a kept key", async () => {
        PgAssistant.connect(openai);
        PgAssistant.addUserMessage("hello");
        await settled();
        // What a build before HOO-2423 kept for the tab
        sessionStorage.setItem("assistant.connection", JSON.stringify(openai));
        // Neither the removal nor its blanking fallback goes through
        for (const method of ["removeItem", "setItem"] as const) {
          const original = Storage.prototype[method] as (
            ...args: string[]
          ) => void;
          vi.spyOn(Storage.prototype, method).mockImplementation(function (
            this: Storage,
            ...args: string[]
          ) {
            if (this === sessionStorage) throw new Error("blocked");
            original.apply(this, args);
          } as never);
        }

        PgAssistant.disconnect();
        await settled();
        vi.restoreAllMocks();

        expect(PgAssistant.items).toEqual([
          expect.objectContaining({ kind: "notice", text: KEY_NOT_FORGOTTEN }),
        ]);
        // Shown in this tab only: the stored thread keeps its conversation
        expect(
          JSON.stringify(await PgChatStorage.read("own-key"))
        ).not.toContain(KEY_NOT_FORGOTTEN);
      });
    });

    describe("PgAssistant.tune", () => {
      beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
        PgAssistant.disconnect();
        PgAssistant.clear();
      });

      it("changes model and effort and keeps the thread", () => {
        PgAssistant.connect({
          id: "anthropic",
          apiKey: "sk-test",
          settings: { model: "claude-opus-4-8", effort: "medium" },
        });
        PgAssistant.addUserMessage("hello");

        PgAssistant.tune({
          id: "anthropic",
          apiKey: "sk-test",
          settings: { model: "claude-sonnet-5-5", effort: "high" },
        });

        expect(PgAssistant.items).toHaveLength(1);
        expect(PgAssistant.connection?.settings).toEqual({
          model: "claude-sonnet-5-5",
          effort: "high",
        });
      });

      it("remembers the tuned model and effort, without the key", () => {
        PgAssistant.connect({
          id: "anthropic",
          apiKey: "sk-test",
          settings: { model: "claude-opus-4-8", effort: "medium" },
        });

        PgAssistant.tune({
          id: "anthropic",
          apiKey: "sk-test",
          settings: { model: "claude-sonnet-5-5", effort: "high" },
        });

        expect(rememberedChoice()).toEqual({
          provider: "anthropic",
          model: "claude-sonnet-5-5",
          effort: "high",
        });
        expect(sessionStorage.length).toBe(0);
      });

      it("refuses another backend and leaves the connection", () => {
        PgAssistant.connect({ id: "anthropic", apiKey: "sk-test" });

        expect(() =>
          PgAssistant.tune({ id: "openai", apiKey: "sk-test" })
        ).toThrow("tune changes model or effort, not the backend");
        expect(PgAssistant.connection?.id).toBe("anthropic");
      });

      it("refuses another key", () => {
        PgAssistant.connect({ id: "anthropic", apiKey: "sk-test" });

        expect(() =>
          PgAssistant.tune({ id: "anthropic", apiKey: "sk-other" })
        ).toThrow("tune changes model or effort, not the backend");
        expect(PgAssistant.connection?.apiKey).toBe("sk-test");
      });

      it("says beforehand which changes it takes", () => {
        expect(
          PgAssistant.canTune({ id: "anthropic", apiKey: "sk-test" })
        ).toBe(false);
        PgAssistant.connect({ id: "anthropic", apiKey: "sk-test" });

        expect(
          PgAssistant.canTune({ id: "anthropic", apiKey: "sk-test" })
        ).toBe(true);
        expect(
          PgAssistant.canTune({ id: "anthropic", apiKey: "sk-other" })
        ).toBe(false);
        expect(PgAssistant.canTune({ id: "openai", apiKey: "sk-test" })).toBe(
          false
        );
      });

      it("refuses when nothing is connected", () => {
        expect(() =>
          PgAssistant.tune({ id: "anthropic", apiKey: "sk-test" })
        ).toThrow("tune changes model or effort, not the backend");
        expect(PgAssistant.isConnected).toBe(false);
      });
    });
  });
}
