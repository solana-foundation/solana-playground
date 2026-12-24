import { Badge } from "@solana/ui/badge";
import { Button } from "@solana/ui/button";
import { useMemo } from "react";

import { CopyButton } from "@/shared/ds/copy-button";
import {
  Diff,
  DiffContent,
  DiffFooter,
  DiffHeader,
  DiffLine,
  DiffStat,
  DiffTitle,
} from "@/shared/ds/diff";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import {
  diffLines,
  summarizeDiff,
} from "../../../views/sidebar/assistant/diff";
import type {
  ApprovalStatus,
  ChatItem,
  PatchApproval,
} from "../../../views/sidebar/assistant/store";

export type ApprovalItem = Extract<ChatItem, { kind: "approval" }>;

/** How the user answered a card; the store takes it as `allowed` */
export type ApprovalAnswer = "allow" | "deny";

const STATUS_LABEL: Record<ApprovalStatus, string> = {
  pending: "Proposed",
  allowed: "Applied",
  denied: "Declined",
  unanswered: "Not answered",
  failed: "Failed",
};

/** A patch's words for the same statuses (Spec 04): it is discarded, not declined */
const PATCH_STATUS_LABEL: Record<ApprovalStatus, string> = {
  ...STATUS_LABEL,
  denied: "Discarded",
  unanswered: "Not applied",
};

/** What a card no longer pending says when the tool reported no outcome of its own */
const OUTCOME: Record<Exclude<ApprovalStatus, "pending">, string> = {
  allowed: "Done",
  denied: "Not applied",
  unanswered: "Not applied: the session ended before you answered",
  failed: "Failed",
};

/**
 * An undo that did not finish is a warning, a tool that failed an error, a
 * patch still applied a success
 */
const outcomeTone = ({
  status,
  undone,
  stranded,
}: {
  status: ApprovalStatus;
  undone: boolean;
  stranded: boolean;
}) => {
  if (stranded) return "text-warning";
  if (status === "failed") return "text-danger";
  if (status === "allowed" && !undone) return "text-success";
  return "text-subtle";
};

/** The badge's look by status: the open question in the brand's colour */
const badgeLook = ({
  status,
  undone,
}: {
  status: ApprovalStatus;
  undone: boolean;
}) => {
  if (status === "pending") return { color: "purple" } as const;
  if (status === "failed") return { tone: "danger" } as const;
  if (status === "allowed" && !undone) return { tone: "success" } as const;
  return { tone: "neutral" } as const;
};

// The answers sit in one row of thumb-sized targets on a phone, where the
// card is most likely to end up half under the keyboard
const ANSWER = "max-md:h-11";

// A question is read whole, so it wraps instead of truncating
const QUESTION_TITLE = "type-body-sm whitespace-normal text-strong";

/** The card's title: the command's question, else the file or command name */
const cardTitle = (request: ApprovalItem["request"]) => {
  if (request.type === "patch") return { text: request.path };
  if (request.question) {
    return { text: request.question, className: QUESTION_TITLE };
  }
  if (request.type === "tool") return { text: `wants to call ${request.tool}` };
  return { text: `wants to run ${request.name}` };
};

/** What a command or an MCP tool call runs: its name and an MCP call's arguments */
const CommandBody = ({
  request,
}: {
  request: Exclude<ApprovalItem["request"], PatchApproval>;
}) => (
  // A pre holds phrasing content only, so its lines are block spans
  <span className="block px-md">
    {request.type === "tool" ? (
      <>
        {/* No "$": an MCP call is not a terminal command */}
        <code className="block text-warning [overflow-wrap:anywhere] whitespace-normal">
          {request.tool}
        </code>
        <code
          data-tool-input
          className="block pt-2xs text-strong [overflow-wrap:anywhere] whitespace-pre-wrap"
        >
          {request.input}
        </code>
      </>
    ) : (
      <code className="block text-warning">$ {request.name}</code>
    )}
  </span>
);

