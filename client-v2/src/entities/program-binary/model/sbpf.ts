import type { Connection } from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";

/**
 * The feature that refuses to deploy or upgrade sBPF v0, v1 and v2 programs
 * (SIMD-0500, `disable_sbpf_v0_v1_v2_deployment`). Devnet, testnet and
 * mainnet-beta activated it in 2026; a local validator may not have.
 */
const DISABLE_OLD_SBPF_DEPLOYMENT = new PublicKey(
  "B8JJXCy5amZyWG9r7EnUYLwzXSXTxG7GZ1qZ1qggo83g"
);

/** The owner of every feature account */
const FEATURE_PROGRAM = new PublicKey(
  "Feature111111111111111111111111111111111111"
);

/** The oldest sBPF version a cluster with the feature active deploys */
const FIRST_DEPLOYABLE_SBPF_VERSION = 3;

/** The newest sBPF version the loader knows; a larger `e_flags`, the legacy `0x20` aside, is no version */
const NEWEST_SBPF_VERSION = 4;

/** The `e_flags` toolchains before `--arch v3` wrote for sBPF v2 (`EF_SBPF_V2`) */
const LEGACY_SBPF_V2_FLAGS = 0x20;

/** `EI_CLASS` of a 64-bit ELF, and the offset of its `e_flags` */
const ELFCLASS64 = 2;
const E_FLAGS_OFFSET = 48;

/** Whether the bytes are a 64-bit little-endian ELF, the only form a program binary takes */
export const isProgramElf = (bytes: Uint8Array): boolean =>
  bytes.length >= E_FLAGS_OFFSET + 4 &&
  bytes[0] === 0x7f &&
  bytes[1] === 0x45 &&
  bytes[2] === 0x4c &&
  bytes[3] === 0x46 &&
  bytes[4] === ELFCLASS64 &&
  bytes[5] === 1;

/**
 * The sBPF version a program binary declares in the ELF header's `e_flags`,
 * which `cargo-build-sbf --arch` sets: 0 to 4, or the legacy `0x20` for v2.
 * `undefined` for bytes that are not a program ELF and for flags no loader
 * version knows, which no version check can judge.
 */
export const sbpfVersionOf = (bytes: Uint8Array): number | undefined => {
  if (!isProgramElf(bytes)) return undefined;
  const flags = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength
  ).getUint32(E_FLAGS_OFFSET, true);
  if (flags === LEGACY_SBPF_V2_FLAGS) return 2;
  return flags <= NEWEST_SBPF_VERSION ? flags : undefined;
};

/** Whether a cluster with SIMD-0500 active refuses to deploy this sBPF version */
export const isOldSbpf = (version: number): boolean =>
  version < FIRST_DEPLOYABLE_SBPF_VERSION;

/**
 * Whether the connection's cluster refuses sBPF v0 to v2 programs: its
 * SIMD-0500 feature account holds an activation slot (bincode
 * `Option<u64>`, `1` then the slot).
 *
 * @throws what the RPC read throws
 */
