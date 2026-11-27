import type { ErrorInfo, ReactNode } from "react";
import { Component } from "react";

import { isChunkLoadError } from "@/shared/lib/stale-release";

import { createLogger } from "./logger";
import { recoverFromStaleChunk } from "./stale-chunk";

const log = createLogger("app:render");

interface Props {
  fallback: ReactNode;
  /** Shown instead of `fallback` when the error is a chunk the deploy removed */
  staleFallback?: ReactNode;
  children: ReactNode;
}

interface State {
  failed: boolean;
  /** Whether the failure is a chunk of an older release (HOO-3026) */
  stale: boolean;
}

/**
 * Sends a render error to `panic` and shows `fallback` in place of the tree.
 * A chunk the deploy removed (a `lazy` import of the old release) goes to
 * `recoverFromStaleChunk` and shows `staleFallback`, or `fallback` when it
 * failed offline and no release is to blame.
 */
export class LoggerErrorBoundary extends Component<Props, State> {
  state = { failed: false, stale: false };

  static getDerivedStateFromError(error: unknown): State {
    return { failed: true, stale: isChunkLoadError(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    if (isChunkLoadError(error)) {
      const { outcome } = recoverFromStaleChunk(log);
      if (outcome === "offline") this.setState({ stale: false });
      return;
    }
    log.panic(error, { context: { componentStack: info.componentStack } });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return this.state.stale && this.props.staleFallback !== undefined
      ? this.props.staleFallback
      : this.props.fallback;
  }
}
