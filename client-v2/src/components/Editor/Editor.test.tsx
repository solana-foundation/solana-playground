import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initLogger, memoryProvider, resetLogger } from "@/shared/lib/logger";
import { PgExplorer } from "@/utils";

import { Editor } from "./Editor";

// `utils` reads the settings the build injects, which only exist once the
// app has booted
vi.hoisted(() => {
  vi.stubGlobal("GLOBAL_SETTINGS", { default: {} });
});

// The wasm packages are built separately and absent from a plain checkout
vi.mock("@/utils/package", () => ({ PgPackage: {} }));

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
