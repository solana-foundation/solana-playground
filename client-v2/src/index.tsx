import "./index.css";
// The code fonts `themes/fonts.ts` lists; after index.css, whose webfont @import must lead the built CSS
import "@fontsource/jetbrains-mono/400.css";
import "./themes/jetbrains-mono-symbols.css";
import "./themes/hack.css";
// Evaluated here, before any module that may read `localStorage` while it is
// imported: where the browser blocks site data, that read throws (HOO-3213)
import "./shared/lib/storage-fallback";
import "./themes/geist-mono.css";
// The Solana design system, scoped to the areas that opt in (docs/design-system.md)
import "@fontsource-variable/geist-mono";
import "./app/styles/design-system.css";

import React from "react";
import { createRoot } from "react-dom/client";

import App, { CrashFallback } from "./app";
import { observabilityEnv } from "./shared/config/client-env";
import { createLogger } from "./shared/lib/logger";
import { storageFallback } from "./shared/lib/storage-fallback";
import { installTranslateGuard } from "./shared/lib/translate-guard";
import { Observability } from "./widgets/observability";

// Not reported: a browser setting, not a fault, and the app runs on
if (
  storageFallback.replaced.length > 0 ||
  storageFallback.unreplaced.length > 0
) {
  createLogger("app:storage-fallback").warn(
    "site storage is blocked: nothing this page changes is saved",
    { context: storageFallback }
  );
}

// Before the first render: a translated page must not unmount the app
installTranslateGuard();

const env = observabilityEnv();

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Observability
      sentry={{
        dsn: env.SENTRY_DSN,
        release: env.VERCEL_GIT_COMMIT_SHA,
        environment: env.VERCEL_ENV,
        tracesSampleRate: env.SENTRY_TRACES_SAMPLE_RATE,
      }}
      googleAnalytics={{ measurementId: env.GA_MEASUREMENT_ID }}
      fallback={<CrashFallback />}
      staleFallback={<CrashFallback isStale />}
    >
      <App />
    </Observability>
  </React.StrictMode>
);
