import { CirclePlayIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { AsyncButton } from "@/shared/ui/async-button";
import { Button } from "@/shared/ui/button";
import {
  Callout,
  CalloutAction,
  CalloutActions,
  CalloutDescription,
  CalloutTitle,
} from "@/shared/ui/callout";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/shared/ui/empty";
import { Marker, MarkerContent, MarkerIcon } from "@/shared/ui/marker";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@/shared/ui/message-scroller";
import { Spinner } from "@/shared/ui/spinner";

import type { ChatItem } from "../../../views/sidebar/assistant/store";
import {
  THREAD_NOT_SAVED,
  THREAD_REPLACED,
} from "../../../views/sidebar/assistant/store";
import type { SignInOffer } from "../model/sign-in-offer";
import type { ApprovalAnswer } from "./BaseApprovalCard";
import type { ReplyActions } from "./BaseThreadItem";
import { BaseThreadItem } from "./BaseThreadItem";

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
          className="gap-4 px-3 py-4"
        >
          {unsaved && (
            <Callout role="status">
              <CalloutDescription>{THREAD_NOT_SAVED}</CalloutDescription>
            </Callout>
          )}
          {replaced && (
            <Callout role="status">
              <CalloutDescription>{THREAD_REPLACED}</CalloutDescription>
              <CalloutActions>
                <CalloutAction onClick={replaced.onDismiss}>
                  Dismiss
                </CalloutAction>
              </CalloutActions>
            </Callout>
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
            <Callout role="status">
              <CalloutDescription>
                Sign in to keep this conversation on your other devices.
              </CalloutDescription>
              <CalloutActions>
                <CalloutAction
                  disabled={signIn.pending}
                  onClick={signIn.onSignIn}
                >
                  Sign in with GitHub
                </CalloutAction>
              </CalloutActions>
            </Callout>
          )}
          {working && <Thinking />}
        </MessageScrollerContent>
      </MessageScrollerViewport>
      <MessageScrollerButton />
    </MessageScroller>
  </MessageScrollerProvider>
);

const BusyRetry = ({ retry }: { retry: BusyRetryView }) => (
  <Callout variant="warning">
    <CalloutTitle>The model is busy</CalloutTitle>
    <CalloutDescription>
      Trying again in {retry.secondsLeft} s.
    </CalloutDescription>
    <CalloutActions>
      <CalloutAction asChild>
        <AsyncButton
          size="sm"
          disabled={!retry.canTryNow}
          onClick={retry.onTryNow}
          onError={reportButtonFailure("send your message again")}
        >
          Try now
        </AsyncButton>
      </CalloutAction>
      <CalloutAction onClick={retry.onStop}>Stop</CalloutAction>
    </CalloutActions>
  </Callout>
);

/**
 * While `working` (a turn runs and its last item is not a reply with text:
 * before the first text, and while a tool runs after one): "Thinking", then
 * the seconds since the marker appeared. Announced once, by its name: the
 * count is hidden from screen readers, which would otherwise read it every
 * second, and the spinner stands still under reduced motion.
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
    <Marker role="status" aria-label="Assistant is working">
      <MarkerIcon>
        <Spinner
          role="presentation"
          aria-hidden="true"
          className="motion-reduce:animate-none"
        />
      </MarkerIcon>
      <MarkerContent>
        Thinking
        {seconds > 0 && (
          <span aria-hidden="true" className="ml-1.5 tabular-nums">
            {seconds}s
          </span>
        )}
      </MarkerContent>
    </Marker>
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
  /* The kit's padding, gap and balanced wrapping are for a card; the panel
     keeps the prototype's tighter column and lets the copy wrap normally */
  <Empty className="gap-3 p-0 px-4 text-wrap">
    {/* The header's 24rem cap would wrap the display heading early */}
    <EmptyHeader className="max-w-none gap-3">
      <EmptyMedia>
        <CirclePlayIcon
          className="size-10 text-primary drop-shadow-[0_0_18px_color-mix(in_oklch,var(--primary)_40%,transparent)]"
          aria-hidden
        />
      </EmptyMedia>
      {/* Under the panel head, which is the h2; the prototype's display type.
          EmptyTitle is a div, so the h3 inside keeps the heading level */}
      <EmptyTitle className="max-w-[16em] text-[clamp(1.375rem,1.9vw,1.75rem)] leading-[1.12] tracking-[-0.015em] text-foreground">
        <h3>{project ? `Ask about ${project}` : "Ask the assistant"}</h3>
      </EmptyTitle>
      <EmptyDescription className="max-w-[21rem] text-sm leading-normal">
        It reads the open file and the last build error. It proposes changes you
        apply yourself.
      </EmptyDescription>
    </EmptyHeader>
    {/* A row that wraps, as the prototype lays the questions out */}
    <EmptyContent className="max-w-none flex-row flex-wrap justify-center gap-1.5 pt-3.5">
      {suggestions.map((suggestion) => (
        <Button
          key={suggestion}
          variant="outline"
          size="sm"
          className="h-auto rounded-full border-border bg-card px-3 py-1.5 text-[0.8125rem] font-act text-muted-foreground dark:border-border dark:bg-card"
          onClick={() => onSuggestion(suggestion)}
        >
          {suggestion}
        </Button>
      ))}
    </EmptyContent>
  </Empty>
);
