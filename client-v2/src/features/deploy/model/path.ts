// @vitest-environment node -- web3's public keys reject jsdom's Uint8Array

import type { Connection } from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";

import type { Cluster } from "@/entities/cluster";
import { isDevnet } from "@/entities/cluster";
import { createLogger } from "@/shared/lib/logger";
import type { Disposable } from "@/utils";

import {
  BPF_LOADER_UPGRADEABLE_ID,
  PROGRAM_ACCOUNT_LEN,
  PROGRAM_DATA_METADATA_LEN,
} from "./kora/instructions";

const log = createLogger("deploy:path");

/** Who pays for a deploy: the Kora paymaster, or the user's own SOL */
export type DeployPath = "kora" | "own_sol";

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
    const whole = await connection.getAccountInfo(programData);
    return whole?.data.length;
  };

/**
 * Read what devnet holds for `program`.
 *
 * @throws the RPC's error, never answering a state it did not read
 */
export const fetchProgramStateWith =
  (connection: ProgramStateConnection) =>
  async (program: PublicKey): Promise<ProgramState> => {
    const account = await connection.getAccountInfo(program);
    if (!account) return { kind: "absent" };

    const isProgram =
      account.owner.equals(BPF_LOADER_UPGRADEABLE_ID) &&
      account.data.length >= PROGRAM_ACCOUNT_LEN &&
      readTag(account.data) === PROGRAM_TAG;
    if (!isProgram) return { kind: "foreign" };

    const programData = new PublicKey(
      account.data.slice(4, PROGRAM_ACCOUNT_LEN)
    );
    const header = await connection.getAccountInfo(programData, {
      dataSlice: { offset: 0, length: PROGRAM_DATA_METADATA_LEN },
    });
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

/** What a deploy decides its path from */
export interface DeployPathInput {
  /** `REACT_APP_KORA_DEPLOY` is on in this build */
  isFlagOn: boolean;
  /** The cluster the deploy runs on; `undefined` for a network of its own */
  cluster: Cluster | undefined;
  /** Each caller says it: `features/deploy` may not import `features/auth` */
  isSignedIn: boolean;
  state: ProgramState;
  /**
   * The deployer's payer, from `getPayerSigner`; `undefined` when it did not
   * answer, which a caller passes only for a program the wallet is the
   * authority of
   */
  payer: PublicKey | undefined;
  /** The stage's pick for this project, `undefined` when it made none */
  pick: DeployPath | undefined;
}

/** The path a deploy takes, or the sentence a deploy ends with instead */
export type DeployPathAnswer =
  | { kind: "path"; path: DeployPath }
  | { kind: "refused"; sentence: string };

export const KORA_AUTHORITY_SENTENCE =
  "This program's upgrade authority is the Kora paymaster, so it upgrades through Kora. To pay with your own SOL, deploy it as a new program.";

export const OWN_AUTHORITY_SENTENCE =
  "This program's upgrade authority is your wallet, so it upgrades with your own SOL.";

export const CLOSED_PROGRAM_SENTENCE =
  "This program was closed, and its id cannot be used again. Create a new program id to deploy.";

export const FOREIGN_ACCOUNT_SENTENCE =
  "This program id holds an account that is not an upgradeable program, so nothing can deploy to it. Create a new program id to deploy.";

const takes = (path: DeployPath): DeployPathAnswer => ({ kind: "path", path });

const refuses = (sentence: string): DeployPathAnswer => ({
  kind: "refused",
  sentence,
});

/**
 * The one rule for a deploy's path. Own SOL unless the flag is on and the
 * cluster is devnet. Then a closed program and an id holding something else
 * are refused on either path; an existing program follows its upgrade
 * authority (the payer means Kora, anything else own SOL) and a pick for the
 * other path is refused; a new one takes the pick, else Kora when signed in
 * and own SOL when signed out.
 */
export const deployPathFor = (input: DeployPathInput): DeployPathAnswer => {
  if (!input.isFlagOn || !isDevnet(input.cluster)) return takes("own_sol");

  const state = input.state;
  if (state.kind === "closed") return refuses(CLOSED_PROGRAM_SENTENCE);
  if (state.kind === "foreign") return refuses(FOREIGN_ACCOUNT_SENTENCE);

  if (state.kind === "deployed") {
    // An unknown payer comes only with the wallet as the authority (`resolveDeployPath`)
    const isKora =
      input.payer !== undefined &&
      state.authority?.equals(input.payer) === true;
    if (isKora) {
      return input.pick === "own_sol"
        ? refuses(KORA_AUTHORITY_SENTENCE)
        : takes("kora");
    }
    return input.pick === "kora"
      ? refuses(OWN_AUTHORITY_SENTENCE)
      : takes("own_sol");
  }

  if (input.pick) return takes(input.pick);
  return takes(input.isSignedIn ? "kora" : "own_sol");
};

/**
 * The stage's pick of a path per project, kept in memory for the session and
 * not persisted. A hook follows it through `onDidChange`.
 */
const createPathPicks = () => {
  const picks = new Map<string, DeployPath>();
  const listeners = new Set<(workspace: string) => void>();
  return {
    get: (workspace: string): DeployPath | undefined => picks.get(workspace),
    /** Pick `path` for `workspace`; `undefined` clears the pick */
    set: (workspace: string, path: DeployPath | undefined) => {
      if (picks.get(workspace) === path) return;
      if (path) picks.set(workspace, path);
      else picks.delete(workspace);
      for (const cb of listeners) cb(workspace);
    },
    onDidChange: (cb: (workspace: string) => void): Disposable => {
      listeners.add(cb);
      return { dispose: () => listeners.delete(cb) };
    },
  };
};

export const deployPathPicks = createPathPicks();

if (import.meta.vitest) {
  const { describe, it, expect, vi } = import.meta.vitest;

  const PAYER = new PublicKey("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");
  const WALLET = new PublicKey("GgBaCs3NCBuZN12kCJgAW63ydqohFkHEdfdEXBPzLHq");

  const absent: ProgramState = { kind: "absent" };
  const closed: ProgramState = { kind: "closed" };
  const authoredBy = (authority: PublicKey | undefined): ProgramState => ({
    kind: "deployed",
    authority,
    programDataLen: 1000,
  });

  /** The deploy of a flag-on devnet build, signed in, with the paymaster as payer */
  const baseInput = (state: ProgramState): DeployPathInput => ({
    isFlagOn: true,
    cluster: "devnet",
    isSignedIn: true,
    state,
    payer: PAYER,
    pick: undefined,
  });

  const picked = (input: DeployPathInput, pick: DeployPath | undefined) => ({
    isFlagOn: input.isFlagOn,
    cluster: input.cluster,
    isSignedIn: input.isSignedIn,
    state: input.state,
    payer: input.payer,
    pick,
  });

  describe("features/deploy/model/path", () => {
    describe("A build flag turns Kora deploys on", () => {
      it("takes own SOL for a new program when the flag is off", () => {
        const input = baseInput(absent);
        expect(
          deployPathFor({
            isFlagOn: false,
            cluster: input.cluster,
            isSignedIn: true,
            state: input.state,
            payer: PAYER,
            pick: "kora",
          })
        ).toEqual({ kind: "path", path: "own_sol" });
      });

      it("takes own SOL for a Kora program when the flag is off, with no refusal", () => {
        expect(
          deployPathFor({
            isFlagOn: false,
            cluster: "devnet",
            isSignedIn: true,
            state: authoredBy(PAYER),
            payer: PAYER,
            pick: undefined,
          })
        ).toEqual({ kind: "path", path: "own_sol" });
      });

      it("lets a closed program through to the own-SOL path when the flag is off", () => {
        expect(
          deployPathFor({
            isFlagOn: false,
            cluster: "devnet",
            isSignedIn: true,
            state: closed,
            payer: PAYER,
            pick: undefined,
          })
        ).toEqual({ kind: "path", path: "own_sol" });
      });
    });

    describe("A new devnet program defaults to the Kora path", () => {
      describe("First deploy on devnet", () => {
        it("takes Kora when signed in and nothing was picked", () => {
          expect(deployPathFor(baseInput(absent))).toEqual({
            kind: "path",
            path: "kora",
          });
        });

        it("takes own SOL when the user picked it", () => {
          expect(deployPathFor(picked(baseInput(absent), "own_sol"))).toEqual({
            kind: "path",
            path: "own_sol",
          });
        });
      });

      describe("Signed out", () => {
        const signedOut = (pick: DeployPath | undefined): DeployPathInput => ({
          isFlagOn: true,
          cluster: "devnet",
          isSignedIn: false,
          state: absent,
          payer: PAYER,
          pick,
        });

        it("takes own SOL with no pick", () => {
          expect(deployPathFor(signedOut(undefined))).toEqual({
            kind: "path",
            path: "own_sol",
          });
        });

        it("takes Kora when the user picked it", () => {
          expect(deployPathFor(signedOut("kora"))).toEqual({
            kind: "path",
            path: "kora",
          });
        });
      });

      describe("Testnet", () => {
        it.each<[string, Cluster | undefined]>([
          ["testnet", "testnet"],
          ["mainnet", "mainnet"],
          ["localnet", "localnet"],
          ["a network of its own", undefined],
        ])("takes own SOL on %s, whatever the pick", (_name, cluster) => {
          for (const pick of ["kora", "own_sol", undefined] as const) {
            expect(
              deployPathFor({
                isFlagOn: true,
                cluster,
                isSignedIn: true,
                state: absent,
                payer: PAYER,
                pick,
              })
            ).toEqual({ kind: "path", path: "own_sol" });
          }
        });
      });
    });

    describe("An upgrade keeps the path of the first deploy", () => {
      describe("Upgrade of a Kora program", () => {
        it("refuses a pick of own SOL with the paymaster sentence", () => {
          expect(
            deployPathFor(picked(baseInput(authoredBy(PAYER)), "own_sol"))
          ).toEqual({
            kind: "refused",
            sentence:
              "This program's upgrade authority is the Kora paymaster, so it upgrades through Kora. To pay with your own SOL, deploy it as a new program.",
          });
        });

        it("takes Kora with no pick or a pick of Kora, signed out too", () => {
          for (const pick of ["kora", undefined] as const) {
            const input = baseInput(authoredBy(PAYER));
            expect(
              deployPathFor({
                isFlagOn: true,
                cluster: "devnet",
                isSignedIn: false,
                state: input.state,
                payer: PAYER,
                pick,
              })
            ).toEqual({ kind: "path", path: "kora" });
          }
        });
      });

      describe("Upgrade of an own-SOL program", () => {
        it("refuses a pick of Kora with the wallet sentence", () => {
          expect(
            deployPathFor(picked(baseInput(authoredBy(WALLET)), "kora"))
          ).toEqual({
            kind: "refused",
            sentence:
              "This program's upgrade authority is your wallet, so it upgrades with your own SOL.",
          });
        });

        it("takes own SOL with no pick, signed in or not", () => {
          expect(deployPathFor(baseInput(authoredBy(WALLET)))).toEqual({
            kind: "path",
            path: "own_sol",
          });
        });

        it("takes own SOL for an immutable program", () => {
          expect(deployPathFor(baseInput(authoredBy(undefined)))).toEqual({
            kind: "path",
            path: "own_sol",
          });
        });
      });
    });

    describe("A closed program says so", () => {
      describe("Reaped program", () => {
        it.each<DeployPath | undefined>(["kora", "own_sol", undefined])(
          "refuses with the closed sentence when the pick is %s",
          (pick) => {
            expect(deployPathFor(picked(baseInput(closed), pick))).toEqual({
              kind: "refused",
              sentence:
                "This program was closed, and its id cannot be used again. Create a new program id to deploy.",
            });
          }
        );
      });
    });

    describe("An id holding another account says so", () => {
      it.each<DeployPath | undefined>(["kora", "own_sol", undefined])(
        "refuses with the foreign sentence when the pick is %s",
        (pick) => {
          expect(
            deployPathFor(picked(baseInput({ kind: "foreign" }), pick))
          ).toEqual({
            kind: "refused",
            sentence:
              "This program id holds an account that is not an upgradeable program, so nothing can deploy to it. Create a new program id to deploy.",
          });
        }
      );
    });

    describe("fetchProgramStateWith", () => {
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

    describe("deployPathPicks", () => {
      it("keeps a pick per project, in memory", () => {
        deployPathPicks.set("ws-a", "kora");
        deployPathPicks.set("ws-b", "own_sol");

        expect(deployPathPicks.get("ws-a")).toBe("kora");
        expect(deployPathPicks.get("ws-b")).toBe("own_sol");
        expect(deployPathPicks.get("ws-c")).toBeUndefined();

        deployPathPicks.set("ws-a", undefined);
        deployPathPicks.set("ws-b", undefined);
        expect(deployPathPicks.get("ws-a")).toBeUndefined();
      });

      it("tells a listener of the project that changed, once per change", () => {
        const heard = vi.fn();
        const listener = deployPathPicks.onDidChange(heard);

        deployPathPicks.set("ws-x", "kora");
        deployPathPicks.set("ws-x", "kora");
        deployPathPicks.set("ws-x", undefined);
        listener.dispose();
        deployPathPicks.set("ws-x", "own_sol");

        expect(heard.mock.calls).toEqual([["ws-x"], ["ws-x"]]);
        deployPathPicks.set("ws-x", undefined);
      });
    });
  });
}
