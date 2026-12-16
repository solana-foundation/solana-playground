import { useSyncExternalStore } from "react";

import type { NewProjectEntry } from "./telemetry";
import { newProjectTelemetry } from "./telemetry";

let isShown = false;
const listeners = new Set<() => void>();

const set = (next: boolean) => {
  if (isShown === next) return;
  isShown = next;
  listeners.forEach((cb) => cb());
};

/**
 * Open the New project dialog. Kept here rather than in a widget, so the
 * navigation, Home and `/new` open the one dialog without importing each other
 */
export const openNewProject = (entry: NewProjectEntry) => {
  if (isShown) return;
  set(true);
  newProjectTelemetry.track("new_project_dialog_opened", { entry });
};

export const closeNewProject = () => set(false);

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

/** Whether the New project dialog is open, for rendering */
export const useNewProjectOpen = (): boolean =>
  useSyncExternalStore(subscribe, () => isShown);

if (import.meta.vitest) {
  const { describe, it, expect, beforeEach, afterEach, beforeAll } = import.meta
    .vitest;

  describe("features/new-project/model/dialog", () => {
    let telemetry: typeof import("@/shared/lib/telemetry");
    let sent: ReturnType<typeof telemetry.memoryProvider>;
    beforeAll(async () => {
      telemetry = await import("@/shared/lib/telemetry");
    });
    beforeEach(() => {
      sent = telemetry.memoryProvider();
      telemetry.initTelemetry({ providers: [sent] });
    });
    afterEach(() => {
      closeNewProject();
      telemetry.resetTelemetry();
    });

    it("counts an open once while the dialog stays open", () => {
      openNewProject("new_page");
      openNewProject("new_page");
      expect(sent.events.map((e) => [e.name, e.params])).toEqual([
        ["new_project_dialog_opened", { entry: "new_page" }],
      ]);
    });
  });
}
