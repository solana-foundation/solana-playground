import { Button } from "@solana/ui/button";
import { Message } from "@solana/ui/message";
import { useEffect, useRef, useState } from "react";

import { AsyncButton } from "@/shared/ds/async-button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/shared/ds/empty";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { LogoLockupMark } from "@/shared/ui/logo";
// TODO(design-system): the DS's Chat Thread follows a sent prompt to the
// top and names its button "Jump to latest"; moving to it changes how the
// thread scrolls, so the scroller stays on the old kit for now
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@/shared/ui/message-scroller";

import { THREAD_REPLACED } from "../../../views/sidebar/assistant/model/thread-replaced";
import type { ChatItem } from "../../../views/sidebar/assistant/store";
import { THREAD_NOT_SAVED } from "../../../views/sidebar/assistant/store";
import type { SignInOffer } from "../model/sign-in-offer";
import type { ApprovalAnswer } from "./BaseApprovalCard";
import type { ReplyActions } from "./BaseThreadItem";
import { BaseThreadItem } from "./BaseThreadItem";
import { Notice } from "./Notice";

/** A message the model turned away for load, counting down to its next send */
export interface BusyRetryView {
  secondsLeft: number;
  /** Off while the server's own wait runs */
  canTryNow: boolean;
  onTryNow: () => Promise<void>;
  onStop: () => void;
}

/**
 * The conversation, drawn from props only.
 *
 * The scroller follows new content while the reader is at the end and stays
 * put once they scroll up by wheel, touch or keys, offering "Scroll to end"
 * instead. The log "Conversation" is the scroller's content. Sending takes
 * the thread back to the end (`FollowOnSend`), so the reply is followed even
 * when the user sent it while scrolled up.
 */
export const BaseThread = ({
  items,
  working,
  unsaved,
  signIn,
  project,
  suggestions,
  onSuggestion,
  actionsFor,
  onAnswer,
  retry,
  undoFor = () => undefined,
  originalFor = () => undefined,
  isCutOff = () => false,
  retryFor = () => undefined,
  replaced,
}: {
  items: readonly ChatItem[];
  /** The turn is running and the last item is not a reply with text: before the first token and while tools run */
  working: boolean;
  /** The open thread could not be read, so nothing typed into it is saved */
  unsaved: boolean;
  /** The line a signed-out thread ends in, or `undefined` when it is not shown */
  signIn: SignInOffer | undefined;
  /** The open project's name, or `null` when there is none */
  project: string | null;
  suggestions: readonly string[];
  onSuggestion: (text: string) => void;
  /** The moves offered on a reply, for the one reply that offers them */
  actionsFor: (id: string) => ReplyActions | undefined;
  onAnswer: (id: string, answer: ApprovalAnswer) => void;
  /** Spec 08's AI-03, under the message that waits; never a stored item */
  retry?: BusyRetryView;
  /** Takes back the patch of the card `id`, or `undefined` when it no longer can */
  undoFor?: (id: string) => (() => void) | undefined;
  /** The file before the patch of the card `id`, when its Undo could not finish */
  originalFor?: (id: string) => string | undefined;
  /** Whether a reply was cut off mid-stream */
  isCutOff?: (item: ChatItem) => boolean;
  /** Sends the last message again from the item `id`, or `undefined` where Try again is not offered */
  retryFor?: (id: string) => (() => void) | undefined;
  /** Sync replaced the conversation this device held, or `undefined` when there is nothing to say; never a stored item */
  replaced?: { onDismiss: () => void };
}) => (
  <MessageScrollerProvider autoScroll>
    <FollowOnSend items={items} working={working} />
    <MessageScroller className="flex-1">
      <MessageScrollerViewport>
        <MessageScrollerContent
          aria-label="Conversation"
          className="gap-lg px-md py-lg"
        >
          {unsaved && <Notice role="status">{THREAD_NOT_SAVED}</Notice>}
          {replaced && (
            <Notice
              role="status"
              actions={
                <Button variant="ghost" size="sm" onClick={replaced.onDismiss}>
                  Dismiss
                </Button>
              }
            >
              {THREAD_REPLACED}
            </Notice>
          )}
          {items.length === 0 ? (
            <EmptyThread
              project={project}
              suggestions={suggestions}
              onSuggestion={onSuggestion}
            />
          ) : (
            items.map((item) => (
              <MessageScrollerItem key={item.id} messageId={item.id}>
                <BaseThreadItem
                  item={item}
                  actions={actionsFor(item.id)}
                  onAnswer={onAnswer}
                  onUndo={undoFor(item.id)}
                  original={originalFor(item.id)}
                  cutOff={isCutOff(item)}
                  onRetry={retryFor(item.id)}
                />
              </MessageScrollerItem>
            ))
          )}
          {retry && <BusyRetry retry={retry} />}
          {signIn && (
            <Notice
              role="status"
              actions={
                <Button
                  variant="raised"
                  size="sm"
                  disabled={signIn.pending}
                  onClick={signIn.onSignIn}
                >
                  Sign in with GitHub
                </Button>
              }
            >
              Sign in to keep this conversation on your other devices.
            </Notice>
          )}
          {working && <Thinking />}
        </MessageScrollerContent>
      </MessageScrollerViewport>
      <MessageScrollerButton />
    </MessageScroller>
  </MessageScrollerProvider>
);

