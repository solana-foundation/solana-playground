// A file of its own: the page's `fetch` is read when the module loads, so it is stubbed before the import
import { describe, expect, it, vi } from "vitest";

import { TEST_ENDPOINT } from "@/test-utils/endpoints.mjs";

describe("entities/cluster/api/connection on the page's fetch", () => {
  it.each(["getConnectionFor", "getUnretriedConnectionFor"] as const)(
    "keeps a blockhash refusal the RPC names only in data.err, on %s",
    async (name) => {
      // As production answered on 2026-12-25
      const refusal =
        '{"jsonrpc":"2.0","id":"1","error":{"code":-32002,"message":"Transaction simulation failed","data":{"err":"BlockhashNotFound","logs":[]}}}';
      vi.stubGlobal("fetch", async () => new Response(refusal));
      vi.resetModules();
      const connections = await import("./connection");
      const connection = connections[name]("confirmed")(TEST_ENDPOINT.DEVNET);

      await expect(
        connection.sendEncodedTransaction("AQID")
      ).rejects.toMatchObject({
        transactionMessage:
          "Transaction simulation failed: Blockhash not found",
      });
    }
  );
});
