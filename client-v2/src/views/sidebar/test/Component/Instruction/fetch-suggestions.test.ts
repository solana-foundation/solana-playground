// Calls `vi.mock` of its own, so a file of its own rather than an in-source
// block (AGENTS.md, "a module's unit tests live in the module")
import { describe, expect, it, vi } from "vitest";

import { UnservedMethodError } from "@/entities/cluster";
import { unavailableHere } from "@/shared/lib/report-button-failure";

import { fetchSuggestions } from "./fetch-suggestions";

// `report-button-failure` imports the view, which loads the utils barrel
vi.mock("@/utils/view", () => ({ PgView: {} }));

describe("views/sidebar/test/Component/Instruction/fetch-suggestions", () => {
  it("says which RPC to choose when this one does not serve the scan", async () => {
    const error = new UnservedMethodError(
      "getTokenAccountsByOwner",
      new Error("Method not found")
    );

    await expect(fetchSuggestions(() => Promise.reject(error))).rejects.toBe(
      error
    );
    expect(unavailableHere(error)).toBe(
      "choose an RPC that supports `getTokenAccountsByOwner` in Settings"
    );
  });

  it("leaves any other failure unmarked", async () => {
    const error = new Error("fetch failed");

    await expect(fetchSuggestions(() => Promise.reject(error))).rejects.toBe(
      error
    );
    expect(unavailableHere(error)).toBeNull();
  });
});