const BusyRetry = ({ retry }: { retry: BusyRetryView }) => (
  <Notice
    tone="warning"
    role="alert"
    title="The model is busy"
    actions={
      <>
        <AsyncButton
          variant="raised"
          size="sm"
          disabled={!retry.canTryNow}
          onClick={retry.onTryNow}
          onError={reportButtonFailure("send your message again")}
        >
          Try now
        </AsyncButton>
        <Button variant="ghost" size="sm" onClick={retry.onStop}>
          Stop
        </Button>
      </>
    }
  >
    Trying again in {retry.secondsLeft} s.
  </Notice>
);

/**
 * While `working` (a turn runs and its last item is not a reply with text:
 * before the first text, and while a tool runs after one): "Thinking", then
 * the seconds since the marker appeared. Announced once, by its name: the
 * count is hidden from screen readers, which would otherwise read it every
 * second. The DS's thinking mark holds still under reduced motion.
 */
const Thinking = () => {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = setInterval(
      () => setSeconds(Math.floor((Date.now() - start) / 1000)),
      1000
    );
    return () => clearInterval(timer);
  }, []);

  return (
    <Message.Thinking role="status" aria-label="Assistant is working">
      Thinking
      {seconds > 0 && (
        <span aria-hidden="true" className="ms-2xs">
          {seconds}s
        </span>
      )}
    </Message.Thinking>
  );
};

/**
 * Scrolls to the end when the user sends: a new last user message that comes
 * with a turn starting (`working`, set in the same tick by `useTurn`'s send).
 * Without it a reader who had scrolled up stayed in free scrolling and the
 * reply streamed off-screen; `scrollToEnd` under `autoScroll` turns following
 * back on. A user message that arrives with no turn here, folded in from
 * another device or in another thread, leaves the reader where they are.
 */
const FollowOnSend = ({
  items,
  working,
}: {
  items: readonly ChatItem[];
  working: boolean;
}) => {
  const { scrollToEnd } = useMessageScroller();
  const lastSent = items.findLast((item) => item.kind === "user")?.id;
  const seen = useRef(lastSent);
  useEffect(() => {
    if (lastSent === seen.current) return;
    seen.current = lastSent;
    if (lastSent && working) scrollToEnd({ behavior: "auto" });
  }, [lastSent, working, scrollToEnd]);
  // eslint-disable-next-line unicorn/no-null -- a component that renders nothing returns `null`
  return null;
};

const EmptyThread = ({
  project,
  suggestions,
  onSuggestion,
}: {
  project: string | null;
  suggestions: readonly string[];
  onSuggestion: (text: string) => void;
}) => (
  <Empty className="gap-md p-0 px-lg text-wrap">
    <EmptyHeader className="max-w-none gap-md">
      <EmptyMedia>
        <LogoLockupMark aria-hidden className="w-14 text-strong" />
      </EmptyMedia>
      {/* Under the panel head, which is the h2. EmptyTitle is a div, so the
          h3 inside keeps the heading level */}
      <EmptyTitle className="max-w-[16em] type-heading-xl">
        <h3>{project ? `Ask about ${project}` : "Ask the assistant"}</h3>
      </EmptyTitle>
      <EmptyDescription className="max-w-[21rem]">
        It reads the open file and the last build error. It proposes changes you
        apply yourself.
      </EmptyDescription>
    </EmptyHeader>
    {/* A row that wraps, as the prototype lays the questions out */}
    <EmptyContent className="max-w-none pt-sm">
      <div className="flex flex-wrap justify-center gap-xs">
        {suggestions.map((suggestion) => (
          <Button
            key={suggestion}
            variant="secondary"
            size="sm"
            onClick={() => onSuggestion(suggestion)}
          >
            {suggestion}
          </Button>
        ))}
      </div>
    </EmptyContent>
  </Empty>
);
