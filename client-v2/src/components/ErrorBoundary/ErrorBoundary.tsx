import { RiRefreshLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Tooltip } from "@solana/ui/tooltip";
import type { JSX, ReactNode } from "react";
import { Component } from "react";

import { createLogger, recoverFromStaleChunk } from "@/shared/lib/logger";
import {
  isChunkLoadError,
  isStaleChunkError,
} from "@/shared/lib/stale-release";
import { StaleReleaseCallout } from "@/widgets/overlays";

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
   * The error is a chunk a deploy removed (`isStaleChunkError`): its Refresh
   * cannot bring the chunk back, a page reload can
   */
  isStale?: boolean;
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
  override state: State = {
    error: this.extractChildrenErrorProp("error") ?? null,
  };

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
    return { error, isStale: isStaleChunkError(error) };
  }

  /**
   * A view's `lazy` chunk that failed goes to `recoverFromStaleChunk`: with a
   * network it reloads the page once or asks the user to (HOO-3026), offline
   * it leaves a breadcrumb. What shows was decided in
   * `getDerivedStateFromError`. An
   * error a panel hands in as `children` was logged by that panel.
   */
  override componentDidCatch(error: Error) {
    if (isChunkLoadError(error)) recoverFromStaleChunk(log, { error });
  }

  /** Render `fallback` if there is an error, `children` otherwise. */
  override render() {
    const error = this.extractChildrenErrorProp("error");
    if (error && !this.usedErrorProp) {
      this.usedErrorProp = true;
      this.setState({ error, isStale: isStaleChunkError(error) });
      return null;
    }

    if (this.state.error && this.state.isStale) return <StaleReleaseCallout />;

    if (this.state.error) {
      const FbComponent = this.props.Fallback ?? Fallback;
      const FbElement = <FbComponent error={this.state.error} />;

      // Reset the state (without the error) in order to re-render
      const refresh = () =>
        this.setState((s) => ({ ...s, error: null, isStale: false }));

      if (this.props.Fallback) {
        return (
          <Wrapper iconOnly>
            {FbElement}

            <Tooltip.Root>
              <Tooltip.Trigger
                render={
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="Refresh"
                    onClick={refresh}
                    icon={<RiRefreshLine aria-hidden className="text-danger" />}
                  />
                }
              />
              <Tooltip.Portal>
                <Tooltip.Positioner>
                  <Tooltip.Popup>Refresh</Tooltip.Popup>
                </Tooltip.Positioner>
              </Tooltip.Portal>
            </Tooltip.Root>
          </Wrapper>
        );
      }

      return (
        <Wrapper>
          {FbElement}

          <Button
            variant="ghost"
            onClick={refresh}
            startIcon={<RiRefreshLine aria-hidden />}
          >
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
    data-ds
    className={`flex items-center justify-center ${
      iconOnly ? "flex-row-reverse gap-1" : "flex-col gap-lg"
    }`}
  >
    {children}
  </div>
);

export default ErrorBoundary;
