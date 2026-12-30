// A file of its own: `src/commands/` is a runtime module the UI move rule
// never touches, so its tests stay out of the modules (AGENTS.md)
import { describe, expect, it, vi } from "vitest";

// The utils barrel needs build-time globals the unit runner does not define
vi.mock("../../utils", () => ({
  PgWeb3: {
    PublicKey: class {
      constructor(readonly bytes: Uint8Array) {}
    },
  },
}));

import { deploySlotOf, fetchDeploySlotFor } from "./landed";

describe("commands/deploy/landed", () => {
  it("reads the deploy slot after ProgramData's tag", () => {
    const data = new Uint8Array(45);
    const view = new DataView(data.buffer);
    view.setUint32(0, 3, true);
    view.setBigUint64(4, BigInt(312_456_789), true);
    expect(deploySlotOf(data)).toBe(312_456_789);
    // A view into a larger buffer, as web3's account data can be
    const outer = new Uint8Array(64);
    outer.set(data, 7);
    expect(deploySlotOf(outer.subarray(7, 52))).toBe(312_456_789);
    expect(deploySlotOf(new Uint8Array(8))).toBeUndefined();
  });

  it("reads the start of the data account the program account names", async () => {
    const program = new Uint8Array(36);
    program.fill(7, 4);
    const data = new Uint8Array(12);
    new DataView(data.buffer).setBigUint64(4, BigInt(42), true);
    const getAccountInfo = vi
      .fn()
      .mockResolvedValueOnce({ data: program })
      .mockResolvedValueOnce({ data });

    const slot = await fetchDeploySlotFor({ getAccountInfo } as never)(
      "program" as never
    );

    expect(slot).toBe(42);
    expect(getAccountInfo).toHaveBeenLastCalledWith(
      { bytes: new Uint8Array(32).fill(7) },
      { dataSlice: { offset: 0, length: 12 } }
    );
  });
});
