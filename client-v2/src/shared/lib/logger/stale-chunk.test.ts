import type { StaleReleaseRecovery } from "@/shared/lib/stale-release";

import type { Log } from "./logger";
import { recoverFromStaleChunk } from "./stale-chunk";

const recover = vi.hoisted(() => vi.fn<() => StaleReleaseRecovery>());
vi.mock("@/shared/lib/stale-release", () => ({
  recoverFromStaleRelease: recover,
}));

/** webpack's `ChunkLoadError`, with the `type` and `request` it sets */
const chunkError = () =>
  Object.assign(
    new Error("Loading chunk 812 failed.\n(missing: /static/js/812.js)"),
    { name: "ChunkLoadError", type: "missing", request: "/static/js/812.js" }
  );

const fakeLog = () => {
  const warn = vi.fn<Log["warn"]>();
  return { log: { warn } as unknown as Log, warn };
};

/** Whether each warning so far asked to be reported */
const reports = (warn: ReturnType<typeof fakeLog>["warn"]) =>
  warn.mock.calls.map(([, options]) => options?.report);

describe("recoverFromStaleChunk", () => {
  beforeEach(() => recover.mockReset());

  it.each<[string, StaleReleaseRecovery]>([
    ["a reload", { outcome: "reload" }],
    ["an offline failure", { outcome: "offline" }],
    [
      "a notice held back for a running build or deploy",
      { outcome: "notice", reason: "run-under-way", first: true },
    ],
    [
      "a notice after a reload the user cancelled",
      { outcome: "notice", reason: "reload-cancelled", first: true },
    ],
  ])("should not report %s", (_, recovery) => {
    recover.mockReturnValue(recovery);
    const { log, warn } = fakeLog();

    expect(recoverFromStaleChunk(log, { error: chunkError() })).toEqual(
      recovery
    );
    expect(reports(warn)).toEqual([false]);
  });

  it("should report the page's first notice only", () => {
    recover
      .mockReturnValueOnce({
        outcome: "notice",
        reason: "reloaded-recently",
        first: true,
      })
      .mockReturnValueOnce({
        outcome: "notice",
        reason: "reloaded-recently",
        first: false,
      });
    const { log, warn } = fakeLog();

    recoverFromStaleChunk(log, { error: chunkError() });
    recoverFromStaleChunk(log, { error: chunkError() });

    expect(reports(warn)).toEqual([true, false]);
  });

  it("should log the error, webpack's type and request, and the caller's context", () => {
    recover.mockReturnValue({ outcome: "reload" });
    const { log, warn } = fakeLog();
    const error = chunkError();

    recoverFromStaleChunk(log, { error, context: { stage: "build" } });

    expect(warn.mock.calls[0][1]?.context).toEqual({
      outcome: "reload",
      error: String(error),
      type: "missing",
      request: "/static/js/812.js",
      stage: "build",
    });
  });

  it("should log an error event's bare message as the error", () => {
    recover.mockReturnValue({ outcome: "reload" });
    const { log, warn } = fakeLog();

    recoverFromStaleChunk(log, {
      error: "Uncaught ChunkLoadError: Loading chunk 812 failed.",
    });

    expect(warn.mock.calls[0][1]?.context).toEqual({
      outcome: "reload",
      error: "Uncaught ChunkLoadError: Loading chunk 812 failed.",
    });
  });
});
