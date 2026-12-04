// A Build or Deploy run's failure: told by the stage when it settled failed,
// by the button's toast otherwise.
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  flow: { build: "done", deploy: "active" } as Record<string, unknown>,
}));

// The real flow store pulls in the whole playground; only its state is read
vi.mock("../state/stage", () => ({
  PgFlow: {
    get state() {
      return mocks.flow;
    },
  },
}));

import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { PgView } from "@/utils/view";

import { toldByStage } from "./stage-failure";

type Stage = "build" | "deploy";

afterEach(() => {
  mocks.flow = { build: "done", deploy: "active" };
  vi.restoreAllMocks();
});

/** Runs the rejection through the stage's catch, then the button's */
const settle = (stage: Stage, status: string) => (error: unknown) => {
  mocks.flow = { build: "done", deploy: "active", [stage]: status };
  const toast = vi.spyOn(PgView, "setToast").mockImplementation(() => "");
  expect(() => toldByStage(stage)(error)).toThrow(error as Error);
  reportButtonFailure(stage)(error);
  return toast;
};

describe("toldByStage", () => {
  it("a build that left its stage failed is not toasted as well", () => {
    expect(settle("build", "failed")(new Error("down"))).not.toHaveBeenCalled();
  });

  it("a deploy that left its stage failed is not toasted as well", () => {
    expect(
      settle("deploy", "failed")(new Error("no SOL"))
    ).not.toHaveBeenCalled();
  });

  // No terminal mounted to run it: the command never started, so the stage
  // still shows the run before it
  it("a run that never started is still toasted", () => {
    expect(
      settle("deploy", "active")(new Error("no terminal"))
    ).toHaveBeenCalledOnce();
  });

  // A sign-in refusal leaves Build where it was; its surface asks to sign in
  it("a build refused for sign-in is not toasted as well", () => {
    mocks.flow = {
      build: "done",
      deploy: "active",
      buildFailure: { kind: "signed-out", message: "Sign in" },
    };
    const toast = vi.spyOn(PgView, "setToast").mockImplementation(() => "");
    const error = new Error("Sign in");
    expect(() => toldByStage("build")(error)).toThrow(error);
    reportButtonFailure("build")(error);
    expect(toast).not.toHaveBeenCalled();
  });

  // A deploy refused for sign-in puts the prompt on Build, not on Deploy
  it("a deploy refused for sign-in is not toasted as well", () => {
    mocks.flow = {
      build: "done",
      deploy: "active",
      buildFailure: { kind: "signed-out", message: "Sign in" },
    };
    const toast = vi.spyOn(PgView, "setToast").mockImplementation(() => "");
    const error = Object.assign(new Error("Sign in"), { reason: "signed-out" });
    expect(() => toldByStage("deploy")(error)).toThrow(error);
    reportButtonFailure("deploy")(error);
    expect(toast).not.toHaveBeenCalled();
  });

  // A deploy whose build was refused as busy shows the wait on Build
  it("a deploy refused as busy is not toasted as well", () => {
    mocks.flow = {
      build: "done",
      deploy: "active",
      buildFailure: {
        kind: "busy",
        message: "Too many builds.",
        retryAfterSeconds: 30,
        refusedAt: 0,
      },
    };
    const toast = vi.spyOn(PgView, "setToast").mockImplementation(() => "");
    const error = Object.assign(new Error("Too many builds."), {
      status: 429,
      retryAfterSeconds: 30,
    });
    expect(() => toldByStage("deploy")(error)).toThrow(error);
    reportButtonFailure("deploy")(error);
    expect(toast).not.toHaveBeenCalled();
  });

  // Build's prompt from earlier says nothing about a deploy that broke now
  it("a deploy failing otherwise under Build's sign-in prompt is toasted", () => {
    mocks.flow = {
      build: "done",
      deploy: "active",
      buildFailure: { kind: "signed-out", message: "Sign in" },
    };
    const toast = vi.spyOn(PgView, "setToast").mockImplementation(() => "");
    const error = new Error("RPC down");
    expect(() => toldByStage("deploy")(error)).toThrow(error);
    reportButtonFailure("deploy")(error);
    expect(toast).toHaveBeenCalledOnce();
  });
});
