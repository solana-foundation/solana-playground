import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SubmitCancelled } from "@/widgets/overlays";

import { ExplorerLimitError } from "../../../../../utils";
import { useLimitRefusal } from "./useLimitRefusal";

// The `utils` barrel loads the whole playground; the guard needs only the
// refusal's class, as `PgExplorer` throws it
vi.mock("../../../../../utils", () => ({
  ExplorerLimitError: class extends Error {
    readonly isPlain = true;
    constructor(readonly limit: unknown, message: string) {
      super(message);
      this.name = "ExplorerLimitError";
    }
  },
}));

const LIMIT = "src/processor.rs is 165 KB. A file can be at most 128 KB.";

// The guard of the explorer dialogs that can hit a limit: Import from GitHub
// or a gist (its URL and its examples), Import files, Import temporary,
// Create project and Rename
describe("useLimitRefusal", () => {
  it("shows a file over the size limit in words and cancels the submit", async () => {
    const { result } = renderHook(() => useLimitRefusal());
    const submit = result.current.guard(async () => {
      throw new ExplorerLimitError({} as never, LIMIT);
    });

    let thrown: unknown;
    await act(async () => {
      await submit().catch((e: unknown) => {
        thrown = e;
      });
    });

    expect(thrown).toBeInstanceOf(SubmitCancelled);
    expect(result.current.limitError).toBe(LIMIT);
  });

  it("passes any other failure on, with no limit shown", async () => {
    const { result } = renderHook(() => useLimitRefusal());
    const failure = new Error("network");
    const submit = result.current.guard(async () => {
      throw failure;
    });

    let thrown: unknown;
    await act(async () => {
      await submit().catch((e: unknown) => {
        thrown = e;
      });
    });

    expect(thrown).toBe(failure);
    expect(result.current.limitError).toBe("");
  });

  // One guard serves the URL field and every example row: a later run starts
  // with no limit shown, so a refusal from an earlier one does not linger
  it("clears a shown limit when the next run starts", async () => {
    const { result } = renderHook(() => useLimitRefusal());
    const refused = result.current.guard(async () => {
      throw new ExplorerLimitError({} as never, LIMIT);
    });
    await act(async () => {
      await refused().catch(() => undefined);
    });

    await act(async () => {
      await result.current.guard(async () => "imported")();
    });

    expect(result.current.limitError).toBe("");
  });
});
