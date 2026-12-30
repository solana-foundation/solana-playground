// @vitest-environment node -- web3's public keys reject jsdom's Uint8Array

import type { PublicKey } from "@solana/web3.js";

import type { Cluster } from "@/entities/cluster";
import { isDevnet } from "@/entities/cluster";
import type { DeployPath } from "@/entities/deploy-run";
import type { Disposable } from "@/utils";

import type { ProgramState } from "./program-state";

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
  /** The current wallet, which a refusal names when it is the authority; `undefined` for none */
  wallet: PublicKey | undefined;
  /** The stage's pick for this project, `undefined` when it made none */
  pick: DeployPath | undefined;
}

/** The path a deploy takes, or the sentence a deploy ends with instead */
export type DeployPathAnswer =
  | { kind: "path"; path: DeployPath }
  | { kind: "refused"; sentence: string };

export const KORA_AUTHORITY_SENTENCE =
  "This program's upgrade authority is the Kora paymaster, so it upgrades through Kora. To pay with your own SOL, deploy it as a new program.";

/**
 * Who may upgrade an existing program: the Kora paymaster, the user's wallet,
 * another address, or `none` for an immutable program
 */
export type AuthorityHolder = "paymaster" | "wallet" | "other" | "none";

/** Who holds `authority`, given the paymaster's address and the wallet's, each `undefined` while unknown */
export const getAuthorityHolderFor =
  (known: { payer: PublicKey | undefined; wallet: PublicKey | undefined }) =>
  (authority: PublicKey | undefined): AuthorityHolder => {
    if (!authority) return "none";
    if (known.payer && authority.equals(known.payer)) return "paymaster";
    if (known.wallet && authority.equals(known.wallet)) return "wallet";
    return "other";
  };

/** Why Kora cannot upgrade a program the paymaster is not the authority of */
export const NOT_KORA_SENTENCES: Record<
  Exclude<AuthorityHolder, "paymaster">,
  string
> = {
  wallet:
    "This program's upgrade authority is your wallet, so it upgrades with your own SOL.",
  other:
    "This program's upgrade authority is neither the Kora paymaster nor your wallet, so you cannot upgrade it. Create a new program id to deploy.",
  none: "This program has no upgrade authority, so nobody can upgrade it. Create a new program id to deploy.",
};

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
    const holder = getAuthorityHolderFor(input)(state.authority);
    if (holder === "paymaster") {
      return input.pick === "own_sol"
        ? refuses(KORA_AUTHORITY_SENTENCE)
        : takes("kora");
    }
    return input.pick === "kora"
      ? refuses(NOT_KORA_SENTENCES[holder])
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
  const { describe, it, expect, vi, beforeAll } = import.meta.vitest;

  let PAYER: PublicKey;
  let WALLET: PublicKey;
  let OTHER: PublicKey;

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
    wallet: WALLET,
    pick: undefined,
  });

  const picked = (input: DeployPathInput, pick: DeployPath | undefined) => ({
    isFlagOn: input.isFlagOn,
    cluster: input.cluster,
    isSignedIn: input.isSignedIn,
    state: input.state,
    payer: input.payer,
    wallet: input.wallet,
    pick,
  });

  describe("features/deploy/model/path", () => {
    beforeAll(async () => {
      const web3 = await import("@solana/web3.js");
      PAYER = new web3.PublicKey("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");
      WALLET = new web3.PublicKey(
        "GgBaCs3NCBuZN12kCJgAW63ydqohFkHEdfdEXBPzLHq"
      );
      OTHER = new web3.PublicKey("8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR");
    });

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
            wallet: WALLET,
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
            wallet: WALLET,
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
            wallet: WALLET,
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
          wallet: WALLET,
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
                wallet: WALLET,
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
                wallet: WALLET,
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

        it("does not call another holder's program the wallet's", () => {
          expect(
            deployPathFor(picked(baseInput(authoredBy(OTHER)), "kora"))
          ).toEqual({
            kind: "refused",
            sentence:
              "This program's upgrade authority is neither the Kora paymaster nor your wallet, so you cannot upgrade it. Create a new program id to deploy.",
          });
        });

        it("says an immutable program cannot be upgraded", () => {
          expect(
            deployPathFor(picked(baseInput(authoredBy(undefined)), "kora"))
          ).toEqual({
            kind: "refused",
            sentence:
              "This program has no upgrade authority, so nobody can upgrade it. Create a new program id to deploy.",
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
