/**
 * Whether a status is the hosting edge turning this client away, not the app
 * failing: the Vercel Firewall answers a rate limit with 429, and a deny, or a
 * challenge a page's `fetch` cannot pass, with 403 and an HTML page of its own
 * (SOLANA-PLAYGROUND-1W, -2Y). Read it only where no route of ours answers
 * either status, such as a static file or `GET /api/ai/status`.
 */
export const isEdgeRefusal = (status: number) =>
  status === 403 || status === 429;

/**
 * What the Firewall's `x-vercel-mitigated` header says it did: denied the
 * request, challenged it, something else, or nothing (`none`, no header)
 */
export type EdgeMitigation = "deny" | "challenge" | "other" | "none";

/** Who the `server` header says answered: Vercel, someone else, or nobody said */
export type EdgeServer = "vercel" | "other" | "none";

/**
 * The marks the edge leaves on a refusal, as telemetry counts them. Whether
 * every Firewall refusal carries `x-vercel-mitigated` is not confirmed; these
 * counts are how to find out, and then whether `isEdgeRefusal` can require
 * it. Each is a fixed word, never the header's raw text.
 */
export type EdgeMarks = {
  mitigated: EdgeMitigation;
  edge_server: EdgeServer;
};

/** A header's value, trimmed and lower-cased, or `undefined` when absent or empty */
const headerOf = (headers: Headers, name: string) =>
  headers.get(name)?.trim().toLowerCase() || undefined;

const mitigationOf = (value: string | undefined): EdgeMitigation => {
  if (!value) return "none";
  return value === "deny" || value === "challenge" ? value : "other";
};

const serverOf = (value: string | undefined): EdgeServer => {
  if (!value) return "none";
  return value === "vercel" ? "vercel" : "other";
};

/**
 * Whether the edge marked its refusal with `x-vercel-mitigated`. The refusal
 * events carry it in their name (`_mitigated` or `_plain`), because GA4 shows
 * an event's name without a custom dimension registered for its fields
 */
export const isMitigated = (marks: EdgeMarks) => marks.mitigated !== "none";

/** The edge's marks on a response's headers */
export const getEdgeMarks = (headers: Headers): EdgeMarks => ({
  mitigated: mitigationOf(headerOf(headers, "x-vercel-mitigated")),
  edge_server: serverOf(headerOf(headers, "server")),
});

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

    it("reads the Firewall's marks as fixed words", () => {
      expect(
        getEdgeMarks(
          new Headers({ "x-vercel-mitigated": "deny", server: "Vercel" })
        )
      ).toEqual({ mitigated: "deny", edge_server: "vercel" });
      expect(
        getEdgeMarks(new Headers({ "x-vercel-mitigated": "challenge" }))
      ).toEqual({ mitigated: "challenge", edge_server: "none" });
    });

    it("reads an unknown value as other and a missing header as none", () => {
      expect(
        getEdgeMarks(
          new Headers({ "x-vercel-mitigated": "rate-limit", server: "nginx" })
        )
      ).toEqual({ mitigated: "other", edge_server: "other" });
      expect(getEdgeMarks(new Headers())).toEqual({
        mitigated: "none",
        edge_server: "none",
      });
    });

    it("reads any x-vercel-mitigated value as marked, and none as plain", () => {
      expect(isMitigated({ mitigated: "deny", edge_server: "none" })).toBe(
        true
      );
      expect(isMitigated({ mitigated: "other", edge_server: "vercel" })).toBe(
        true
      );
      expect(isMitigated({ mitigated: "none", edge_server: "vercel" })).toBe(
        false
      );
    });
  });
}
