import { Component, type JSX, ReactNode } from "react";

import { createLogger, recoverFromStaleChunk } from "@/shared/lib/logger";
import {
  isChunkLoadError,
  STALE_RELEASE_MESSAGE,
} from "@/shared/lib/stale-release";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Callout, CalloutDescription } from "@/shared/ui/callout";
import { Icon } from "@/shared/ui/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

import type { Fn } from "../../utils";
import Fallback from "./Fallback";
import ThrowError from "./ThrowError";

interface Props {
  /** Node to render as children */
  children?: ReactNode | ChildrenError;
  /** Fallback node when there is an error */
  Fallback?: (props: { error: Error }) => JSX.Element;
}

interface State {
  /** Error that was thrown */
  error: Error | null;
  /**
   * The error is a chunk a deploy removed and the page did not reload for it:
   * its Refresh cannot bring the chunk back, a page reload can
   */
  stale?: boolean;
}

/** What a panel may hand the boundary: content, or an error to show */
export type ErrorBoundaryChildren = ReactNode | ChildrenError;

interface ChildrenError {
  /** Error that was thrown */
  error: Error;
  /** Refresh the component (need to change the `children`) */
  refresh: () => Promise<Fn | void>;
}

const log = createLogger("app:panel");

class ErrorBoundary extends Component<Props, State> {
  /** State of the component */
  state: State = { error: this.extractChildrenErrorProp("error") ?? null };

  /** Whether the error from props was used */
  usedErrorProp: boolean = false;

  /**
   * Extract `props.children` error props with proper type support.
   *
   * @param prop children error prop
   * @returns
   */
  extractChildrenErrorProp<P extends keyof ChildrenError>(prop: P) {
    return (this.props as { children?: ChildrenError }).children?.[prop];
  }

  /**
   * Derive the state from the given error.
   *
   * @param error error that was thrown
   * @returns the state
   */
  static getDerivedStateFromError(error: Error): State {
    // Update state so the next render will show the fallback UI.
    return { error };
  }

  /**
   * A view's `lazy` chunk that a deploy removed: its Refresh cannot bring it
   * back, a reload of the page can (HOO-3026). The notice's toast may not
   * show (under `AppLazy` its host is in the failed tree), so the fallback
   * says it too.
   */
  componentDidCatch(error: Error) {
    if (!isChunkLoadError(error)) return;
    const { outcome } = recoverFromStaleChunk(log);
    if (outcome === "notice") this.setState({ stale: true });
  }

  /** Render `fallback` if there is an error, `children` otherwise. */
  render() {
    const error = this.extractChildrenErrorProp("error");
    if (error && !this.usedErrorProp) {
      this.usedErrorProp = true;
      this.setState((s) => ({ ...s, error }));
      return null;
    }

    if (this.state.error && this.state.stale) {
      return (
        <Wrapper>
          <Callout>
            <CalloutDescription>{STALE_RELEASE_MESSAGE}</CalloutDescription>
          </Callout>
          <Button variant="ghost" onClick={() => window.location.reload()}>
            <Icon name="refresh" data-icon="inline-start" />
            Reload page
          </Button>
        </Wrapper>
      );
    }

    if (this.state.error) {
      const FbComponent = this.props.Fallback ?? Fallback;
      const FbElement = <FbComponent error={this.state.error} />;

      // Reset the state (without the error) in order to re-render
      const refresh = () =>
        this.setState((s) => ({ ...s, error: null, stale: false }));

      if (this.props.Fallback) {
        return (
          <Wrapper iconOnly>
            {FbElement}

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Refresh"
                  onClick={refresh}
                >
                  <Icon name="refresh" className="text-error" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Refresh</TooltipContent>
            </Tooltip>
          </Wrapper>
        );
      }

      return (
        <Wrapper>
          {FbElement}

          <Button variant="ghost" onClick={refresh}>
            <Icon name="refresh" data-icon="inline-start" />
            Refresh
          </Button>
        </Wrapper>
      );
    }

    const refresh = this.extractChildrenErrorProp("refresh");
    if (refresh) return <ThrowError refresh={refresh} />;

    // Reset the error prop usage so that we can show the error next time
    this.usedErrorProp = false;

    // An error object never reaches here: the branches above handle it
    return this.props.children as ReactNode;
  }
}

const Wrapper = ({
  iconOnly,
  children,
}: {
  iconOnly?: boolean;
  children: ReactNode;
}) => (
  <div
    className={cn(
      "flex items-center justify-center",
      iconOnly ? "flex-row-reverse gap-1" : "flex-col gap-4"
    )}
  >
    {children}
  </div>
);

export default ErrorBoundary;
