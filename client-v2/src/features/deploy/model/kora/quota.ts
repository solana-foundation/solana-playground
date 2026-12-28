import {
  BUFFER_METADATA_LEN,
  PROGRAM_ACCOUNT_LEN,
  PROGRAM_DATA_METADATA_LEN,
} from "@/entities/bpf-loader";
import { deployStoppedLine } from "@/entities/deploy-stop";
import { createLogger, toError } from "@/shared/lib/logger";
import { throwIfStopped } from "@/utils/stopped";

import { READ_LIMIT_MS, withinOrStopFor } from "../bounded";
import { CLOSED_PROGRAM_SENTENCE, FOREIGN_ACCOUNT_SENTENCE } from "../path";
import type { ProgramState } from "../program-state";
import { fetchProgramStateWith } from "../program-state";
import { deployTelemetry } from "../telemetry";
import type { Tier } from "../tiers.mjs";
import { isTier } from "../tiers.mjs";
import { KoraUnconfirmedError } from "./confirm";
import type { KoraConnection, KoraDeployDeps, KoraDeployInput } from "./flow";
import { runKoraDeployWith } from "./flow";
import { KoraQuotaRefusedError } from "./quota-refused";

const log = createLogger("deploy:kora-quota");

const QUOTA_ROUTE = "/api/deploy-quota";

/** How long a call to the route may take */
const QUOTA_TIMEOUT_MS = 15_000;

export const QUOTA_UNAVAILABLE_SENTENCE =
  "Could not check your free Kora allowance. Try again, or deploy with your own SOL.";

/** What a granted reserve answers */
export interface QuotaGrant {
  grant: string;
  /** The opaque id the deployer counts the usage under */
  userId: string;
  tier: Tier;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Post `body` to the route, as the signed-in user's own request */
const postToQuota = async (body: Record<string, unknown>) =>
  await fetch(QUOTA_ROUTE, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(QUOTA_TIMEOUT_MS),
  });

/** The answer's JSON body, `undefined` when it is none */
const readBody = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch (e) {
    log.warn("the quota route's answer is not JSON", {
      context: { status: response.status, error: toError(e).message },
    });
    return undefined;
  }
};

/**
 * Ask the route to reserve `lamports` of the user's free allowance.
 *
 * @throws {KoraQuotaRefusedError} on a 401 or a 429, after sending
 * `deploy_quota_refused`
 * @throws {Error} with {@link QUOTA_UNAVAILABLE_SENTENCE} when the route does
 * not answer or answers something else: no grant, so no deployer request
 */
export const reserveQuota = async (request: {
  lamports: number;
  upgrade: boolean;
}): Promise<QuotaGrant> => {
  let response: Response;
  try {
    response = await postToQuota({ action: "reserve", ...request });
  } catch (e) {
    log.warn("the quota route did not answer", {
      context: { error: toError(e).message },
    });
    throw new Error(QUOTA_UNAVAILABLE_SENTENCE, { cause: e });
  }
  const body = await readBody(response);

  if (response.status === 401) {
    deployTelemetry.track("deploy_quota_refused", {
      reason: "signed_out",
      tier: "unknown",
    });
    throw new KoraQuotaRefusedError("signed_out", "unknown");
  }
  if (response.status === 429) {
    const tier = isRecord(body) && isTier(body.tier) ? body.tier : "unknown";
    deployTelemetry.track("deploy_quota_refused", {
      reason: "over_allowance",
      tier,
    });
    throw new KoraQuotaRefusedError("over_allowance", tier);
  }
  if (
    !response.ok ||
    !isRecord(body) ||
    typeof body.grant !== "string" ||
    typeof body.userId !== "string" ||
    !isTier(body.tier)
  ) {
    log.warn("the quota route refused a reserve with no known reason", {
      context: { status: response.status },
    });
    throw new Error(QUOTA_UNAVAILABLE_SENTENCE);
  }
  return { grant: body.grant, userId: body.userId, tier: body.tier };
};

/**
 * Tell the route what a deploy spent. A failure is logged and ends here: the
 * deploy's own result is what the user is told.
 */
export const settleQuota = async (settle: {
  grant: string;
  lamports: number;
  outcome: "succeeded" | "failed";
}) => {
  try {
    const response = await postToQuota({ action: "settle", ...settle });
    if (!response.ok) {
      log.warn("the quota route did not take a settle", {
        context: { status: response.status, outcome: settle.outcome },
      });
    }
  } catch (e) {
    log.warn("could not settle the quota", {
      context: { error: toError(e).message, outcome: settle.outcome },
    });
  }
};