/**
 * A change or a command the assistant wants to make, with the user's answer.
 *
 * Draws only: `onAnswer` is called with the user's answer, and whether a card
 * is still open to an answer is its `status`, which the store owns. An
 * applied patch offers Undo patch only when the caller passes `onUndo`, which
 * it does while the patch can still be taken back.
 */
export const BaseApprovalCard = ({
  item,
  onAnswer,
  onUndo,
  original,
}: {
  item: ApprovalItem;
  onAnswer: (answer: ApprovalAnswer) => void;
  onUndo?: () => void;
  /** The file before the patch, offered to copy when Undo could not finish */
  original?: string;
}) => {
  const { request, status } = item;
  const pending = status === "pending";
  const patch = request.type === "patch";
  const undone = item.undo === "done";
  const stranded = item.undo === "stranded";

  // A patch is discarded, a command declined (Spec 04)
  const labels = patch ? PATCH_STATUS_LABEL : STATUS_LABEL;
  const title = cardTitle(request);

  return (
    <Diff data-status={status} className={pending ? "border-brand" : ""}>
      <DiffHeader>
        <DiffTitle className={title.className}>{title.text}</DiffTitle>
        {patch ? <PatchStat request={request} /> : <span className="ms-auto" />}
        <Badge {...badgeLook({ status, undone })}>
          {undone ? "Undone" : labels[status]}
        </Badge>
      </DiffHeader>

      <DiffContent className="max-h-[min(15rem,40dvh)] overflow-auto">
        {patch ? (
          <PatchLines request={request} />
        ) : (
          <CommandBody request={request} />
        )}
      </DiffContent>

      {/* Outside the scroll: long arguments must not push where they go, and
          whether credentials go with them, out of view of Allow (A7) */}
      {request.type !== "patch" && (
        <p className="px-md pt-2xs pb-xs type-body-xs text-subtle [overflow-wrap:anywhere]">
          {request.effect}
        </p>
      )}

      <DiffFooter>
        {pending ? (
          <>
            <Button
              variant="primary"
              size="sm"
              className={`flex-1 ${ANSWER}`}
              onClick={() => onAnswer("allow")}
            >
              {patch ? "Apply" : "Allow"}
            </Button>
            <Button
              variant="tertiary"
              size="sm"
              className={ANSWER}
              onClick={() => onAnswer("deny")}
            >
              {patch ? "Discard" : "Deny"}
            </Button>
          </>
        ) : (
          <>
            <span
              className={`type-body-xs ${outcomeTone({
                status,
                undone,
                stranded,
              })}`}
            >
              {item.outcome ?? OUTCOME[status]}
            </span>
            {original !== undefined && (
              <CopyButton
                value={original}
                label="Copy the original"
                size="sm"
                className="ms-auto max-md:size-11"
                onError={reportButtonFailure("copy the original")}
              />
            )}
            {onUndo && (
              <Button
                variant="tertiary"
                size="sm"
                className={`max-md:min-w-11 ${
                  original === undefined ? "ms-auto" : ""
                } ${ANSWER}`}
                onClick={onUndo}
              >
                Undo patch
              </Button>
            )}
          </>
        )}
      </DiffFooter>
    </Diff>
  );
};

const PatchStat = ({ request }: { request: PatchApproval }) => {
  const { added, removed } = useMemo(
    () => summarizeDiff(diffLines(request.before, request.after)),
    [request.before, request.after]
  );
  return <DiffStat added={added} removed={removed} />;
};

const PatchLines = ({ request }: { request: PatchApproval }) => {
  const lines = useMemo(
    () => diffLines(request.before, request.after),
    [request.before, request.after]
  );
  return (
    <>
      {lines.map((line, i) => (
        <DiffLine key={i} variant={line.kind}>
          {line.text || " "}
        </DiffLine>
      ))}
    </>
  );
};
