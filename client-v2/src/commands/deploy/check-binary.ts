import type { Connection } from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";

import { PgServerError } from "../../utils/server-error";

/** SIMD-0500's feature: once active, the cluster refuses sBPF v0 to v2 programs */
const DISABLE_OLD_SBPF = new PublicKey(
  "B8JJXCy5amZyWG9r7EnUYLwzXSXTxG7GZ1qZ1qggo83g"
);

/** The `e_flags` toolchains before `--arch v3` wrote for sBPF v2 */
const LEGACY_V2_FLAGS = 0x20;

/** The sBPF version in a program ELF's `e_flags`; `undefined` for bytes that are no ELF */
export const sbpfVersionOf = (bytes: Uint8Array): number | undefined => {
  const isElf =
    bytes.length >= 52 &&
    bytes[0] === 0x7f &&
    bytes[1] === 0x45 &&
    bytes[2] === 0x4c &&
    bytes[3] === 0x46;
  if (!isElf) return undefined;
  const flags = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength
  ).getUint32(48, true);
  return flags === LEGACY_V2_FLAGS ? 2 : flags;
};

/**
 * The binary's sBPF version when the cluster would refuse to deploy it, else
 * `undefined`. The cluster is read only for v0 to v2: a local validator may
 * not have the feature active.
 */
export const refusedSbpfVersionFor =
  (connection: Pick<Connection, "getAccountInfo">) =>
  async (bytes: Uint8Array): Promise<number | undefined> => {
    const version = sbpfVersionOf(bytes);
    if (version === undefined || version >= 3) return undefined;
    const feature = await connection.getAccountInfo(DISABLE_OLD_SBPF);
    // A feature account's data is a bincode `Option<u64>`: 1, then the slot
    return feature?.data[0] === 1 ? version : undefined;
  };

/** The build server's answer when it holds no binary for the build */
export const isNotBuiltError = (error: unknown) =>
  error instanceof PgServerError &&
  error.status === 500 &&
  error.body.trim() === "Program is not built";

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("commands/deploy/check-binary", () => {
    /** An ELF header whose `e_flags` is `flags` */
    const elf = (flags: number) => {
      const bytes = new Uint8Array(64);
      bytes.set([0x7f, 0x45, 0x4c, 0x46]);
      new DataView(bytes.buffer).setUint32(48, flags, true);
      return bytes;
    };

    /** A connection whose feature account holds `data`, or is missing */
    const cluster = (data: number[] | undefined) => {
      const reads: string[] = [];
      return {
        reads,
        getAccountInfo: async (key: PublicKey) => {
          reads.push(key.toBase58());
          // eslint-disable-next-line unicorn/no-null -- `getAccountInfo` answers `null` for a missing account
          return (data ? { data: Buffer.from(data) } : null) as Awaited<
            ReturnType<Connection["getAccountInfo"]>
          >;
        },
      };
    };

    it("reads the version from e_flags, the legacy v2 flag included", () => {
      expect(sbpfVersionOf(elf(0))).toBe(0);
      expect(sbpfVersionOf(elf(LEGACY_V2_FLAGS))).toBe(2);
      expect(sbpfVersionOf(elf(3))).toBe(3);
      expect(sbpfVersionOf(new Uint8Array(100))).toBeUndefined();
    });

    it("refuses v0 to v2 where the feature is active", async () => {
      const active = cluster([1, 0, 92, 132, 31, 0, 0, 0, 0]);
      expect(await refusedSbpfVersionFor(active)(elf(0))).toBe(0);
      expect(await refusedSbpfVersionFor(active)(elf(LEGACY_V2_FLAGS))).toBe(2);
      expect(active.reads).toEqual([
        "B8JJXCy5amZyWG9r7EnUYLwzXSXTxG7GZ1qZ1qggo83g",
        "B8JJXCy5amZyWG9r7EnUYLwzXSXTxG7GZ1qZ1qggo83g",
      ]);
    });

    it("passes v0 where the feature is missing or pending", async () => {
      expect(
        await refusedSbpfVersionFor(cluster(undefined))(elf(0))
      ).toBeUndefined();
      expect(await refusedSbpfVersionFor(cluster([0]))(elf(0))).toBeUndefined();
    });

    it("passes v3 and bytes that are no ELF without reading the cluster", async () => {
      const active = cluster([1]);
      expect(await refusedSbpfVersionFor(active)(elf(3))).toBeUndefined();
      expect(
        await refusedSbpfVersionFor(active)(new Uint8Array(100))
      ).toBeUndefined();
      expect(active.reads).toEqual([]);
    });

    it("tells only the server's own not-built answer", () => {
      const url = "https://server.test/deploy/u";
      const notBuilt = (status: number, body: string) =>
        isNotBuiltError(new PgServerError({ url, status, body }));
      expect(notBuilt(500, "Program is not built\n")).toBe(true);
      expect(notBuilt(404, "Program is not built")).toBe(false);
      expect(notBuilt(500, "Internal error")).toBe(false);
      expect(isNotBuiltError(new Error("Program is not built"))).toBe(false);
    });
  });
}