/**
 * What a Kora deploy costs the paymaster, in lamports.
 *
 * - `reserved`: the most it holds at once, asked of the allowance up front. A
 *   first deploy holds the buffer (`37 + binary`) while it creates the program
 *   data (`45 + binary`) and the program account (36 bytes) in the final
 *   transaction; an upgrade holds the buffer.
 * - `kept`: what stays spent once the deploy succeeds. The loader returns the
 *   buffer's rent, so a first deploy keeps the program data and the program
 *   account. An upgrade keeps the rent its program data grows by: `Upgrade`
 *   resizes the program data to the new binary and takes that rent from the
 *   buffer (SIMD-0433), and a binary that shrank keeps nothing.
 *
 * Rent is read from the cluster, as the own-SOL flow reads it. The flow does
 * not measure what it spent, so a failed run settles with 0: it closes its
 * buffer and keeps nothing. When that close fails too, the rent stays in the
 * buffer and is not counted; the team hears of the buffer instead.
 */
export const estimateKoraRentWith =
  (connection: Pick<KoraConnection, "getMinimumBalanceForRentExemption">) =>
  async (input: { bytesLen: number; state: ProgramState }) => {
    const rent = (size: number) =>
      connection.getMinimumBalanceForRentExemption(size);
    const buffer = await rent(BUFFER_METADATA_LEN + input.bytesLen);

    if (input.state.kind === "deployed") {
      const programDataLen = input.state.programDataLen;
      const newLen = PROGRAM_DATA_METADATA_LEN + input.bytesLen;
      if (newLen <= programDataLen) {
        return { reserved: buffer, kept: 0 };
      }
      const [grown, current] = await Promise.all([
        rent(newLen),
        rent(programDataLen),
      ]);
      return { reserved: buffer, kept: grown - current };
    }

    const [programData, program] = await Promise.all([
      rent(PROGRAM_DATA_METADATA_LEN + input.bytesLen),
      rent(PROGRAM_ACCOUNT_LEN),
    ]);
    return {
      reserved: buffer + programData + program,
      kept: programData + program,
    };
  };

/**
 * Run a Kora deploy inside the free allowance: reserve the estimated rent,
 * pass the grant's `userId` to the flow, then settle what the run spent. The
 * route is asked before any transaction, and a refusal sends none. The
 * deployer may have been asked for its address before, to tell the path.
 *
 * @throws {KoraQuotaRefusedError} when the route refuses the reserve
 * @throws whatever {@link runKoraDeployWith} throws, after settling it: a
 * {@link KoraUnconfirmedError} as if the deploy landed, anything else as failed
 */
export const runKoraDeployWithQuotaWith =
  (deps: KoraDeployDeps) => async (input: Omit<KoraDeployInput, "userId">) => {
    /** A read bounded in time, which a stop ends as a stopped deploy */
    const read = async <T>(answer: Promise<T>) => {
      try {
        return await withinOrStopFor(input.signal)(READ_LIMIT_MS)(answer);
      } catch (e) {
        throwIfStopped(input.signal, deployStoppedLine({ state: "none" }));
        throw e;
      }
    };
    const state = await read(
      fetchProgramStateWith(deps.connection)(input.programId)
    );
    if (state.kind === "closed") throw new Error(CLOSED_PROGRAM_SENTENCE);
    if (state.kind === "foreign") throw new Error(FOREIGN_ACCOUNT_SENTENCE);

    const rent = await read(
      estimateKoraRentWith(deps.connection)({
        bytesLen: input.bytes.length,
        state,
      })
    );
    const quota = await reserveQuota({
      lamports: rent.reserved,
      upgrade: state.kind === "deployed",
    });

    try {
      const result = await runKoraDeployWith(deps)({
        ...input,
        userId: quota.userId,
      });
      await settleQuota({
        grant: quota.grant,
        lamports: rent.kept,
        outcome: "succeeded",
      });
      return result;
    } catch (e) {
      // A final transaction that may still land is counted as if it did
      const mayHaveLanded = e instanceof KoraUnconfirmedError;
      await settleQuota({
        grant: quota.grant,
        lamports: mayHaveLanded ? rent.kept : 0,
        outcome: mayHaveLanded ? "succeeded" : "failed",
      });
      throw e;
    }
  };
