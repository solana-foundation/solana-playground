// @vitest-environment node -- web3's public keys reject jsdom's Uint8Array

import type { Connection } from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";

import {
  BPF_LOADER_UPGRADEABLE_ID,
  PROGRAM_ACCOUNT_LEN,
  PROGRAM_DATA_METADATA_LEN,
} from "@/entities/bpf-loader";
import { createLogger } from "@/shared/lib/logger";

import { READ_LIMIT_MS, withinFor } from "./bounded";

const log = createLogger("deploy:program-state");

const within = withinFor(READ_LIMIT_MS);

/**
 * What devnet holds for a program id.
 *
 * - `absent`: no account, so a deploy is a first one.
 * - `closed`: the program account is still there, owned by the upgradeable
 *   loader, but its program-data account is gone. The loader's `Close` of a
 *   program account empties the program-data account and leaves the program
 *   account as it was (Agave `programs/bpf_loader/src/lib.rs`,
 *   `UpgradeableLoaderInstruction::Close` on a `ProgramData` account), so the
 *   id cannot be created again and cannot be deployed to.
 * - `foreign`: the id holds an account that is no upgradeable program (another
 *   owner, a buffer, or program data that does not read as such), so nothing
 *   deploys to it.
 * - `deployed`: an upgradeable program. `authority` is its upgrade authority,
 *   `undefined` only for an immutable program; `programDataLen` is the length
 *   of its program-data account.
 */
export type ProgramState =
  | { kind: "absent" }
  | { kind: "closed" }
  | { kind: "foreign" }
  | {
      kind: "deployed";
      authority: PublicKey | undefined;
      programDataLen: number;
    };

/** `UpgradeableLoaderState` tags, the first u32 of a loader v3 account */
const PROGRAM_TAG = 2;
const PROGRAM_DATA_TAG = 3;

const readTag = (data: Uint8Array) =>
  new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(
    0,
    true
  );

/** Where the authority option's flag sits in the program-data header */
const AUTHORITY_FLAG_AT = 12;

/** What `fetchProgramState` needs of a connection */
export type ProgramStateConnection = Pick<Connection, "getAccountInfo">;

/**
 * The full length of a program-data account: the RPC reports it as `space`
 * beside a sliced read (web3.js keeps the field without typing it), and a read
 * of the whole account is the fallback, the slow path for a large program.
 */
const fetchProgramDataLenWith =
  (connection: ProgramStateConnection) =>
  async (
    programData: PublicKey,
    sliced: { data: Uint8Array } & Record<string, unknown>
  ) => {
    const space = sliced.space;
    if (typeof space === "number" && space >= sliced.data.length) return space;
    log.info("The RPC sent no `space`; reading the whole program data");
    const whole = await within(connection.getAccountInfo(programData));
    return whole?.data.length;
  };

/**
 * Read what devnet holds for `program`.
 *
 * @throws the RPC's error, or one of its own once a read takes {@link READ_LIMIT_MS}, never answering a state it did
 * not read
 */
