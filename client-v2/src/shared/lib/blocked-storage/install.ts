/**
 * Imported for its effect, first in `index.tsx`, so every module that reads
 * `localStorage` while it is imported finds one it can read (HOO-3213).
 */
import { createLogger } from "@/shared/lib/logger";

import { installStorageFallback } from ".";

const replaced = installStorageFallback(window);
if (replaced.length > 0) {
  // Not reported: a browser setting, not a fault, and the app runs on
  createLogger("shared:blocked-storage").warn(
    "site storage is blocked: settings last only until the page closes",
    { context: { replaced } }
  );
}
