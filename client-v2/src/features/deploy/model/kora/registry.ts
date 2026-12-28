import type { Connection } from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";

import { READ_LIMIT_MS, withinFor } from "../bounded";
import {
  getRegistryEntryAddress,
  KORA_REGISTRY_PROGRAM_ID,
} from "./instructions";

/**
 * A registry entry: owner wallet (32), rent payer (32), bump (1)
 * (`ENTRY_LEN` of the registry program at solana-foundation/kora
 * bd2b3731779ad8854f76486f59f7f326ba71ef7d, `registry-program/src/lib.rs`).
 */
const ENTRY_LEN = 65;

/** The wallet registered as `program`'s owner, `undefined` when the registry holds no entry for it */
export const fetchRegistryOwnerWith =
  (connection: Pick<Connection, "getAccountInfo">) =>
  async (program: PublicKey): Promise<PublicKey | undefined> => {
    const entry = await withinFor(READ_LIMIT_MS)(
      connection.getAccountInfo(getRegistryEntryAddress(program))
    );
    if (!entry) return undefined;
    // The same checks `assert_registered_owner` of `kora-deploy` makes
    if (
      !entry.owner.equals(KORA_REGISTRY_PROGRAM_ID) ||
      entry.data.length !== ENTRY_LEN
    ) {
      return undefined;
    }
    return new PublicKey(entry.data.slice(0, 32));
  };