export const fetchProgramStateWith =
  (connection: ProgramStateConnection) =>
  async (program: PublicKey): Promise<ProgramState> => {
    const account = await within(connection.getAccountInfo(program));
    if (!account) return { kind: "absent" };

    const isProgram =
      account.owner.equals(BPF_LOADER_UPGRADEABLE_ID) &&
      account.data.length >= PROGRAM_ACCOUNT_LEN &&
      readTag(account.data) === PROGRAM_TAG;
    if (!isProgram) return { kind: "foreign" };

    const programData = new PublicKey(
      account.data.slice(4, PROGRAM_ACCOUNT_LEN)
    );
    const header = await within(
      connection.getAccountInfo(programData, {
        dataSlice: { offset: 0, length: PROGRAM_DATA_METADATA_LEN },
      })
    );
    if (!header) return { kind: "closed" };

    const isProgramData =
      header.owner.equals(BPF_LOADER_UPGRADEABLE_ID) &&
      header.data.length >= PROGRAM_DATA_METADATA_LEN &&
      readTag(header.data) === PROGRAM_DATA_TAG;
    if (!isProgramData) return { kind: "foreign" };

    const programDataLen = await fetchProgramDataLenWith(connection)(
      programData,
      header
    );
    // The program data went between the two reads
    if (programDataLen === undefined) return { kind: "closed" };
    const hasAuthority = header.data[AUTHORITY_FLAG_AT] === 1;
    return {
      kind: "deployed",
      authority: hasAuthority
        ? new PublicKey(header.data.slice(13, PROGRAM_DATA_METADATA_LEN))
        : undefined,
      programDataLen,
    };
  };

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  const PAYER = new PublicKey("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");
  const WALLET = new PublicKey("GgBaCs3NCBuZN12kCJgAW63ydqohFkHEdfdEXBPzLHq");

  describe("features/deploy/model/program-state", () => {
    const LOADER = BPF_LOADER_UPGRADEABLE_ID;
    const PROGRAM = new PublicKey(
      "8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR"
    );
    const PROGRAM_DATA = new PublicKey(
      "6QqhM6ffwu1gjQ5Da5wqjSFmQZeoh4Gmyb6hAxBUcYAH"
    );

    const programAccount = () => {
      const data = new Uint8Array(36);
      data[0] = 2;
      data.set(PROGRAM_DATA.toBytes(), 4);
      return { owner: LOADER, data };
    };

    const header = (authority: PublicKey | undefined) => {
      const data = new Uint8Array(45);
      data[0] = 3;
      if (authority) {
        data[12] = 1;
        data.set(authority.toBytes(), 13);
      }
      return data;
    };

    /** A connection holding `accounts` by address; a sliced read answers `space` when given */
    const holding = (
      accounts: Record<string, { owner: PublicKey; data: Uint8Array }>,
      space: number | undefined
    ) => {
      const reads: string[] = [];
      const connection = {
        getAccountInfo: async (
          address: PublicKey,
          read: { dataSlice?: { length: number } } | undefined
        ) => {
          reads.push(address.toBase58());
          const held = accounts[address.toBase58()];
          // eslint-disable-next-line unicorn/no-null -- `getAccountInfo` answers `null` for no account
          if (!held) return null;
          if (!read?.dataSlice) return held;
          return {
            owner: held.owner,
            data: held.data.slice(0, read.dataSlice.length),
            space,
          };
        },
      } as unknown as ProgramStateConnection;
      return { connection, reads };
    };

    it("reads no account as absent", async () => {
      const { connection } = holding({}, undefined);
      expect(await fetchProgramStateWith(connection)(PROGRAM)).toEqual({
        kind: "absent",
      });
    });

    it("reads a program account whose program data is gone as closed", async () => {
      const { connection } = holding(
        { [PROGRAM.toBase58()]: programAccount() },
        undefined
      );
      expect(await fetchProgramStateWith(connection)(PROGRAM)).toEqual({
        kind: "closed",
      });
    });

    it("reads the authority and the program data's length", async () => {
      const { connection } = holding(
        {
          [PROGRAM.toBase58()]: programAccount(),
          [PROGRAM_DATA.toBase58()]: {
            owner: LOADER,
            data: header(PAYER).slice(),
          },
        },
        9_999
      );
      const state = await fetchProgramStateWith(connection)(PROGRAM);
      expect(state).toEqual({
        kind: "deployed",
        authority: PAYER,
        programDataLen: 9_999,
      });
    });

    it("reads a program with no authority as deployed without one", async () => {
      const { connection } = holding(
        {
          [PROGRAM.toBase58()]: programAccount(),
          [PROGRAM_DATA.toBase58()]: {
            owner: LOADER,
            data: header(undefined),
          },
        },
        100
      );
      expect(await fetchProgramStateWith(connection)(PROGRAM)).toEqual({
        kind: "deployed",
        authority: undefined,
        programDataLen: 100,
      });
    });

    it("reads the whole program data when the RPC sends no space", async () => {
      const whole = new Uint8Array(600);
      whole.set(header(WALLET), 0);
      const { connection, reads } = holding(
        {
          [PROGRAM.toBase58()]: programAccount(),
          [PROGRAM_DATA.toBase58()]: { owner: LOADER, data: whole },
        },
        undefined
      );
      const state = await fetchProgramStateWith(connection)(PROGRAM);
      expect(state).toEqual({
        kind: "deployed",
        authority: WALLET,
        programDataLen: 600,
      });
      expect(reads.filter((a) => a === PROGRAM_DATA.toBase58())).toHaveLength(
        2
      );
    });

    it("reads an account no upgradeable loader owns as foreign", async () => {
      const { connection } = holding(
        {
          [PROGRAM.toBase58()]: {
            owner: new PublicKey("11111111111111111111111111111111"),
            data: new Uint8Array(0),
          },
        },
        undefined
      );
      expect(await fetchProgramStateWith(connection)(PROGRAM)).toEqual({
        kind: "foreign",
      });
    });

    it("reads a loader buffer at the program id as foreign, by its tag", async () => {
      // A buffer of 36 bytes or more has a program's length; its tag is 1
      const buffer = new Uint8Array(64);
      buffer[0] = 1;
      const { connection, reads } = holding(
        { [PROGRAM.toBase58()]: { owner: LOADER, data: buffer } },
        undefined
      );
      expect(await fetchProgramStateWith(connection)(PROGRAM)).toEqual({
        kind: "foreign",
      });
      expect(reads).toEqual([PROGRAM.toBase58()]);
    });

    it("reads a program whose program data does not carry its tag as foreign", async () => {
      const notProgramData = header(PAYER);
      notProgramData[0] = 1;
      const { connection } = holding(
        {
          [PROGRAM.toBase58()]: programAccount(),
          [PROGRAM_DATA.toBase58()]: { owner: LOADER, data: notProgramData },
        },
        100
      );
      expect(await fetchProgramStateWith(connection)(PROGRAM)).toEqual({
        kind: "foreign",
      });
    });

    it("reads a program whose program data another program owns as foreign", async () => {
      const { connection } = holding(
        {
          [PROGRAM.toBase58()]: programAccount(),
          [PROGRAM_DATA.toBase58()]: {
            owner: new PublicKey("11111111111111111111111111111111"),
            data: header(PAYER),
          },
        },
        100
      );
      expect(await fetchProgramStateWith(connection)(PROGRAM)).toEqual({
        kind: "foreign",
      });
    });
  });
}
