vi.mock("../../../utils", () => ({}));

import type { FlowState } from "../state/stage";
import { INITIAL_FLOW_STATE } from "../state/stage";
import { statusOf } from "./Stepper";

const flow = (over: Partial<FlowState>): FlowState => ({
  stage: over.stage ?? INITIAL_FLOW_STATE.stage,
  build: over.build ?? INITIAL_FLOW_STATE.build,
  buildSettled: over.buildSettled ?? INITIAL_FLOW_STATE.buildSettled,
  deploy: over.deploy ?? INITIAL_FLOW_STATE.deploy,
  interact: over.interact ?? INITIAL_FLOW_STATE.interact,
  buildErrorCount: over.buildErrorCount ?? INITIAL_FLOW_STATE.buildErrorCount,
  buildMs: over.buildMs ?? INITIAL_FLOW_STATE.buildMs,
  buildStartedAt: over.buildStartedAt ?? INITIAL_FLOW_STATE.buildStartedAt,
  buildStartedBefore:
    over.buildStartedBefore ?? INITIAL_FLOW_STATE.buildStartedBefore,
  buildFailure: over.buildFailure ?? INITIAL_FLOW_STATE.buildFailure,
  deployBeforeRun: over.deployBeforeRun ?? INITIAL_FLOW_STATE.deployBeforeRun,
  stopped: over.stopped ?? INITIAL_FLOW_STATE.stopped,
  airdrops: over.airdrops ?? INITIAL_FLOW_STATE.airdrops,
  hasProgram: over.hasProgram ?? INITIAL_FLOW_STATE.hasProgram,
  sourceChanged: over.sourceChanged ?? INITIAL_FLOW_STATE.sourceChanged,
});

describe("statusOf, for the write stage", () => {
  it("is active on a fresh project while the learner is on it", () => {
    expect(statusOf(flow({ stage: "write" }), "write")).toBe("active");
  });

  it("is done once a build has been attempted, even while selected", () => {
    const state = flow({ stage: "write", buildStartedAt: 1000 });
    expect(statusOf(state, "write")).toBe("done");
  });

  it("stays done across a failed build, so the connector holds", () => {
    const state = flow({
      stage: "write",
      build: "failed",
      buildStartedAt: 1000,
    });
    expect(statusOf(state, "write")).toBe("done");
  });

  it("is done when the learner has moved on without building yet", () => {
    expect(statusOf(flow({ stage: "build" }), "write")).toBe("done");
  });

  /**
   * After a reload the build is known from the workspace's own record, but
   * `buildStartedAt` belongs to a run this page never saw. Writing is still
   * behind the learner, so the stepper has to say so.
   */
  it("is done for a restored build, which carries no start time", () => {
    const restored: FlowState = {
      stage: "write",
      build: "done",
      buildSettled: "done",
      deploy: "done",
      interact: "active",
      buildErrorCount: 0,
      buildMs: null,
      buildStartedAt: null,
      buildStartedBefore: null,
      buildFailure: null,
      deployBeforeRun: null,
      stopped: null,
      airdrops: 0,
      hasProgram: true,
      sourceChanged: false,
    };
    expect(statusOf(restored, "write")).toBe("done");
  });
});

describe("statusOf, for every other stage", () => {
  it("reports the flow's own status rather than the selection", () => {
    const state = flow({ stage: "write", build: "done", deploy: "running" });
    expect(statusOf(state, "build")).toBe("done");
    expect(statusOf(state, "deploy")).toBe("running");
    expect(statusOf(state, "interact")).toBe("upcoming");
  });
});
