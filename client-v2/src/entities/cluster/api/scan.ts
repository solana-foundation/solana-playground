import type { Connection } from "@solana/web3.js";

import { getConnectionFor } from "./connection";

/** JSON-RPC "Method not found": the RPC does not serve the method */
const METHOD_NOT_FOUND = -32601;

/** The account scans Agave v5.0 stops serving, as far as the page calls them */
type ScanMethod = "getProgramAccounts" | "getTokenAccountsByOwner";

/** The RPC does not serve `method`: a choice of the RPC's, which another endpoint may not share */
export class UnservedMethodError extends Error {
  /** Its message is written for the user, so it is shown as it is */
  readonly isPlain = true;

  constructor(readonly method: ScanMethod, cause: unknown) {
    super(
      `This RPC does not support \`${method}\`. Choose another endpoint in Settings.`,
      { cause }
    );
    this.name = "UnservedMethodError";
  }
}

/**
 * The connection an account scan goes through: `connection`, or the same
 * endpoint at `confirmed` when it reads at `processed`. Agave v5.0 leaves the
 * scans to an index (RPC 2.0), which by default refuses `processed`.
 */
const getScanConnection = (connection: Connection) =>
  connection.commitment === "processed"
    ? getConnectionFor("confirmed")(connection.rpcEndpoint)
    : connection;

/**
 * Run `scan` on the connection a scan by `method` can use.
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
  const { describe, it, expect, vi } = import.meta.vitest;

  const ENDPOINT = "https://scan.test";
  const fetchScan = fetchScanWith("getProgramAccounts");

  describe("entities/cluster/api/scan", () => {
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
      });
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
