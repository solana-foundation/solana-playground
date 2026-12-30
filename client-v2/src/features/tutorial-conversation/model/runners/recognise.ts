/* eslint-disable layers/curry-order, max-params, unicorn/no-null -- tutorial flow v2 predates these rules; cleanup tracked from SF#94 */
import type { RunResult } from "../progress";

/** One signature that touched the program, newest first, as the RPC lists it */
export interface ProgramSignature {
  signature: string;
  slot: number;
  failed: boolean;
}

export interface RecogniseInput {
  act: "deploy" | "buildDeploy";
  programId: string | null;
  /** When the interrupted run started, by the device's clock, in ms */
  startedAtMs: number;
  /**
   * The slot of the program's last deploy, upgrade or extend, from its
   * ProgramData account; null when the program is not on chain
   */
  deploySlot(programId: string): Promise<number | null>;
  /** A slot's time by the chain, in unix seconds; null when unknown */
  blockTime(slot: number): Promise<number | null>;
  /** The program's newest signatures, enough to reach the deploy's */
  signatures(programId: string): Promise<ProgramSignature[]>;
  instructions: string[];
}

/**
 * How far the device's clock may run ahead of the chain's and still own a
 * deploy: `startedAtMs` is the device's, a block time the chain's
 */
const CLOCK_SKEW_MS = 60_000;

/**
 * A deploy a reload interrupted, recognised from the chain. A buffer write or
 * a call does not move the ProgramData account's deploy slot, so a newest
 * signature alone could be one of those. A deploy slot whose block came after
 * the run started (within `CLOCK_SKEW_MS`) is taken for that run's; its
 * signature is the one in that slot, and a successful signature in an earlier
 * slot means the program was already there: an upgrade. The cost is not known
 * (null).
 *
 * TODO(HOO-3309): the reload lost the run's own signatures, so a deploy,
 * upgrade or extend sent from elsewhere after the run started is taken for the
 * run's too.
 */
export const recogniseDeploy = async (
  input: RecogniseInput
): Promise<RunResult | null> => {
  if (!input.programId) return null;
  const slot = await input.deploySlot(input.programId);
  if (slot === null) return null;
  const time = await input.blockTime(slot);
  if (time === null || time * 1000 < input.startedAtMs - CLOCK_SKEW_MS) {
    return null;
  }
  const landed = (await input.signatures(input.programId)).filter(
    (s) => !s.failed
  );
  const deploy = landed.find((s) => s.slot === slot);
  if (!deploy) return null;
  return {
    act: input.act,
    ok: true,
    seconds: Math.max(0, time - input.startedAtMs / 1000),
    programId: input.programId,
    signature: deploy.signature,
    upgraded: landed.some((s) => s.slot < slot),
    lamports: null,
    instructions: input.instructions,
  };
};

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("features/tutorial-conversation/model/runners/recognise", () => {
    const PROGRAM = "Prog111111111111111111111111111111111111111";
    const STARTED = 1_700_000_000_000;
    const DEPLOY_SLOT = 500;

    /** A chain whose program was last deployed in `DEPLOY_SLOT`, at `secondsAfter` */
    const input = (
      signatures: ProgramSignature[],
      secondsAfter: number | null = 12,
      programId: string | null = PROGRAM,
      slot: number | null = DEPLOY_SLOT
    ): RecogniseInput => ({
      act: "deploy",
      programId,
      startedAtMs: STARTED,
      deploySlot: async () => slot,
      blockTime: async () =>
        secondsAfter === null ? null : STARTED / 1000 + secondsAfter,
      signatures: async () => signatures,
      instructions: ["hello"],
    });
    const sig = (signature: string, slot: number, failed = false) => ({
      signature,
      slot,
      failed,
    });

    it("recognises a first deploy that landed after the run started", async () => {
      await expect(
        recogniseDeploy(input([sig("deploySig", DEPLOY_SLOT)]))
      ).resolves.toEqual({
        act: "deploy",
        ok: true,
        seconds: 12,
        programId: PROGRAM,
        signature: "deploySig",
        upgraded: false,
        lamports: null,
        instructions: ["hello"],
      });
    });

    it("takes the deploy slot's signature, not a newer call's or an older extend's", async () => {
      await expect(
        recogniseDeploy(
          input([
            sig("callSig", DEPLOY_SLOT + 9),
            sig("upgradeSig", DEPLOY_SLOT),
            sig("extendSig", DEPLOY_SLOT - 3),
            sig("firstSig", 100),
          ])
        )
      ).resolves.toMatchObject({ signature: "upgradeSig", upgraded: true });
    });

    it("reads a failed earlier attempt as no upgrade", async () => {
      await expect(
        recogniseDeploy(
          input([sig("deploySig", DEPLOY_SLOT), sig("failedSig", 90, true)])
        )
      ).resolves.toMatchObject({ upgraded: false });
    });

    it("leaves a deploy from before the run alone, past the clock allowance", async () => {
      await expect(
        recogniseDeploy(input([sig("old", DEPLOY_SLOT)], -61))
      ).resolves.toBeNull();
      // A device clock a little ahead of the chain still owns its deploy
      await expect(
        recogniseDeploy(input([sig("mine", DEPLOY_SLOT)], -20))
      ).resolves.toMatchObject({ signature: "mine", seconds: 0 });
    });

    it("leaves a program it cannot place alone", async () => {
      // Not on chain, no id, an unknown block time, no signature in the slot
      await expect(
        recogniseDeploy(input([], 12, PROGRAM, null))
      ).resolves.toBeNull();
      await expect(
        recogniseDeploy(input([sig("s", DEPLOY_SLOT)], 12, null))
      ).resolves.toBeNull();
      await expect(
        recogniseDeploy(input([sig("s", DEPLOY_SLOT)], null))
      ).resolves.toBeNull();
      await expect(
        recogniseDeploy(input([sig("other", DEPLOY_SLOT + 1)]))
      ).resolves.toBeNull();
    });
  });
}
