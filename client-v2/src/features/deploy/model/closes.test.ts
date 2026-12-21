import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  initTelemetry,
  memoryProvider,
  resetTelemetry,
} from "@/shared/lib/telemetry";

import { trackClosingWarnedFor } from "./closes";

describe("trackClosingWarnedFor", () => {
  let sent: ReturnType<typeof memoryProvider>;
  beforeEach(() => {
    sent = memoryProvider();
    initTelemetry({ providers: [sent] });
  });
  afterEach(() => resetTelemetry());

  // The session's memory outlives a test, so each test takes ids of its own
  it("sends it again for another program", () => {
    trackClosingWarnedFor("ProgramC");
    trackClosingWarnedFor("ProgramD");

    expect(sent.events).toHaveLength(2);
  });
});
