import { UnservedMethodError } from "@/entities/cluster";
import { markUnavailableHere } from "@/shared/lib/report-button-failure";

/**
 * Fetch account suggestions; an RPC that does not serve the scan behind them
 * is marked, so the toast says what to do instead of "Could not load".
 */
export const fetchSuggestions = async <T>(fetch: () => Promise<T>) => {
  try {
    return await fetch();
  } catch (e) {
    if (e instanceof UnservedMethodError) {
      markUnavailableHere(
        e,
        `choose an RPC that supports \`${e.method}\` in Settings`
      );
    }
    throw e;
  }
};
