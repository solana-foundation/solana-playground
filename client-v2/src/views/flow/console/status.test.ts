// Only a type import: pulling in the real "../state/stage" module (even
// just for its `INITIAL_FLOW_STATE` constant) drags in `../../../utils`
// and, through it, generated globals (`GLOBAL_SETTINGS`) that only exist
// once the app has actually booted -- outside that, in a plain unit test,
// the import throws. `stage.test.ts` sidesteps the same problem by mocking
// "../../../utils" wholesale; this file avoids the runtime import instead
// and inlines the couple of default field values it needs.
import type { FlowState } from "../state/stage";

interface MockBuildOutput {
  PgBuildOutput: { latest: { stderr: string } | null };
}

vi.mock("../../sidebar/assistant/bridge/build-output", () => ({
  PgBuildOutput: { latest: null },
  // A plain passthrough rather than a mock: nothing asserts on its calls.
  stripKnownNoise: (s: string) => s,
}));

import * as buildOutputModule from "../../sidebar/assistant/bridge/build-output";
import { consoleClockOf, describeConsoleStatus, runToStop } from "./status";

// The mocked module, typed as what the factory above returns
const buildOutput = buildOutputModule as unknown as MockBuildOutput;

const DEFAULT_STATE: FlowState = {
  stage: "write",
  build: "upcoming",
  buildSettled: "upcoming",
  deploy: "upcoming",
  interact: "upcoming",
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

const state = (overrides: Partial<FlowState>): FlowState => ({
  stage: overrides.stage ?? DEFAULT_STATE.stage,
  build: overrides.build ?? DEFAULT_STATE.build,
  buildSettled: overrides.buildSettled ?? DEFAULT_STATE.buildSettled,
  deploy: overrides.deploy ?? DEFAULT_STATE.deploy,
  interact: overrides.interact ?? DEFAULT_STATE.interact,
  buildErrorCount: overrides.buildErrorCount ?? DEFAULT_STATE.buildErrorCount,
  buildMs: overrides.buildMs ?? DEFAULT_STATE.buildMs,
  buildStartedAt: overrides.buildStartedAt ?? DEFAULT_STATE.buildStartedAt,
  buildStartedBefore:
    overrides.buildStartedBefore ?? DEFAULT_STATE.buildStartedBefore,
  buildFailure: overrides.buildFailure ?? DEFAULT_STATE.buildFailure,
  deployBeforeRun: overrides.deployBeforeRun ?? DEFAULT_STATE.deployBeforeRun,
  stopped: overrides.stopped ?? DEFAULT_STATE.stopped,
  airdrops: overrides.airdrops ?? DEFAULT_STATE.airdrops,
  hasProgram: overrides.hasProgram ?? DEFAULT_STATE.hasProgram,
  sourceChanged: overrides.sourceChanged ?? DEFAULT_STATE.sourceChanged,
});

describe("describeConsoleStatus", () => {
  beforeEach(() => {
    buildOutput.PgBuildOutput.latest = null;
  });

  it("asks for sign-in, in the normal colour, after a refused build", () => {
    expect(
      describeConsoleStatus(
        state({
          build: "upcoming",
          buildFailure: {
            kind: "signed-out",
            message: "Sign in with GitHub to build.",
          },
        })
      )
    ).toEqual({ text: "Sign in to build", tone: "idle" });
  });

  // HOO-2907: a busy refusal is told in the normal colour, with its wait
  const busy = () =>
    state({
      build: "done",
      buildFailure: {
        kind: "busy",
        message: "You already have a build running.",
        retryAfterSeconds: 15,
        refusedAt: 1000,
      },
    });

  it("says builds are busy and for how long, in the normal colour", () => {
    expect(describeConsoleStatus(busy())).toEqual({
      text: "Build busy · retry in 15 s",
      tone: "idle",
    });
  });

  it("counts a busy wait down from when it was answered", () => {
    expect(describeConsoleStatus(busy(), 4500)).toEqual({
      text: "Build busy · retry in 11 s",
      tone: "idle",
    });
  });

  it("says a build may be tried again once the busy wait has passed", () => {
    expect(describeConsoleStatus(busy(), 15_000)).toEqual({
      text: "Build busy · try again now",
      tone: "idle",
    });
  });

  describe("consoleClockOf", () => {
    it("counts a build from its own start", () => {
      expect(
        consoleClockOf(state({ build: "running", buildStartedAt: 500 }))
      ).toEqual({ isTicking: true, startedAt: 500 });
    });

    it("counts a busy wait from when it was answered", () => {
      expect(consoleClockOf(busy())).toEqual({
        isTicking: true,
        startedAt: 1000,
      });
    });

    it("counts an airdrop after a busy refusal from its own start, not the refusal's", () => {
      expect(
        consoleClockOf(
          state({
            build: "done",
            airdrops: 1,
            buildFailure: busy().buildFailure,
          })
        )
      ).toEqual({ isTicking: true, startedAt: undefined });
    });

    it("counts a deploy after a busy refusal from its own start, not the refusal's", () => {
      expect(
        consoleClockOf(
          state({
            build: "done",
            deploy: "running",
            buildFailure: busy().buildFailure,
          })
        )
      ).toEqual({ isTicking: true, startedAt: undefined });
    });

    it("stops after a stop, though a busy refusal is kept", () => {
      expect(
        consoleClockOf(
          state({
            build: "done",
            stopped: "deploy",
            buildFailure: busy().buildFailure,
          })
        )
      ).toEqual({ isTicking: false });
    });

    it("does not tick with nothing running", () => {
      expect(consoleClockOf(state({ build: "done" }))).toEqual({
        isTicking: false,
      });
    });
  });

  it("is blank before the first build", () => {
    expect(describeConsoleStatus(state({}))).toEqual({
      text: "",
      tone: "idle",
    });
  });

  it("asks for a run before the first one in a project with no program", () => {
    expect(describeConsoleStatus(state({ hasProgram: false }))).toEqual({
      text: "Run the client to see its output here.",
      tone: "idle",
    });
  });

  it("shows building while a build runs", () => {
    expect(describeConsoleStatus(state({ build: "running" }))).toEqual({
      text: "Building…",
      tone: "running",
    });
  });

  // Spec 13: the strip counts the run's seconds
  it("adds the seconds a run has taken", () => {
    expect(describeConsoleStatus(state({ build: "running" }), 12_400)).toEqual({
      text: "Building… \u00b7 12 s",
      tone: "running",
    });
    expect(
      describeConsoleStatus(state({ build: "done", deploy: "running" }), 4_000)
    ).toEqual({ text: "Deploying… \u00b7 4 s", tone: "running" });
  });

  it("counts no seconds once the run is over", () => {
    expect(
      describeConsoleStatus(state({ build: "done", buildMs: 3400 }), 9_000)
    ).toEqual({ text: "Built in 3.4 s", tone: "success" });
  });

  it("shows deploying while a deploy runs, after a build succeeded", () => {
    expect(
      describeConsoleStatus(state({ build: "done", deploy: "running" }))
    ).toEqual({ text: "Deploying…", tone: "running" });
  });

  it("shows airdropping while an airdrop runs, counting its seconds", () => {
    expect(
      describeConsoleStatus(state({ build: "done", airdrops: 1 }), 3_000)
    ).toEqual({ text: "Airdropping… \u00b7 3 s", tone: "running" });
  });

  it("names the deploy while a deploy's own airdrop runs", () => {
    expect(
      describeConsoleStatus(
        state({ build: "done", deploy: "running", airdrops: 1 })
      )
    ).toEqual({ text: "Deploying…", tone: "running" });
  });

  it("goes back to the last result once the airdrop is over", () => {
    expect(
      describeConsoleStatus(
        state({ build: "done", buildMs: 3400, airdrops: 0 })
      )
    ).toEqual({ text: "Built in 3.4 s", tone: "success" });
  });

  it("shows the last build's time and result once it finishes", () => {
    expect(
      describeConsoleStatus(state({ build: "done", buildMs: 3400 }))
    ).toEqual({ text: "Built in 3.4 s", tone: "success" });
  });

  it("falls back to no time when buildMs is unknown", () => {
    expect(
      describeConsoleStatus(state({ build: "done", buildMs: null }))
    ).toEqual({ text: "Built", tone: "success" });
  });

  it("shows the first diagnostic code on a failed build", () => {
    buildOutput.PgBuildOutput.latest = {
      stderr: "error[E0308]: mismatched types\n --> src/lib.rs:11:22",
    };
    expect(describeConsoleStatus(state({ build: "failed" }))).toEqual({
      text: "Build failed \u00b7 E0308",
      tone: "error",
    });
  });

  it("falls back to a bare 'Build failed' without a diagnostic code", () => {
    buildOutput.PgBuildOutput.latest = { stderr: "error: could not compile" };
    expect(describeConsoleStatus(state({ build: "failed" }))).toEqual({
      text: "Build failed",
      tone: "error",
    });
  });

  it("falls back to 'Build failed' with no build output yet", () => {
    expect(describeConsoleStatus(state({ build: "failed" }))).toEqual({
      text: "Build failed",
      tone: "error",
    });
  });

  it("prefers a deploy result over a stale build result", () => {
    expect(
      describeConsoleStatus(
        state({ build: "done", buildMs: 1000, deploy: "done" })
      )
    ).toEqual({ text: "Deployed", tone: "success" });

    expect(
      describeConsoleStatus(
        state({ build: "done", buildMs: 1000, deploy: "failed" })
      )
    ).toEqual({ text: "Deploy failed", tone: "error" });
  });
});

describe("a stopped run", () => {
  it("reads Build stopped, not the result before it", () => {
    expect(
      describeConsoleStatus(
        state({ build: "done", buildSettled: "done", stopped: "build" })
      )
    ).toEqual({ text: "Build stopped", tone: "idle" });
  });

  it("reads Deploy stopped, not the build under it", () => {
    expect(
      describeConsoleStatus(
        state({ build: "done", deploy: "active", stopped: "deploy" })
      )
    ).toEqual({ text: "Deploy stopped", tone: "idle" });
  });
});

describe("runToStop", () => {
  it("is nothing while nothing runs", () => {
    expect(runToStop(state({ build: "done", deploy: "done" }))).toBeNull();
  });

  it("is the build while one runs", () => {
    expect(runToStop(state({ build: "running" }))).toBe("build");
  });

  it("is nothing while a deploy runs", () => {
    expect(runToStop(state({ build: "done", deploy: "running" }))).toBeNull();
  });

  it("is the build while a deploy builds first", () => {
    expect(runToStop(state({ build: "running", deploy: "running" }))).toBe(
      "build"
    );
  });
});
