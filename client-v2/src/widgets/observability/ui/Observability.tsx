import type { ReactNode } from "react";
import { useState } from "react";

import { LoggerErrorBoundary } from "@/shared/lib/logger";
import { GoogleAnalytics } from "@/shared/lib/telemetry";

import type { ObservabilityConfig } from "../model/init";
import { initObservability } from "../model/init";
import { ConsentBanner } from "./ConsentBanner";

export interface ObservabilityProps extends ObservabilityConfig {
  /** Shown in place of `children` after a render error */
  fallback: ReactNode;
  /** Shown instead of `fallback` when the error is a chunk a deploy removed */
  staleFallback?: ReactNode;
  children: ReactNode;
}

/**
 * Initialises the logger, Sentry and telemetry, then renders `children`
 * under an error boundary. Each vendor does nothing until its id is passed.
 */
export const Observability = ({
  sentry,
  logLevel,
  googleAnalytics,
  fallback,
  staleFallback,
  children,
}: ObservabilityProps) => {
  // A state initialiser runs during the first render, before `children` render,
  // so an error they throw already reaches Sentry; an effect would run after them
  useState(() => initObservability({ sentry, googleAnalytics, logLevel }));

  return (
    <LoggerErrorBoundary fallback={fallback} staleFallback={staleFallback}>
      <GoogleAnalytics measurementId={googleAnalytics.measurementId} />
      {children}
      {googleAnalytics.measurementId && <ConsentBanner />}
    </LoggerErrorBoundary>
  );
};
