import { Button } from "@solana/ui/button";
import type { ComponentType, FC, ReactNode } from "react";
import { Component, lazy, useEffect, useRef } from "react";

import {
  StageEmpty,
  StageEmptyActions,
  StageEmptyDescription,
  StageEmptyTitle,
} from "@/shared/ds/stage-empty";
import { useOnline } from "@/shared/lib/hooks/use-online";
import { createLogger, recoverFromStaleChunk } from "@/shared/lib/logger";
import { isChunkLoadError } from "@/shared/lib/stale-release";

import type { Stage } from "../state/stage";
import { STAGE_LABEL } from "../state/stage-label";
import {
  STAGE_ACTION,
  STAGE_BODY,
  STAGE_FOOT,
  STAGE_FRAME,
} from "./stage-layout";

const log = createLogger("flow:stage-load");

/** The stages that load on demand. `Write` is in the first bundle */
type LazyStageName = Exclude<Stage, "write">;

/** A stage's chunk did not arrive, as opposed to the stage's own code failing */
class StageLoadError extends Error {
  constructor(cause: unknown) {
    super("A stage failed to load", { cause });
  }
}

/** Who asked for another load: what it says and reports depends on that */
type Retry = "user" | "network" | "reopen";

/** The load in progress or last finished, and why it was started */
type Attempt = {
  why: Retry | "first";
  failed?: "offline" | "online";
  /** The failure reached the screen, so opening the stage again is a new try */
  isFailureShown?: boolean;
  /** It failed after the router had left the stage; opening it again is a new try */
  isAbandoned?: boolean;
};

/**
 * The stage `StageRouter` shows, `"none"` once it unmounted, and `undefined`
 * where no router reports one (a stage rendered on its own)
 */
let shownStage: Stage | "none" | undefined;

/**
 * Reports the stage the router shows, so that a stage the user left while its
 * code loaded does not reload the page when that load fails (HOO-3026). A
 * stage's own tree cannot say so: a mount that suspends is never committed,
 * so leaving it runs no unmount.
 *
 * @param stage the stage on screen
 */
export const useShownStage = (stage: Stage) => {
  useEffect(() => {
    shownStage = stage;
    return () => {
      shownStage = "none";
    };
  }, [stage]);
};

type BaseStageLoadFailedProps = {
  stage: LazyStageName;
  isOnline: boolean;
  /** Try again was pressed on this visit to the stage, and failed too */
  hasRetried: boolean;
  onRetry: () => void;
  /** What Reload page does; the page's own reload unless a test passes one */
  onReload?: () => void;
};

const bodyFor = (isOnline: boolean, hasRetried: boolean) => {
  if (!isOnline) return "It hasn't loaded yet. Your code is unchanged.";
  if (hasRetried) {
    return "Reload the page to get the latest version. Your code is unchanged.";
  }
  return "Check your connection and try again. Your code is unchanged.";
};

/**
 * A stage whose code did not load, in the stage's own panel so the tabs and
 * the editor stay up. Try again stays while offline because `navigator.onLine`
 * can be wrong. With a network the file may be gone, as a new release removes
 * the old hashed ones, and only a reload recovers from that. Saved code lives in
 * IndexedDB, so a reload keeps it, but offline it would lose the app itself:
 * there is no service worker.
 */
export const BaseStageLoadFailed = ({
  stage,
  isOnline,
  hasRetried,
  onRetry,
  onReload = () => window.location.reload(),
}: BaseStageLoadFailedProps) => {
  const label = STAGE_LABEL[stage];
  return (
    <div data-ds className={STAGE_FRAME}>
      <StageEmpty className={STAGE_BODY}>
        <StageEmptyTitle>
          {isOnline ? `${label} couldn't load` : `${label} needs a connection`}
        </StageEmptyTitle>
        <StageEmptyDescription role="alert">
          {bodyFor(isOnline, hasRetried)}
        </StageEmptyDescription>
        <StageEmptyActions className={STAGE_FOOT}>
          <Button
            data-slot="brand-button"
            size={STAGE_ACTION}
            onClick={onRetry}
          >
            Try again
          </Button>
          {isOnline && (
            <Button variant="tertiary" size={STAGE_ACTION} onClick={onReload}>
              Reload page
            </Button>
          )}
        </StageEmptyActions>
      </StageEmpty>
    </div>
  );
};

type StageLoadFailedProps = {
  stage: LazyStageName;
  hasRetried: boolean;
  /** The load failed offline, whether or not the panel was up to see it */
  hasFailedOffline: boolean;
  onRetry: (why: Exclude<Retry, "reopen">) => void;
};

/**
 * No connection is the usual cause, and it ends by itself, so the stage retries
 * when the network returns and not before.
 */
