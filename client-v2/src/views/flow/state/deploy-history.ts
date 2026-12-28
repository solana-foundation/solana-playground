import { currentMonikerOf } from "@/entities/cluster";
import type { DeployPath } from "@/entities/deploy-run";
import { isDeployPath } from "@/entities/deploy-run";
import { createLogger } from "@/shared/lib/logger";
import { isRefusedWrite } from "@/shared/lib/storage-fallback";

import type { Disposable } from "../../../utils";
import {
  PgCommand,
  PgConnection,
  PgExplorer,
  PgGlobal,
  PgProgramInfo,
} from "../../../utils";

const log = createLogger("flow:deploy-history");

export interface DeployRecord {
  id: string;
  workspace: string;
  cluster: string;
  programId: string;
  signature: string | null;
  at: number;
  /** Lamports the paying wallets spent; absent when the finish reported none */
  cost?: number;
  /** The deploy upgraded a program already on the cluster */
  upgraded?: boolean;
  /** Who paid: absent for a record from before the Kora path */
  path?: DeployPath;
}

const KEY = "flow.deploys";
// `localStorage` is user-editable and shared across every workspace this
// browser has ever opened -- keep the list from growing without bound.
const MAX_RECORDS = 50;

/** Whether `r` has every field a `DeployRecord` needs, with the right
 * types. Guards against hand-edited or corrupted `localStorage`. */
const isDeployRecord = (r: unknown): r is DeployRecord => {
  if (!r || typeof r !== "object") return false;
  const rec = r as Record<string, unknown>;
  return (
    typeof rec.id === "string" &&
    typeof rec.workspace === "string" &&
    typeof rec.cluster === "string" &&
    typeof rec.programId === "string" &&
    (rec.signature === null || typeof rec.signature === "string") &&
    typeof rec.at === "number" &&
    (rec.cost === undefined || typeof rec.cost === "number") &&
    (rec.upgraded === undefined || typeof rec.upgraded === "boolean") &&
    (rec.path === undefined || isDeployPath(rec.path))
  );
};

/** Every deploy this browser has made, newest first, keyed by
 * workspace. */
export class PgDeployHistory {
  static list(workspace: string): DeployRecord[] {
    return PgDeployHistory._all().filter((r) => r.workspace === workspace);
  }

  static latest(workspace: string): DeployRecord | null {
    return PgDeployHistory.list(workspace)[0] ?? null;
  }

  static add(r: Omit<DeployRecord, "id" | "at">): DeployRecord {
    const record: DeployRecord = {
      ...r,
      id: `${r.programId}-${Date.now()}`,
      at: Date.now(),
    };
    const all = [record, ...PgDeployHistory._all()].slice(0, MAX_RECORDS);
    try {
      localStorage.setItem(KEY, JSON.stringify(all));
    } catch (e) {
      // A browser that blocks site data refuses every write
      // (`shared/lib/storage-fallback`): the deploy happened, only its record is lost
      if (!isRefusedWrite(e)) throw e;
      log.warn("deploy not recorded: storage refused the write", {
        context: { e },
      });
    }
    for (const cb of PgDeployHistory._listeners) cb();
    return record;
  }

  static onDidChange(cb: () => void): Disposable {
    PgDeployHistory._listeners.add(cb);
    cb();
    return { dispose: () => PgDeployHistory._listeners.delete(cb) };
  }

  /** Record real deploys as they finish. Call once from the Flow
   * layout. */
  static init(): Disposable {
    return PgCommand.deploy.onDidFinish((result) => {
      // A second click on Deploy while one is already running pauses or
      // resumes it and resolves immediately with `ok: undefined`; that is
      // not a completed deploy. `PgGlobal.deployState` is only "ready"
      // again once the deploy command has actually finished, successfully
      // or not.
      if (PgGlobal.deployState !== "ready") return;
      if ("err" in result) return; // Ignore deploy errors

      // A finish from a command that reports no result keeps what it can
      const ran = result.ok;
      const programId = PgProgramInfo.getPkStr();
      const workspace = PgExplorer.currentWorkspaceName;
      // The network the deploy ran on: the user may have selected another
      // one before it finished. A run that could not name its network is not
      // recorded, since the one selected now may not be it; only a finish
      // with no result at all falls back to the selected network.
      const cluster = ran ? ran.cluster : PgConnection.cluster;
      if (!programId || !workspace || !cluster) return;

      PgDeployHistory.add({
        workspace,
        cluster,
        programId,
        // eslint-disable-next-line unicorn/no-null -- `DeployRecord` persists an absent signature as null
        signature: ran?.signature ?? null,
        ...(ran && { upgraded: ran.upgraded }),
        ...(ran && { path: ran.path }),
        ...(typeof ran?.cost === "number" && { cost: ran.cost }),
      });
    });
  }

  private static _all(): DeployRecord[] {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter(isDeployRecord)
        .map((r) => ({ ...r, cluster: currentMonikerOf(r.cluster) }));
    } catch {
      return [];
    }
  }

  private static readonly _listeners = new Set<() => void>();
}
