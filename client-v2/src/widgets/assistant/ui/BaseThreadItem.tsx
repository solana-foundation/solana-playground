import { RiCheckLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { ChatEvent } from "@solana/ui/chat-event";
import { Message } from "@solana/ui/message";

import { isToolCallRecord } from "@/features/persistence";
import { Markdown } from "@/shared/ds/markdown";

import type { ChatItem } from "../../../views/sidebar/assistant/store";
import type { ApprovalAnswer } from "./BaseApprovalCard";
import { BaseApprovalCard } from "./BaseApprovalCard";
import { Notice } from "./Notice";

/**
 * The moves offered on a finished reply. Each is present only on the reply
 * that offers it; the thread decides which reply that is.
 */
export type ReplyActions = {
  /**
   * Asks the assistant to turn what it just described into a patch, which
   * still arrives as an approval card
   */
  makeChange?: { onClick: () => void };
  /**
   * On an error whose provider refused the key: reopens Connect a model on
   * that backend for the key to be entered again
   */
  changeKey?: () => void;
  /**
   * On the same error, while the deployment serves a hosted model: moves the
   * thread to it, sending nothing
   */
  useHosted?: () => void;
};

/** Under a reply left unfinished: its request failed mid-stream, a switch of backend cut its turn, or a reload cut it short (`PgAssistant.isCutOff`) */
const CUT_OFF = "This reply was cut off.";

/** Sends the last message again, under a stopped or cut-off reply */
const TryAgain = ({ onClick }: { onClick: () => void }) => (
  <Button
    variant="tertiary"
    size="sm"
    className="shrink-0 max-md:h-11"
    onClick={onClick}
  >
    Try again
  </Button>
);

/** One item of the conversation, drawn from props only */
export const BaseThreadItem = ({
  item,
  actions,
  onAnswer,
  onUndo,
  original,
  cutOff = false,
  onRetry,
}: {
  item: ChatItem;
  actions?: ReplyActions;
  onAnswer: (id: string, answer: ApprovalAnswer) => void;
  /** Takes back this item's applied patch; only while it still can be */
  onUndo?: () => void;
  /** The file before this item's patch, when its Undo could not finish */
  original?: string;
  /** The reply's request failed mid-stream, or a reload cut it short */
  cutOff?: boolean;
  /** Sends the last message again; given to the last item only, when it was stopped or cut off */
  onRetry?: () => void;
}) => {
  switch (item.kind) {
    case "user":
      return (
        <Message.Group side="outgoing">
          <Message.Stack>
            <Message.Bubble>
              {/* Alignment and colour say who spoke; a screen reader
                  reading the log needs it said */}
              <span className="sr-only">You: </span>
              {item.text}
            </Message.Bubble>
          </Message.Stack>
        </Message.Group>
      );

    case "assistant":
      // Nothing streamed yet: the thread's working marker stands in
      if (!item.text) return null;
      return (
        <Message.Group variant="plain">
          <Message.Stack className="gap-xs">
            {/* The reply as text on the panel, as a plain run's: not a
                Bubble, whose own prose rules would fight the Markdown's */}
            <div className="w-full min-w-0">
              <span className="sr-only">Assistant: </span>
              <Markdown>{item.text}</Markdown>
            </div>
            {cutOff && (
              <Message.Footer className="h-auto flex-wrap gap-xs whitespace-normal">
                <span className="type-body-sm text-subtle">{CUT_OFF}</span>
                {onRetry && <TryAgain onClick={onRetry} />}
              </Message.Footer>
            )}
            {actions && <ReplyFooter actions={actions} />}
          </Message.Stack>
        </Message.Group>
      );

    case "tool":
      // A stored call is for the model's replay; any marker the tool drew is
      // an item of its own
      // eslint-disable-next-line unicorn/no-null -- a component that renders nothing
      if (isToolCallRecord(item)) return null;
      return (
        // The line starts at the thread's edge, as the old marker did
        <ChatEvent.Root className="justify-start px-0 text-start type-body-sm">
          <RiCheckLine aria-hidden className="text-success" />
          <ChatEvent.Text>{item.label}</ChatEvent.Text>
        </ChatEvent.Root>
      );

    case "error":
      return (
        <Notice
          tone="danger"
          role="alert"
          descriptionClassName="break-words"
          actions={
            (actions?.changeKey || actions?.useHosted || onRetry) && (
              // Spec 08 (state AI-05) offers Open settings and Use hosted model.
              // Settings here can only delete a key; Connect a model is where a
              // key is entered, so Change key opens that (DES-196)
              <>
                {actions?.changeKey && (
                  <Button
                    id="assistant-enter-key"
                    variant="raised"
                    size="sm"
                    onClick={actions.changeKey}
                  >
                    Change key
                  </Button>
                )}
                {actions?.useHosted && (
                  <Button
                    id="assistant-use-hosted"
                    variant={actions.changeKey ? "ghost" : "raised"}
                    size="sm"
                    onClick={actions.useHosted}
                  >
                    Use hosted model
                  </Button>
                )}
                {onRetry && (
                  <Button
                    variant={
                      actions?.changeKey || actions?.useHosted
                        ? "ghost"
                        : "raised"
                    }
                    size="sm"
                    onClick={onRetry}
                  >
                    Try again
                  </Button>
                )}
              </>
            )
          }
        >
          {item.text}
        </Notice>
      );

    case "notice":
      return (
        <Notice
          role="status"
          actions={
            onRetry && (
              <Button variant="raised" size="sm" onClick={onRetry}>
                Try again
              </Button>
            )
          }
        >
          {item.text}
        </Notice>
      );

    case "approval":
      return (
        <BaseApprovalCard
          item={item}
          onAnswer={(answer) => onAnswer(item.id, answer)}
          onUndo={onUndo}
          original={original}
        />
      );
  }
};

const ReplyFooter = ({ actions }: { actions: ReplyActions }) => {
  const { makeChange } = actions;
  if (!makeChange) return null;

  return (
    <Message.Footer className="h-auto flex-wrap gap-xs">
      <Button
        size="sm"
        variant="tertiary"
        title="Ask the assistant to write this change, for you to review"
        onClick={makeChange.onClick}
      >
        Make this change
      </Button>
    </Message.Footer>
  );
};
