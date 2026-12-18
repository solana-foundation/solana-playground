import "./index.css";
// The code fonts `themes/fonts.ts` lists; after index.css, whose webfont @import must lead the built CSS
import "@fontsource/jetbrains-mono/400.css";
import "./themes/jetbrains-mono-symbols.css";
import "./themes/hack.css";
// Before any module that reads `localStorage` while it is imported
import "./shared/lib/blocked-storage/install";

import React from "react";
import { createRoot } from "react-dom/client";

import App, { CrashFallback } from "./app";
import { observabilityEnv } from "./shared/config/client-env";
import { installTranslateGuard } from "./shared/lib/translate-guard";
import { Observability } from "./widgets/observability";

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
