/**
 * Whether a status is the hosting edge turning this client away, not the app
 * failing: the Vercel Firewall answers a rate limit with 429, and a deny, or a
 * challenge a page's `fetch` cannot pass, with 403 and an HTML page of its own
 * (SOLANA-PLAYGROUND-1W, -2Y). Read it only where no route of ours answers
 * either status, such as a static file or `GET /api/ai/status`.
 */
export const isEdgeRefusal = (status: number) =>
  status === 403 || status === 429;

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("shared/lib/edge-refusal", () => {
    it("reads a 403 and a 429 as the edge refusing", () => {
      expect(isEdgeRefusal(403)).toBe(true);
      expect(isEdgeRefusal(429)).toBe(true);
    });

    it("reads any other status as not one", () => {
      for (const status of [200, 401, 404, 500, 503]) {
        expect(isEdgeRefusal(status)).toBe(false);
      }
    });
  });
}