export const fetchIsOldSbpfRefused = async (
  connection: Pick<Connection, "getAccountInfo">
): Promise<boolean> => {
  const account = await connection.getAccountInfo(DISABLE_OLD_SBPF_DEPLOYMENT);
  return (
    account !== null &&
    account.owner.equals(FEATURE_PROGRAM) &&
    account.data[0] === 1
  );
};

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("entities/program-binary/model/sbpf", () => {
    /** A 64-bit little-endian ELF header whose `e_flags` is `version` */
    const elfOf = (version: number) => {
      const bytes = new Uint8Array(64);
      bytes.set([0x7f, 0x45, 0x4c, 0x46, ELFCLASS64, 1]);
      new DataView(bytes.buffer).setUint32(E_FLAGS_OFFSET, version, true);
      return bytes;
    };

    // Written out, not taken from the module: a typo in its constants must fail here
    /** SIMD-0500's feature id, as agave's feature set and devnet name it */
    const FEATURE_ID = "B8JJXCy5amZyWG9r7EnUYLwzXSXTxG7GZ1qZ1qggo83g";
    /** The feature program, the owner of every feature account */
    const FEATURE_OWNER = "Feature111111111111111111111111111111111111";

    /** Accounts read through `connectionWith`, as base58 */
    let readKeys: string[] = [];

    /** A connection whose feature account read answers `account` */
    const connectionWith = (
      account: { owner: PublicKey; data: Buffer } | null
    ) => ({
      getAccountInfo: async (key: PublicKey) => {
        readKeys.push(key.toBase58());
        return account as Awaited<ReturnType<Connection["getAccountInfo"]>>;
      },
    });

    it("reads the version from e_flags", () => {
      expect(sbpfVersionOf(elfOf(0))).toBe(0);
      expect(sbpfVersionOf(elfOf(3))).toBe(3);
    });

    it("reads the legacy sBPF v2 flag as v2, and no version from unknown flags", () => {
      expect(sbpfVersionOf(elfOf(0x20))).toBe(2);
      expect(sbpfVersionOf(elfOf(4))).toBe(4);
      expect(sbpfVersionOf(elfOf(5))).toBeUndefined();
    });

    it("refuses v0 to v2 and deploys v3 and later", () => {
      expect([0, 1, 2, 3, 4].map(isOldSbpf)).toEqual([
        true,
        true,
        true,
        false,
        false,
      ]);
    });

    it("reads e_flags of bytes that start inside a larger buffer", () => {
      const outer = new Uint8Array(80);
      outer.set(elfOf(3), 16);
      expect(sbpfVersionOf(outer.subarray(16))).toBe(3);
    });

    it("judges no version for bytes that are not a 64-bit ELF", () => {
      expect(sbpfVersionOf(new Uint8Array(10))).toBeUndefined();
      expect(sbpfVersionOf(new Uint8Array(64))).toBeUndefined();
      const elf32 = elfOf(3);
      elf32[4] = 1;
      expect(sbpfVersionOf(elf32)).toBeUndefined();
      const bigEndian = elfOf(3);
      bigEndian[5] = 2;
      expect(isProgramElf(bigEndian)).toBe(false);
    });

    // Devnet's feature account, read 2026-12-15: activated at slot 528,768,000
    it("refuses old sBPF where the feature is active", async () => {
      readKeys = [];
      const data = Buffer.from("AQBchB8AAAAA", "base64");
      expect(
        await fetchIsOldSbpfRefused(
          connectionWith({ owner: new PublicKey(FEATURE_OWNER), data })
        )
      ).toBe(true);
      expect(readKeys).toEqual([FEATURE_ID]);
    });

    it("takes a program ELF only once its header reaches e_flags", () => {
      const header = elfOf(3);
      expect(isProgramElf(header.subarray(0, E_FLAGS_OFFSET + 3))).toBe(false);
      expect(isProgramElf(header.subarray(0, E_FLAGS_OFFSET + 4))).toBe(true);
    });

    it("accepts old sBPF where the feature is missing or still pending", async () => {
      // eslint-disable-next-line unicorn/no-null -- `getAccountInfo` answers `null` for a missing account
      expect(await fetchIsOldSbpfRefused(connectionWith(null))).toBe(false);
      expect(
        await fetchIsOldSbpfRefused(
          connectionWith({
            owner: new PublicKey(FEATURE_OWNER),
            data: Buffer.from([0]),
          })
        )
      ).toBe(false);
    });

    it("accepts old sBPF when the account is not the feature program's", async () => {
      expect(
        await fetchIsOldSbpfRefused(
          connectionWith({
            owner: new PublicKey(FEATURE_ID),
            data: Buffer.from([1]),
          })
        )
      ).toBe(false);
    });
  });
}
