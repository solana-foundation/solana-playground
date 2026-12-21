// @vitest-environment node -- web3's address search rejects jsdom's Uint8Array

import {
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_RENT_PUBKEY,
  TransactionInstruction,
} from "@solana/web3.js";

// The layouts below are `kora-deploy`'s at solana-foundation/kora commit
// bd2b3731779ad8854f76486f59f7f326ba71ef7d (`crates/kora-deploy/src/lib.rs`):
// the loader-v3 builders come from `solana-loader-v3-interface`
// (`src/instruction.rs`), `register_ix` from the same file, and the registry
// program from `examples/devnet-deploy-paymaster/registry-program/src/lib.rs`.
// The deployer's `deploy_authority` plugin (`crates/lib/src/plugin/
// plugin_deploy_authority.rs`) requires the buffer keypair's signature on a
// Write, an Upgrade, a Deploy and a buffer Close, and the owner wallet's on an
// Upgrade, so those are marked signers here. No extend is built: since
// SIMD-0433 `Upgrade` resizes the program data itself, the loader no longer
// has `ExtendProgramChecked`, and the plugin refuses plain `ExtendProgram`.

export const BPF_LOADER_UPGRADEABLE_ID = new PublicKey(
  "BPFLoaderUpgradeab1e11111111111111111111111"
);

/** The deploy registry the devnet deployer allowlists (`DEFAULT_REGISTRY_PROGRAM`) */
export const KORA_REGISTRY_PROGRAM_ID = new PublicKey(
  "CPoBCCbvawmR2S6joHjXgfFkh9pGqzSixBe2BaBwbVkx"
);

/** `UpgradeableLoaderState::size_of_buffer_metadata()` */
export const BUFFER_METADATA_LEN = 37;

/** `UpgradeableLoaderState::size_of_program()`: tag (4), program-data address (32) */
export const PROGRAM_ACCOUNT_LEN = 36;

/** `UpgradeableLoaderState::size_of_programdata_metadata()`: tag (4), slot (8), authority option (1 + 32) */
export const PROGRAM_DATA_METADATA_LEN = 45;

/** `UpgradeableLoaderInstruction` variants, in declaration order (bincode: a little-endian `u32`) */
const LOADER_VARIANT = {
  InitializeBuffer: 0,
  Write: 1,
  DeployWithMaxDataLen: 2,
  Upgrade: 3,
  Close: 5,
} as const;

/** The registry program's `IX_REGISTER` */
const REGISTRY_REGISTER = 0;

interface Meta {
  pubkey: PublicKey;
  isSigner: boolean;
  isWritable: boolean;
}

const writable = (pubkey: PublicKey, isSigner: boolean): Meta => ({
  pubkey,
  isSigner,
  isWritable: true,
});

const readonly = (pubkey: PublicKey, isSigner: boolean): Meta => ({
  pubkey,
  isSigner,
  isWritable: false,
});

/** `keys` with the meta of `signer` marked as a signer, as `mark_signer` does */
const withSigner = (signer: PublicKey, keys: Meta[]) =>
  keys.map((meta) =>
    meta.pubkey.equals(signer) ? { ...meta, isSigner: true } : meta
  );

const littleEndian = (size: 4 | 8, value: number) => {
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  if (size === 4) view.setUint32(0, value, true);
  else view.setBigUint64(0, BigInt(value), true);
  return out;
};

/** A bincode `Vec<u8>`: a little-endian `u64` length, then the bytes */
const encodeBytes = (bytes: Uint8Array) => [
  littleEndian(8, bytes.length),
  bytes,
];

