import { isNetworkFailure } from "@/shared/lib/ai";
import type { EdgeMarks } from "@/shared/lib/edge-refusal";
import { getEdgeMarks, isEdgeRefusal } from "@/shared/lib/edge-refusal";

/** Where the ecosystem programs are listed, `public/programs/programs.json` */
export const PROGRAMS_URL = "/programs/programs.json";

/** One entry of `PROGRAMS_URL` */
export interface ProgramListing {
  name: string;
  description: string;
  repo: string;
  icon: string;
  framework: string;
  categories: string[];
}

const STRING_FIELDS = ["name", "description", "repo", "icon", "framework"];

const isListing = (entry: unknown): entry is ProgramListing => {
  if (typeof entry !== "object" || entry === null) return false;
  const fields = entry as Record<string, unknown>;
  return (
    STRING_FIELDS.every((f) => typeof fields[f] === "string") &&
    Array.isArray(fields.categories) &&
    fields.categories.every((c) => typeof c === "string")
  );
};

/** The edge turned this client away from the listing, leaving these marks */
class ListingRefused extends Error {
  override name = "ListingRefused";

  constructor(message: string, readonly marks: EdgeMarks) {
    super(message);
  }
}

/** The edge's marks when `fetchPrograms` failed on its refusal, else none */
export const listingRefusal = (error: unknown): EdgeMarks | undefined =>
  error instanceof ListingRefused ? error.marks : undefined;

/**
 * Whether `fetchPrograms` failed for a reason outside the deployment: the
 * edge refused this client, or the connection dropped. The gallery shows its
 * failure either way; only a failure of ours is news for the team.
 */
export const isListingUnreachable = (error: unknown) =>
  error instanceof ListingRefused || isNetworkFailure(error);

/**
 * The listing, checked: a body that is not a list of complete entries
 * rejects, so a caller shows its failure instead of rendering a shape it
 * cannot read
 */
export const fetchPrograms = async (): Promise<ProgramListing[]> => {
  const res = await fetch(PROGRAMS_URL);
  // A refused answer is the edge's HTML page: never parsed as the listing
  if (isEdgeRefusal(res.status)) {
    throw new ListingRefused(
      `${PROGRAMS_URL}: ${res.status}`,
      getEdgeMarks(res.headers)
    );
  }
  if (!res.ok) throw new Error(`${PROGRAMS_URL}: ${res.status}`);
  const body: unknown = await res.json();
  if (!Array.isArray(body)) {
    throw new Error(`${PROGRAMS_URL} is not a list of programs`);
  }
  const bad = body.findIndex((entry) => !isListing(entry));
  if (bad !== -1) {
    throw new Error(`${PROGRAMS_URL}: entry ${bad} is not a program`);
  }
  return body;
};

if (import.meta.vitest) {
  const { afterEach, describe, expect, it, vi } = import.meta.vitest;

  describe("entities/program/model/programs", () => {
    const program = {
      name: "drift-v2",
      description: "Perpetuals",
      repo: "https://github.com/drift-labs/protocol-v2",
      icon: "/drift.png",
      framework: "Anchor",
      categories: ["DeFi"],
    };

    /** `PROGRAMS_URL`'s answer: a 200 with this body */
    const answer = (body: unknown) =>
      vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => body,
      } as Response);

    /** An answer with these headers whose body is an HTML page, as the edge sends when it refuses */
    const pageWith = (headers: Headers) => (status: number) =>
      vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: status >= 200 && status < 300,
        status,
        headers,
        json: async () => {
          throw new SyntaxError(`Unexpected token '<', "<!DOCTYPE "...`);
        },
      } as unknown as Response);
    const page = pageWith(new Headers());

    afterEach(() => vi.restoreAllMocks());
    it("reads the listing", async () => {
      const spy = answer([program]);

      expect(await fetchPrograms()).toEqual([program]);
      expect(spy).toHaveBeenCalledWith(PROGRAMS_URL);
    });

    it("refuses a body that is not a list", async () => {
      answer({ error: "upstream" });

      await expect(fetchPrograms()).rejects.toThrow(/not a list of programs/);
    });

    it("refuses an entry missing a field the pages read", async () => {
      const noCategories = {
        name: program.name,
        description: program.description,
        repo: program.repo,
        icon: program.icon,
        framework: program.framework,
      };
      answer([program, noCategories]);

      await expect(fetchPrograms()).rejects.toThrow(/entry 1/);
    });

    it.each([403, 429])(
      "reads an edge refusal (%i) as unreachable, without parsing its page",
      async (status) => {
        page(status);

        const error = await fetchPrograms().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(Error);
        expect(String(error)).toContain(`${PROGRAMS_URL}: ${status}`);
        expect(isListingUnreachable(error)).toBe(true);
      }
    );

    it("keeps the edge's marks on a refusal, and none on another failure", async () => {
      pageWith(new Headers({ "x-vercel-mitigated": "deny", server: "Vercel" }))(
        403
      );
      const refused = await fetchPrograms().catch((e: unknown) => e);
      expect(listingRefusal(refused)).toEqual({
        mitigated: "deny",
        edge_server: "vercel",
      });

      page(500);
      const failed = await fetchPrograms().catch((e: unknown) => e);
      expect(listingRefusal(failed)).toBeUndefined();
    });

    it("reads a dropped connection as unreachable", async () => {
      vi.spyOn(globalThis, "fetch").mockRejectedValue(
        new TypeError("Failed to fetch")
      );

      const error = await fetchPrograms().catch((e: unknown) => e);
      expect(isListingUnreachable(error)).toBe(true);
    });

    it("reads any other failed status as ours, not unreachable", async () => {
      page(500);

      const error = await fetchPrograms().catch((e: unknown) => e);
      expect(String(error)).toContain(`${PROGRAMS_URL}: 500`);
      expect(isListingUnreachable(error)).toBe(false);
    });

    it("reads a listing that is not JSON as ours, not unreachable", async () => {
      // Ours to fix whatever served it, such as a rewrite that caught the path
      page(200);

      const error = await fetchPrograms().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(SyntaxError);
      expect(isListingUnreachable(error)).toBe(false);
    });
  });
}
