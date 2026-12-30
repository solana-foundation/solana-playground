import type { Connection } from "@solana/web3.js";

import { markUnavailableHere } from "@/shared/lib/report-button-failure";

import { getConnectionFor } from "./connection";

/** JSON-RPC "Method not found": the RPC does not serve the method */
const METHOD_NOT_FOUND = -32601;

/** The account scans Agave v5.0 stops serving, as far as the TypeScript calls them */
type ScanMethod = "getProgramAccounts" | "getTokenAccountsByOwner";

/** The RPC does not serve `method`: a choice of the RPC's, which another endpoint may not share */
class UnservedMethodError extends Error {
  /** Its message is written for the user, so it is shown as it is */
  readonly isPlain = true;

  constructor(method: ScanMethod, cause: unknown) {
    super(
      `This RPC does not support \`${method}\`. Choose another endpoint in Settings.`,
      { cause }
    );
    this.name = "UnservedMethodError";
    markUnavailableHere(
      this,
      `choose an RPC that supports \`${method}\` in Settings`
    );
  }
}

/**
 * Agave v5.0 leaves the scans to an index (RPC 2.0), which by default refuses
 * `processed`.
 */
const getScanConnection = (connection: Connection) =>
  connection.commitment === "processed"
    ? getConnectionFor("confirmed")(connection.rpcEndpoint)
    : connection;

/**
 * Every account scan the TypeScript makes goes through this, not through the
 * current connection: an RPC 2.0 index may refuse that one's commitment. The
 * terminal's `solana` and `spl-token` follow the same rule in
 * `scan_commitment` (`wasm/solana-client/src/client.rs`).
 *
 * @throws UnservedMethodError when the RPC does not serve `method`; any other
 * error as it came
 */
export const fetchScanWith =
  (method: ScanMethod) =>
  (connection: Connection) =>
  async <T>(scan: (connection: Connection) => Promise<T>): Promise<T> => {
    try {
      return await scan(getScanConnection(connection));
    } catch (e) {
      if (e instanceof Error && "code" in e && e.code === METHOD_NOT_FOUND) {
        throw new UnservedMethodError(method, e);
      }
      throw e;
    }
  };

if (import.meta.vitest) {
  const { beforeAll, describe, it, expect, vi } = import.meta.vitest;

  const ENDPOINT = "https://scan.test";
  const fetchScan = fetchScanWith("getProgramAccounts");

  describe("entities/cluster/api/scan", () => {
    let unavailableHere: typeof import("@/shared/lib/report-button-failure").unavailableHere;

    beforeAll(async () => {
      ({ unavailableHere } = await import(
        "@/shared/lib/report-button-failure"
      ));
    });

    it("scans at confirmed, on the same endpoint, when the connection reads at processed", async () => {
      const used = await fetchScan(getConnectionFor("processed")(ENDPOINT))(
        async (connection) => connection
      );

      expect(used.commitment).toBe("confirmed");
      expect(used.rpcEndpoint).toBe(ENDPOINT);
    });

    it.each(["confirmed", "finalized"] as const)(
      "scans on the connection itself at %s",
      async (commitment) => {
        const connection = getConnectionFor(commitment)(ENDPOINT);

        expect(await fetchScan(connection)(async (used) => used)).toBe(
          connection
        );
      }
    );

    it("names the method when the RPC does not serve it", async () => {
      const refusal = Object.assign(new Error("Method not found"), {
        code: METHOD_NOT_FOUND,
      });
      const scan = vi.fn().mockRejectedValue(refusal);

      const failure = fetchScan(getConnectionFor("confirmed")(ENDPOINT))(scan);

      await expect(failure).rejects.toBeInstanceOf(UnservedMethodError);
      await expect(failure).rejects.toMatchObject({
        message:
          "This RPC does not support `getProgramAccounts`. Choose another endpoint in Settings.",
        cause: refusal,
        isPlain: true,
      });
      expect(unavailableHere(await failure.catch((e: unknown) => e))).toBe(
        "choose an RPC that supports `getProgramAccounts` in Settings"
      );
    });

    it("passes any other failure through as it came", async () => {
      const refusal = Object.assign(new Error("Too many requests"), {
        code: 429,
      });

      await expect(
        fetchScan(getConnectionFor("confirmed")(ENDPOINT))(() =>
          Promise.reject(refusal)
        )
      ).rejects.toBe(refusal);
    });
  });
}
