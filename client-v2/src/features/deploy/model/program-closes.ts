import { fetchPayer } from "@/commands/deploy/deploy-path";
import { isDevnet } from "@/entities/cluster";
import { createLogger, toError } from "@/shared/lib/logger";
import type { Disposable } from "@/utils";
import { PgCommand, PgConnection, PgProgramInfo } from "@/utils";
import { PgCallHistory } from "@/views/flow/state/call-history";

import { fetchClosingDateWith } from "./closes";
import { getKoraConfig } from "./kora/config";
import { fetchProgramStateWith } from "./path";

const log = createLogger("deploy:program-closes");

interface ClosingDate {
  programId: string;
  /** Epoch milliseconds */
  closesAt: number;
}

/**
 * When the open project's Kora program closes, read from its
 * latest transaction: when the stage opens on it, after a deploy and after a
 * call the Interact stage sends, never on a timer. Held only for a program on
 * devnet whose upgrade authority is the deployer's payer.
 */
export class PgProgramCloses {
  /** The date of `programId`, `undefined` while it is no Kora program or unread */
  static get(programId: string | undefined): number | undefined {
    const held = PgProgramCloses._held;
    return held && held.programId === programId ? held.closesAt : undefined;
  }

  static onDidChange(cb: () => void): Disposable {
    PgProgramCloses._listeners.add(cb);
    return { dispose: () => PgProgramCloses._listeners.delete(cb) };
  }

  /** Read the date again; a read overtaken by a newer one is dropped */
  static async refresh(): Promise<void> {
    if (!getKoraConfig().isEnabled) return;
    // Every refresh overtakes the reads before it, the cleared ones too
    const read = ++PgProgramCloses._read;
    const program = PgProgramInfo.pk;
    if (!isDevnet(PgConnection.cluster ?? undefined) || !program) {
      PgProgramCloses._set(undefined);
      return;
    }
    const programId = program.toBase58();
    try {
      const connection = PgConnection.current;
      const state = await fetchProgramStateWith(connection)(program);
      const authority = state.kind === "deployed" ? state.authority : undefined;
      const isKora =
        authority !== undefined && authority.equals(await fetchPayer());
      const closesAt = isKora
        ? await fetchClosingDateWith(connection)(program)
        : undefined;
      if (read !== PgProgramCloses._read) return;
      PgProgramCloses._set(
        closesAt === undefined ? undefined : { programId, closesAt }
      );
    } catch (e) {
      log.warn("could not read the program's closing date", {
        context: { error: toError(e).message },
      });
    }
  }

  /**
   * Follow the project: a new program or network clears the date and reads it,
   * a finished deploy and a recorded Interact call read it again. Call once
   * from the Flow layout.
   */
  static init(): Disposable {
    let key = "";
    const readIfMoved = () => {
      const now = `${PgConnection.cluster}:${PgProgramInfo.getPkStr()}`;
      if (now === key) return;
      key = now;
      void PgProgramCloses.refresh();
    };
    const again = () => void PgProgramCloses.refresh();
    const subs = [
      PgProgramInfo.onDidChange(readIfMoved),
      PgConnection.onDidChangeCluster(readIfMoved),
      PgCommand.deploy.onDidFinish(again),
      // Every call Interact sends is recorded here, whether or not it landed
      PgCallHistory.onDidChange(again),
    ];
    return { dispose: () => subs.forEach((s) => s.dispose()) };
  }

  private static _set(next: ClosingDate | undefined) {
    PgProgramCloses._held = next;
    for (const cb of PgProgramCloses._listeners) cb();
  }

  private static _held: ClosingDate | undefined;
  private static _read = 0;
  private static readonly _listeners = new Set<() => void>();
}
