import type { ErrorInfo, ReactNode } from "react";
import { Component } from "react";

import {
  isChunkLoadError,
  isStaleChunkError,
} from "@/shared/lib/stale-release";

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
  /** `stale`: the failure is a chunk of an older release (HOO-3026) */
  status: "ok" | "crashed" | "stale";
}

/**
 * Sends a render error to `panic` and shows `fallback` in place of the tree.
 * A chunk the deploy removed (a `lazy` import of the old release) goes to
 * `recoverFromStaleChunk` and shows `staleFallback`; offline, no release is
 * to blame (`isStaleChunkError`) and `fallback` shows.
 */
export class LoggerErrorBoundary extends Component<Props, State> {
  state: State = { status: "ok" };

  static getDerivedStateFromError(error: unknown): State {
    return { status: isStaleChunkError(error) ? "stale" : "crashed" };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    if (isChunkLoadError(error)) recoverFromStaleChunk(log, { error });
    else log.panic(error, { context: { componentStack: info.componentStack } });
  }

  render() {
    const { status } = this.state;
    if (status === "ok") return this.props.children;
    return status === "stale" && this.props.staleFallback !== undefined
      ? this.props.staleFallback
      : this.props.fallback;
  }
}