const StageLoadFailed = ({
  stage,
  hasRetried,
  hasFailedOffline,
  onRetry,
}: StageLoadFailedProps) => {
  const isOnline = useOnline();
  const isAwaitingNetwork = useRef(hasFailedOffline || !isOnline);
  useEffect(() => {
    if (isOnline && isAwaitingNetwork.current) onRetry("network");
    isAwaitingNetwork.current = !isOnline;
  }, [isOnline, onRetry]);

  return (
    <BaseStageLoadFailed
      stage={stage}
      isOnline={isOnline}
      hasRetried={hasRetried}
      onRetry={() => onRetry("user")}
    />
  );
};

type BoundaryProps = {
  stage: LazyStageName;
  hasRetried: () => boolean;
  hasFailedOffline: () => boolean;
  /** Makes the next render of a failed stage load it again */
  reset: (why: Retry) => void;
  onOpen: () => void;
  onFailureShown: () => void;
  children: ReactNode;
};

/**
 * Shows a failed load in place. Any other error goes on to the app's boundary:
 * a stage that loaded and then threw is a bug, not a missing connection.
 */
class StageLoadBoundary extends Component<BoundaryProps, { error?: Error }> {
  override state: { error?: Error } = {};

  static getDerivedStateFromError = (error: Error) => ({ error });

  /**
   * A boundary is new only when the stage is opened: `StrictMode` replays a mount
   * and `Suspense` hides and shows the same instance, both through the unmount
   * and mount methods, which therefore say nothing about leaving.
   */
  constructor(props: BoundaryProps) {
    super(props);
    props.onOpen();
  }

  override componentDidUpdate() {
    if (this.state.error instanceof StageLoadError) this.props.onFailureShown();
  }

  override componentDidMount() {
    this.componentDidUpdate();
  }

  handleRetry = (why: Retry) => {
    this.props.reset(why);
    this.setState({ error: undefined });
  };

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (!(error instanceof StageLoadError)) throw error;
    return (
      <StageLoadFailed
        stage={this.props.stage}
        hasRetried={this.props.hasRetried()}
        hasFailedOffline={this.props.hasFailedOffline()}
        onRetry={this.handleRetry}
      />
    );
  }
}

/**
 * `React.lazy` for a stage, which keeps a chunk that did not arrive from taking
 * down the app. `lazy` remembers a rejection forever, so a retry needs a new one.
 * That happens only once the failure has been committed: replacing it where the
 * import fails would hand React's synchronous re-render of the error a fresh
 * `lazy`, and so a new import, without end.
 *
 * With a network, a chunk that does not arrive most likely went with a new
 * release: the first such failure per stage per page load goes to
 * `recoverFromStaleChunk`, which reloads the page once or asks the user to.
 * Later ones, and the retry a returning network starts (which often fails
 * too, before the route is up, and says nothing about the release), are
 * logged only.
 *
 * @param load the stage's dynamic import
 * @param stage the stage, which names it in the failed state
 * @returns the stage, to render inside a `Suspense`
 */
export const lazyStage = <P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
  stage: LazyStageName
): FC<P> => {
  let current: Attempt = { why: "first" };
  let hasRecovered = false;

  const attemptLoad = () =>
    lazy(() =>
      load().catch((error: unknown) => {
        if (!isChunkLoadError(error)) throw error;
        const isOffline = !navigator.onLine;
        current = { ...current, failed: isOffline ? "offline" : "online" };
        const context = { stage };
        if (shownStage !== undefined && shownStage !== stage) {
          // Nobody waits for this stage any more: a reload would replace what they went to
          current = { ...current, isAbandoned: true };
          log.warn("A stage's code did not load after it was left", {
            context,
          });
        } else if (isOffline || current.why === "network" || hasRecovered) {
          log.warn("A stage's code did not load", { context });
        } else {
          // Online, the file is most likely gone with a new release (HOO-3026).
          // The stage keeps its own copy and Try again: the toast or a reload
          // speaks for the release, and a retry is harmless if it was not one
          hasRecovered = true;
          recoverFromStaleChunk(log, { error, context });
        }
        throw new StageLoadError(error);
      })
    );
  let Panel = attemptLoad();
  const Current = (props: P) => <Panel {...props} />;

  const reset = (why: Retry) => {
    if (!current.failed) return;
    current = { why };
    Panel = attemptLoad();
  };

  const LazyStage: FC<P> = (props) => (
    <StageLoadBoundary
      stage={stage}
      hasRetried={() => current.why === "user"}
      hasFailedOffline={() => current.failed === "offline"}
      reset={reset}
      onOpen={() => {
        if (current.isFailureShown || current.isAbandoned) reset("reopen");
      }}
      onFailureShown={() => {
        current = { ...current, isFailureShown: true };
      }}
    >
      <Current {...props} />
    </StageLoadBoundary>
  );
  return LazyStage;
};
