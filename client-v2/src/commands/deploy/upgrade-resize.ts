import type { Connection } from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";

/**
 * SIMD-0433's feature: once active, `Upgrade` resizes the program data to the
 * new binary and takes the rent it needs from the buffer, so an upgrade to a
 * larger binary extends nothing first
 */
const SET_PROGRAM_DATA_TO_ELF_LENGTH = new PublicKey(
  "EhisBfVtGvEA8bVCVN5VMaYEaX6iTfoUrmcDi8LY7Kxy"
);

/**
 * Whether the connection's cluster resizes the program data on `Upgrade`
 * (SIMD-0433). Devnet, testnet and mainnet do; a local validator older than
 * the feature does not, and an upgrade there still extends first.
 */
export const canUpgradeResize = async (
  connection: Pick<Connection, "getAccountInfo">
): Promise<boolean> => {
  const feature = await connection.getAccountInfo(
    SET_PROGRAM_DATA_TO_ELF_LENGTH
  );
  // A feature account's data is a bincode `Option<u64>`: 1, then the slot
  return feature?.data[0] === 1;
};

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("commands/deploy/upgrade-resize", () => {
    /** A connection whose feature account holds `data`, or is missing */
    const cluster = (data: number[] | undefined) => ({
      getAccountInfo: async (key: PublicKey) => {
        expect(key.toBase58()).toBe(
          "EhisBfVtGvEA8bVCVN5VMaYEaX6iTfoUrmcDi8LY7Kxy"
        );
        // eslint-disable-next-line unicorn/no-null -- `getAccountInfo` answers `null` for a missing account
        return (data ? { data: Buffer.from(data) } : null) as Awaited<
          ReturnType<Connection["getAccountInfo"]>
        >;
      },
    });

    it("resizes where the feature is active", async () => {
      expect(await canUpgradeResize(cluster([1, 0, 92, 132, 31, 0]))).toBe(
        true
      );
    });

    it("extends where the feature is missing or pending", async () => {
      expect(await canUpgradeResize(cluster(undefined))).toBe(false);
      expect(await canUpgradeResize(cluster([0]))).toBe(false);
    });
  });
}
