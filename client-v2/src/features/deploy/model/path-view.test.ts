// @vitest-environment node -- keeps the slice's modules on the same environment as their other tests
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  initTelemetry,
  memoryProvider,
  resetTelemetry,
} from "@/shared/lib/telemetry";

import { deployPathPicks } from "./path";
import { pickDeployPathFor } from "./path-view";

describe("client-v2-deploy: Pick events", () => {
  let sent: ReturnType<typeof memoryProvider>;
  beforeEach(() => {
    sent = memoryProvider();
    initTelemetry({ providers: [sent] });
  });
  afterEach(() => {
    resetTelemetry();
    deployPathPicks.set("ws-pick", undefined);
  });

  it("sends deploy_path_picked with own_sol and redeploy false, and keeps the pick", () => {
    pickDeployPathFor("ws-pick")("own_sol", false);

    expect(sent.events).toEqual([
      expect.objectContaining({
        name: "deploy_path_picked",
        params: { path: "own_sol", redeploy: false },
      }),
    ]);
    expect(deployPathPicks.get("ws-pick")).toBe("own_sol");
  });

  it("sends redeploy true for an existing program", () => {
    pickDeployPathFor("ws-pick")("kora", true);

    expect(sent.events).toEqual([
      expect.objectContaining({
        params: { path: "kora", redeploy: true },
      }),
    ]);
  });
});
