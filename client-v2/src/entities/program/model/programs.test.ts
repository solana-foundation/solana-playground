import { afterEach, expect, it, vi } from "vitest";

import { fetchPrograms, isListingUnreachable, PROGRAMS_URL } from "./programs";

const program = {
  name: "drift-v2",
  description: "Perpetuals",
  repo: "https://github.com/drift-labs/protocol-v2",
  icon: "/drift.png",
  framework: "Anchor",
  categories: ["DeFi"],
};

/** `PROGRAMS_URL`'s answer: this body, with this status */
const answer = (body: unknown, status = 200) =>
  vi.spyOn(globalThis, "fetch").mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response);

/** An answer whose body is an HTML page, as the edge sends when it refuses */
const page = (status: number) =>
  vi.spyOn(globalThis, "fetch").mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      throw new SyntaxError(`Unexpected token '<', "<!DOCTYPE "...`);
    },
  } as unknown as Response);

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
  // A 200 page is the app's own fallback: the file is missing from the build
  page(200);

  const error = await fetchPrograms().catch((e: unknown) => e);
  expect(error).toBeInstanceOf(SyntaxError);
  expect(isListingUnreachable(error)).toBe(false);
});
