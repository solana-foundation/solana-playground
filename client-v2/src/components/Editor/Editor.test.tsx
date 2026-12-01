import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initLogger, memoryProvider, resetLogger } from "@/shared/lib/logger";

// The utils barrel needs build-time globals the unit runner does not define;
// `Editor` needs only these
vi.mock("../../utils", async () => {
  const { PgCommon } = await vi.importActual<
    typeof import("../../utils/common")
  >("../../utils/common");
  const { PgExplorer } = await vi.importActual<
    typeof import("../../utils/explorer")
  >("../../utils/explorer");
  return { PgCommon, PgExplorer };
});

const { PgExplorer } = await import("../../utils");
const { Editor } = await import("./Editor");

describe("client-v2-logging: A null error is logged", () => {
  let logged: ReturnType<typeof memoryProvider>;

  beforeEach(() => {
    vi.useFakeTimers();
    // The save runs only while the document has focus
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    logged = memoryProvider();
    initLogger({ providers: [logged] });
  });

  afterEach(() => {
    resetLogger();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("names editor:editor when saving the explorer metadata rejects with null", async () => {
    // eslint-disable-next-line unicorn/no-null -- the rejection under test
    vi.spyOn(PgExplorer, "saveMeta").mockRejectedValue(null);
    render(<Editor />);

    // One tick of the save interval `Editor` passes to `setIntervalOnFocus`
    await act(() => vi.advanceTimersByTimeAsync(5000));

    expect(logged.entries).toHaveLength(1);
    const [entry] = logged.entries;
    // The failed save reaches Sentry only because `Editor` asks for a report
    expect(entry).toMatchObject({
      ns: "editor:editor",
      level: "error",
      report: true,
    });
    const { error } = entry;
    expect(error?.message).toBe(
      "editor:editor logged null instead of an Error"
    );
    expect(error?.cause).toBeNull();
  });
});
