import type { ErrorInfo, ReactNode } from "react";
import { Component } from "react";

import {
  isChunkLoadError,
  recoverFromStaleRelease,
} from "@/shared/lib/stale-release";

import { createLogger } from "./logger";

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
 * A chunk the deploy removed (a `lazy` import of the old release) is no bug:
 * it reloads the page once, leaves a warning and shows `staleFallback`.
 */
export class LoggerErrorBoundary extends Component<Props, State> {
  state = { failed: false, stale: false };

  static getDerivedStateFromError(error: unknown): State {
    return { failed: true, stale: isChunkLoadError(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    if (isChunkLoadError(error)) {
      const outcome = recoverFromStaleRelease();
      log.warn("A chunk of an older release is gone", {
        context: { outcome },
      });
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
