// Test-only fake of devnet for the Kora flow; nothing outside tests imports this

import type { Commitment, Keypair } from "@solana/web3.js";
import { PublicKey, SystemProgram, Transaction } from "@solana/web3.js";

import { BPF_LOADER_UPGRADEABLE_ID } from "@/entities/program";

import type { KoraConnection } from "../flow";
import {
  getProgramDataAddress,
  getRegistryEntryAddress,
  KORA_REGISTRY_PROGRAM_ID,
} from "../instructions";

interface Held {
  owner: PublicKey;
  data: Uint8Array;
}

/** What the loader and the registry do with the instructions of the flow, kept just far enough to read the results back */
export const fakeChainFor = (endpoint: string) => {
  const accounts = new Map<string, Held>();
  /** Every transaction applied, decoded, in order */
  const applied: Transaction[] = [];
  /** The loader instruction variant of each applied instruction, in order (`Write` is 1) */
  const variants: number[] = [];
  let slot = 0;
  /** The block height `getBlockHeight` answers; past 1, every blockhash handed out has expired */
  let blockHeight = 0;
  /** Signatures devnet tells nothing of, as of a transaction lost on its way */
  const unknownSignatures = new Set<string>();
  /** The signature devnet gives each applied transaction, newest last, with the accounts it touched */
  const history: Array<{ signature: string; addresses: string[] }> = [];

  const hold = (address: PublicKey, held: Held) =>
    accounts.set(address.toBase58(), held);
  const heldAt = (address: PublicKey) => accounts.get(address.toBase58());
  const drop = (address: PublicKey) => accounts.delete(address.toBase58());

  const readU32 = (data: Uint8Array, at: number) =>
    new DataView(data.buffer, data.byteOffset).getUint32(at, true);
  const readU64 = (data: Uint8Array, at: number) =>
    Number(new DataView(data.buffer, data.byteOffset).getBigUint64(at, true));

  const programDataHeader = (authority: PublicKey | undefined) => {
    const header = new Uint8Array(45);
    header[0] = 3;
    new DataView(header.buffer).setBigUint64(4, BigInt(slot), true);
    if (authority) {
      header[12] = 1;
      header.set(authority.toBytes(), 13);
    }
    return header;
  };

  const holdProgram = (args: {
    program: PublicKey;
    authority: PublicKey | undefined;
    binary: Uint8Array;
    /** The program data's whole length */
    programDataLen: number;
  }) => {
    const programData = getProgramDataAddress(args.program);
    const data = new Uint8Array(args.programDataLen);
    data.set(programDataHeader(args.authority), 0);
    data.set(args.binary, 45);
    hold(programData, { owner: BPF_LOADER_UPGRADEABLE_ID, data });
    const programAccount = new Uint8Array(36);
    programAccount[0] = 2;
    programAccount.set(programData.toBytes(), 4);
    hold(args.program, {
      owner: BPF_LOADER_UPGRADEABLE_ID,
      data: programAccount,
    });
  };

  const holdEntry = (entry: {
    program: PublicKey;
    owner: PublicKey;
    payer: PublicKey;
  }) => {
    const data = new Uint8Array(65);
    data.set(entry.owner.toBytes(), 0);
    data.set(entry.payer.toBytes(), 32);
    hold(getRegistryEntryAddress(entry.program), {
      owner: KORA_REGISTRY_PROGRAM_ID,
      data,
    });
  };

  const applyLoader = (
    ix: Transaction["instructions"][number],
    payer: PublicKey
  ) => {
    const variant = readU32(ix.data, 0);
    variants.push(variant);
    const key = (i: number) => ix.keys[i].pubkey;
    if (variant === 1) {
      // Write: the buffer's authority is the payer, and both sign
      const buffer = heldAt(key(0));
      if (!buffer) throw new Error("Write to a buffer that does not exist");
      if (!key(1).equals(payer))
        throw new Error("Write authority is not the payer");
      const offset = readU32(ix.data, 4);
      const length = readU64(ix.data, 8);
      buffer.data.set(ix.data.slice(16, 16 + length), 37 + offset);
    } else if (variant === 2) {
      // DeployWithMaxDataLen
      const buffer = heldAt(key(3));
      if (!buffer) throw new Error("Deploy from a buffer that does not exist");
      const maxDataLen = readU64(ix.data, 4);
      holdProgram({
        program: key(2),
        authority: key(7),
        binary: buffer.data.slice(37, 37 + maxDataLen),
        programDataLen: 45 + maxDataLen,
      });
      drop(key(3));
    } else if (variant === 3) {
      // Upgrade
      const buffer = heldAt(key(2));
      const programData = heldAt(key(0));
      if (!buffer || !programData) throw new Error("Upgrade without accounts");
      const binary = buffer.data.slice(37);
      // SIMD-0433: the program data takes the new binary's length
      const resized = new Uint8Array(45 + binary.length);
      resized.set(programData.data.slice(0, 45), 0);
      resized.set(binary, 45);
      programData.data = resized;
      drop(key(2));
    } else if (variant === 5) {
      drop(key(0));
    } else if (variant === 6 || variant === 9) {
      // Devnet has no `ExtendProgramChecked`, and the deployer refuses `ExtendProgram`
      throw new Error("invalid instruction data");
    }
  };

  const applyTransaction = (txBase64: string, payer: PublicKey) => {
    const tx = Transaction.from(Buffer.from(txBase64, "base64"));
    // Throws on a signature that does not verify; the payer's is left empty for the deployer
    tx.serialize({ requireAllSignatures: false });
    if (!tx.feePayer?.equals(payer))
      throw new Error("The payer is not the fee payer");
    slot += 1;
    applied.push(tx);
    history.push({
      signature: `chain-sig-${slot}`,
      addresses: tx.instructions.flatMap((ix) =>
        ix.keys.map((meta) => meta.pubkey.toBase58())
      ),
    });
    for (const ix of tx.instructions) {
      if (ix.programId.equals(SystemProgram.programId)) {
        // CreateAccount: variant 0, lamports, space, owner
        const space = readU64(ix.data, 12);
        hold(ix.keys[1].pubkey, {
          owner: new PublicKey(ix.data.slice(20, 52)),
          data: new Uint8Array(space),
        });
      } else if (ix.programId.equals(BPF_LOADER_UPGRADEABLE_ID)) {
        applyLoader(ix, payer);
      } else if (ix.programId.equals(KORA_REGISTRY_PROGRAM_ID)) {
        holdEntry({
          program: ix.keys[1].pubkey,
          owner: ix.keys[2].pubkey,
          payer: ix.keys[0].pubkey,
        });
      }
    }
  };

  const connection: KoraConnection & { getSlot(): number } = {
    rpcEndpoint: endpoint,
    getSlot: () => slot,
    getAccountInfo: (async (
      address: PublicKey,
      read:
        | { dataSlice?: { offset: number; length: number } }
        | Commitment
        | undefined
    ) => {
      const held = heldAt(address);
      // eslint-disable-next-line unicorn/no-null -- `getAccountInfo` answers `null` for no account
      if (!held) return null;
      const data =
        typeof read === "object" && read.dataSlice
          ? held.data.slice(0, read.dataSlice.length)
          : held.data;
      return {
        owner: held.owner,
        data: Buffer.from(data),
        space: held.data.length,
      };
    }) as unknown as KoraConnection["getAccountInfo"],
    getLatestBlockhash: (async () => ({
      blockhash: new PublicKey(new Uint8Array(32).fill(7)).toBase58(),
      lastValidBlockHeight: 1,
    })) as unknown as KoraConnection["getLatestBlockhash"],
    getMinimumBalanceForRentExemption: async (length: number) => length * 10,
    getSignatureStatuses: (async (signatures: string[]) => ({
      value: signatures.map((signature) =>
        unknownSignatures.has(signature)
          ? // eslint-disable-next-line unicorn/no-null -- the RPC answers `null` for a signature it does not know
            null
          : { confirmationStatus: "confirmed", err: undefined }
      ),
    })) as unknown as KoraConnection["getSignatureStatuses"],
    getBlockHeight: async () => blockHeight,
    getSignaturesForAddress: (async (
      address: PublicKey,
      // eslint-disable-next-line layers/curry-order -- the shape of web3's `getSignaturesForAddress`
      options: { limit: number } | undefined
    ) =>
      history
        .filter((entry) => entry.addresses.includes(address.toBase58()))
        .reverse()
        .slice(0, options?.limit)
        .map(({ signature }) => ({
          signature,
        }))) as unknown as KoraConnection["getSignaturesForAddress"],
  };

  return {
    connection,
    applied,
    variants,
    /** `payer` is who the chain expects as fee payer */
    apply: applyTransaction,
    /** Put a program deployed through Kora on the chain: its authority, its owner in the registry, its program data's length */
    seedDeployed: (args: {
      program: Keypair["publicKey"];
      authority: PublicKey | undefined;
      /** `undefined` seeds no registry entry */
      owner: PublicKey | undefined;
      payer: PublicKey;
      programDataLen: number;
    }) => {
      holdProgram({
        program: args.program,
        authority: args.authority,
        binary: new Uint8Array(0),
        programDataLen: args.programDataLen,
      });
      if (args.owner) {
        holdEntry({
          program: args.program,
          owner: args.owner,
          payer: args.payer,
        });
      }
    },
    /** A program account whose program data is gone, as the loader leaves a closed program */
    seedClosed: (program: PublicKey) => {
      const programAccount = new Uint8Array(36);
      programAccount[0] = 2;
      programAccount.set(getProgramDataAddress(program).toBytes(), 4);
      hold(program, { owner: BPF_LOADER_UPGRADEABLE_ID, data: programAccount });
    },
    /** A loader buffer at `address`: a program's owner, longer than a program account, with a buffer's tag */
    seedBuffer: (address: PublicKey) => {
      const buffer = new Uint8Array(37 + 64);
      buffer[0] = 1;
      hold(address, { owner: BPF_LOADER_UPGRADEABLE_ID, data: buffer });
    },
    has: (address: PublicKey) => accounts.has(address.toBase58()),
    /** The signature devnet gave the last transaction applied */
    getLastSignature: () => history.at(-1)?.signature,
    /** Devnet tells nothing of `signature`, as of a transaction that never reached it */
    forget: (signature: string) => unknownSignatures.add(signature),
    /** Move the block height past every blockhash handed out, so a send devnet does not know has expired */
    expireBlockhashes: () => {
      blockHeight = 2;
    },
    getProgramBinary: (program: PublicKey) =>
      heldAt(getProgramDataAddress(program))?.data.slice(45),
  };
};