/** A bincode-encoded loader instruction: the variant as a little-endian `u32`, then its fields */
const encodeLoaderData = (variant: number, fields: Uint8Array[]) => {
  const parts = [littleEndian(4, variant), ...fields];
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

const loaderInstruction = (keys: Meta[], data: Uint8Array) =>
  new TransactionInstruction({
    programId: BPF_LOADER_UPGRADEABLE_ID,
    keys,
    data: toBuffer(data),
  });

const toBuffer = (data: Uint8Array) =>
  // `TransactionInstruction` types its data as a `Buffer`; a view over the same bytes is one
  Buffer.from(data.buffer, data.byteOffset, data.byteLength);

/** The ProgramData account of `program` */
export const getProgramDataAddress = (program: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [program.toBuffer()],
    BPF_LOADER_UPGRADEABLE_ID
  )[0];

/** The registry entry of `program` (`registry_entry_address`: seed `[program]`) */
export const getRegistryEntryAddress = (program: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [program.toBuffer()],
    KORA_REGISTRY_PROGRAM_ID
  )[0];

/**
 * The registry's `Register` (`register_ix`): the payer, the program keypair
 * and the owner wallet all sign, so it goes in the deploy's transaction and
 * nobody can register the program first.
 */
export const getRegisterInstruction = (accounts: {
  payer: PublicKey;
  program: PublicKey;
  owner: PublicKey;
}) =>
  new TransactionInstruction({
    programId: KORA_REGISTRY_PROGRAM_ID,
    keys: [
      writable(accounts.payer, true),
      readonly(accounts.program, true),
      readonly(accounts.owner, true),
      writable(getRegistryEntryAddress(accounts.program), false),
      readonly(SystemProgram.programId, false),
    ],
    data: Buffer.from([REGISTRY_REGISTER]),
  });

/**
 * Create a buffer for a binary of `programLen` bytes and initialise it
 * (`create_buffer`): the payer pays the rent and is the authority. The buffer
 * keypair signs the transaction through the create.
 */
export const getCreateBufferInstructions = (args: {
  payer: PublicKey;
  buffer: PublicKey;
  /** Rent exemption of {@link BUFFER_METADATA_LEN} + `programLen` bytes */
  lamports: number;
  programLen: number;
}) => [
  SystemProgram.createAccount({
    fromPubkey: args.payer,
    newAccountPubkey: args.buffer,
    lamports: args.lamports,
    space: BUFFER_METADATA_LEN + args.programLen,
    programId: BPF_LOADER_UPGRADEABLE_ID,
  }),
  loaderInstruction(
    [writable(args.buffer, false), readonly(args.payer, false)],
    encodeLoaderData(LOADER_VARIANT.InitializeBuffer, [])
  ),
];

/** One buffer write (`loader_v3::write` with `mark_signer`): the payer is the authority, and the buffer signs too */
export const getWriteInstruction = (args: {
  buffer: PublicKey;
  payer: PublicKey;
  offset: number;
  bytes: Uint8Array;
}) =>
  loaderInstruction(
    withSigner(args.buffer, [
      writable(args.buffer, false),
      readonly(args.payer, true),
    ]),
    encodeLoaderData(LOADER_VARIANT.Write, [
      littleEndian(4, args.offset),
      ...encodeBytes(args.bytes),
    ])
  );

/**
 * Create the program account and deploy it from the buffer
 * (`deploy_with_max_program_len` with `mark_signer`): the payer is the payer
 * and the upgrade authority, and the program keypair and the buffer sign.
 */
export const getDeployInstructions = (args: {
  payer: PublicKey;
  program: PublicKey;
  buffer: PublicKey;
  /** Rent exemption of a 36-byte program account */
  programLamports: number;
  maxDataLen: number;
}) => [
  SystemProgram.createAccount({
    fromPubkey: args.payer,
    newAccountPubkey: args.program,
    lamports: args.programLamports,
    space: PROGRAM_ACCOUNT_LEN,
    programId: BPF_LOADER_UPGRADEABLE_ID,
  }),
  loaderInstruction(
    withSigner(args.buffer, [
      writable(args.payer, true),
      writable(getProgramDataAddress(args.program), false),
      writable(args.program, false),
      writable(args.buffer, false),
      readonly(SYSVAR_RENT_PUBKEY, false),
      readonly(SYSVAR_CLOCK_PUBKEY, false),
      readonly(SystemProgram.programId, false),
      readonly(args.payer, true),
    ]),
    encodeLoaderData(LOADER_VARIANT.DeployWithMaxDataLen, [
      littleEndian(8, args.maxDataLen),
    ])
  ),
];

/**
 * `Upgrade` from the buffer (`loader_v3::upgrade` with `mark_signer`): the
 * payer is the authority and gets the spill, the buffer signs, and the owner
 * wallet is appended as a read-only signer for the plugin's registry check.
 */
export const getUpgradeInstruction = (args: {
  payer: PublicKey;
  program: PublicKey;
  buffer: PublicKey;
  owner: PublicKey;
}) =>
  loaderInstruction(
    [
      ...withSigner(args.buffer, [
        writable(getProgramDataAddress(args.program), false),
        writable(args.program, false),
        writable(args.buffer, false),
        writable(args.payer, false),
        readonly(SYSVAR_RENT_PUBKEY, false),
        readonly(SYSVAR_CLOCK_PUBKEY, false),
        readonly(args.payer, true),
      ]),
      readonly(args.owner, true),
    ],
    encodeLoaderData(LOADER_VARIANT.Upgrade, [])
  );

/**
 * `close_any` of an unfinished buffer back to the payer, who is the authority
 * (the `cleanup_buffer!` of `kora-deploy`: no program account, the buffer signs)
 */
export const getCloseBufferInstruction = (args: {
  buffer: PublicKey;
  payer: PublicKey;
}) =>
  loaderInstruction(
    withSigner(args.buffer, [
      writable(args.buffer, false),
      writable(args.payer, false),
      readonly(args.payer, true),
    ]),
    encodeLoaderData(LOADER_VARIANT.Close, [])
  );

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  // Keys of 32 identical bytes (1 to 4), named for what they play
  const PAYER = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
  const PROGRAM = "8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR";
  const BUFFER = "CktRuQ2mttgRGkXJtyksdKHjUdc2C4TgDzyB98oEzy8";
  const OWNER = "GgBaCs3NCBuZN12kCJgAW63ydqohFkHEdfdEXBPzLHq";
  // The PDAs of PROGRAM, under the loader and under the registry
  const PROGRAM_DATA = "6QqhM6ffwu1gjQ5Da5wqjSFmQZeoh4Gmyb6hAxBUcYAH";
  const ENTRY = "7nkMmeStWK2ksskbcSHohPohYFiG4FX7xeczVrvV2WbF";
  const RENT = "SysvarRent111111111111111111111111111111111";
  const CLOCK = "SysvarC1ock11111111111111111111111111111111";
  const SYSTEM = "11111111111111111111111111111111";

  const key = (address: string) => new PublicKey(address);

  /** `[address, isSigner, isWritable]` per account, in order */
  const accountsOf = (ix: TransactionInstruction) =>
    ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]);

  const hexOf = (ix: TransactionInstruction) =>
    Array.from(ix.data, (b) => b.toString(16).padStart(2, "0")).join("");

  describe("features/deploy/model/kora/instructions", () => {
    describe("registry", () => {
      it("derives the entry address from the program under the registry", () => {
        expect(getRegistryEntryAddress(key(PROGRAM)).toBase58()).toBe(ENTRY);
      });

      it("derives the entry the live registry holds for a deployed program", () => {
        // 7YXC... was deployed through the devnet deployer on 2026-12-02; the
        // account at this address is 65 bytes owned by the registry program
        const probed = key("7YXCuLYZpgJx62muThviyCf5uumMRb2A8rUBP29uKVX");
        expect(getRegistryEntryAddress(probed).toBase58()).toBe(
          "5iQFRqfFJJKZrafMrzghBW4MT8mc8bV9mewsgmszvfho"
        );
      });

      it("builds Register as register_ix does", () => {
        const ix = getRegisterInstruction({
          payer: key(PAYER),
          program: key(PROGRAM),
          owner: key(OWNER),
        });

        expect(ix.programId.toBase58()).toBe(
          "CPoBCCbvawmR2S6joHjXgfFkh9pGqzSixBe2BaBwbVkx"
        );
        expect(accountsOf(ix)).toEqual([
          [PAYER, true, true],
          [PROGRAM, true, false],
          [OWNER, true, false],
          [ENTRY, false, true],
          [SYSTEM, false, false],
        ]);
        expect(hexOf(ix)).toBe("00");
      });
    });

    describe("buffer", () => {
      it("creates the buffer and initialises it with the payer as authority", () => {
        const [create, init] = getCreateBufferInstructions({
          payer: key(PAYER),
          buffer: key(BUFFER),
          lamports: 5_000,
          programLen: 100,
        });

        expect(create?.programId.toBase58()).toBe(SYSTEM);
        expect(accountsOf(create as TransactionInstruction)).toEqual([
          [PAYER, true, true],
          [BUFFER, true, true],
        ]);
        // CreateAccount: variant 0, lamports 5000, space 37 + 100, owner = the loader
        expect(hexOf(create as TransactionInstruction)).toBe(
          "0000000088130000000000008900000000000000" +
            Array.from(BPF_LOADER_UPGRADEABLE_ID.toBytes(), (b) =>
              b.toString(16).padStart(2, "0")
            ).join("")
        );

        expect(init?.programId.equals(BPF_LOADER_UPGRADEABLE_ID)).toBe(true);
        expect(accountsOf(init as TransactionInstruction)).toEqual([
          [BUFFER, false, true],
          [PAYER, false, false],
        ]);
        expect(hexOf(init as TransactionInstruction)).toBe("00000000");
      });

      it("writes a chunk with the buffer as a signer and the payer as authority", () => {
        const ix = getWriteInstruction({
          buffer: key(BUFFER),
          payer: key(PAYER),
          offset: 5,
          bytes: new Uint8Array([1, 2, 3]),
        });

        expect(accountsOf(ix)).toEqual([
          [BUFFER, true, true],
          [PAYER, true, false],
        ]);
        // variant 1, offset 5, a length of 3, the bytes
        expect(hexOf(ix)).toBe("01000000050000000300000000000000010203");
      });

      it("closes the buffer to the payer with the buffer as a signer", () => {
        const ix = getCloseBufferInstruction({
          buffer: key(BUFFER),
          payer: key(PAYER),
        });

        expect(accountsOf(ix)).toEqual([
          [BUFFER, true, true],
          [PAYER, false, true],
          [PAYER, true, false],
        ]);
        expect(hexOf(ix)).toBe("05000000");
      });
    });

    describe("program", () => {
      it("deploys with the buffer marked as a signer", () => {
        const [create, deploy] = getDeployInstructions({
          payer: key(PAYER),
          program: key(PROGRAM),
          buffer: key(BUFFER),
          programLamports: 1_000,
          maxDataLen: 1000,
        });

        expect(accountsOf(create as TransactionInstruction)).toEqual([
          [PAYER, true, true],
          [PROGRAM, true, true],
        ]);
        // CreateAccount: lamports 1000, space 36
        expect(hexOf(create as TransactionInstruction).slice(8, 40)).toBe(
          "e8030000000000002400000000000000"
        );

        expect(accountsOf(deploy as TransactionInstruction)).toEqual([
          [PAYER, true, true],
          [PROGRAM_DATA, false, true],
          [PROGRAM, false, true],
          [BUFFER, true, true],
          [RENT, false, false],
          [CLOCK, false, false],
          [SYSTEM, false, false],
          [PAYER, true, false],
        ]);
        // variant 2, max_data_len 1000
        expect(hexOf(deploy as TransactionInstruction)).toBe(
          "02000000e803000000000000"
        );
      });

      it("upgrades with the buffer and the owner appended as signers", () => {
        const ix = getUpgradeInstruction({
          payer: key(PAYER),
          program: key(PROGRAM),
          buffer: key(BUFFER),
          owner: key(OWNER),
        });

        expect(accountsOf(ix)).toEqual([
          [PROGRAM_DATA, false, true],
          [PROGRAM, false, true],
          [BUFFER, true, true],
          [PAYER, false, true],
          [RENT, false, false],
          [CLOCK, false, false],
          [PAYER, true, false],
          [OWNER, true, false],
        ]);
        expect(hexOf(ix)).toBe("03000000");
      });
    });
  });
}
