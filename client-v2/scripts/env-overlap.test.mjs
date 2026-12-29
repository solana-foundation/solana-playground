import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { overlap, overlapWith, parseEnv } from "./env-overlap.mjs";

const script = fileURLToPath(new URL("./env-overlap.mjs", import.meta.url));

test("parses dotenv lines, quotes and comments", () => {
  assert.deepEqual(
    parseEnv(
      "# comment\nA=1\nexport B=\"two words\"\nC='x=y'\n\nD=\nE = spaced\n"
    ),
    { A: "1", B: "two words", C: "x=y", D: "", E: "spaced" }
  );
});

test("names a value both sides hold, under the same name", () => {
  assert.deepEqual(
    overlap(
      { GITHUB_CLIENT_SECRET: "gh-shared-secret" },
      { GITHUB_CLIENT_SECRET: "gh-shared-secret" }
    ),
    [["GITHUB_CLIENT_SECRET", "GITHUB_CLIENT_SECRET"]]
  );
});

// The proxy secret on a preview equal to production's AUTH_SECRET would let a
// preview's holder sign production's cookies
test("names a value both sides hold under different names", () => {
  assert.deepEqual(
    overlap(
      { AUTH_OAUTH_PROXY_SECRET: "one-secret-value" },
      { AUTH_SECRET: "one-secret-value" }
    ),
    [["AUTH_OAUTH_PROXY_SECRET", "AUTH_SECRET"]]
  );
});

test("ignores public names, flags and empty values", () => {
  assert.deepEqual(
    overlap(
      {
        REACT_APP_SERVER_URL: "https://api.solpg.io",
        VERCEL_GIT_REPO_SLUG: "solana-playground",
        SYNC_ENABLED: "true",
        DEBUG: "0",
        GITHUB_CLIENT_SECRET: "",
      },
      {
        REACT_APP_SERVER_URL: "https://api.solpg.io",
        VERCEL_GIT_REPO_SLUG: "solana-playground",
        SYNC_ENABLED: "true",
        DEBUG: "0",
        GITHUB_CLIENT_SECRET: "",
      }
    ),
    []
  );
});

test("ignores the allowed names", () => {
  assert.deepEqual(
    overlapWith(new Set(["PG_BUILD_SERVER_URL"]))(
      { PG_BUILD_SERVER_URL: "https://build.example" },
      { PG_BUILD_SERVER_URL: "https://build.example" }
    ),
    []
  );
});

// `vercel env pull` quotes every value and may end lines with \r
test("parses the format vercel env pull writes", () => {
  assert.deepEqual(parseEnv('A=""\r\nB="v"\r\n'), { A: "", B: "v" });
});

test("compares a quoted value with the same value unquoted", () => {
  assert.deepEqual(
    overlap(parseEnv('K="same-value-1"\n'), parseEnv("K=same-value-1\n")),
    [["K", "K"]]
  );
});

test("compares a Vercel name that holds a token", () => {
  assert.deepEqual(
    overlap({ VERCEL_TOKEN: "tok-123456" }, { VERCEL_TOKEN: "tok-123456" }),
    [["VERCEL_TOKEN", "VERCEL_TOKEN"]]
  );
});

const root = mkdtempSync(path.join(tmpdir(), "env-overlap-"));
after(() => rmSync(root, { recursive: true, force: true }));

const files = (a, b) => {
  const dir = mkdtempSync(path.join(root, "case-"));
  const [pa, pb] = [path.join(dir, "a.env"), path.join(dir, "b.env")];
  writeFileSync(pa, a);
  writeFileSync(pb, b);
  return [pa, pb];
};

test("client-v2-preview-sign-in: A shared secret", () => {
  const res = spawnSync(
    process.execPath,
    [
      script,
      ...files(
        "GITHUB_CLIENT_SECRET=s3cr3t-value\n",
        "GITHUB_CLIENT_SECRET=s3cr3t-value\n"
      ),
    ],
    { encoding: "utf8" }
  );
  assert.equal(res.status, 1);
  assert.match(
    res.stdout + res.stderr,
    /GITHUB_CLIENT_SECRET.*GITHUB_CLIENT_SECRET/
  );
  assert.doesNotMatch(res.stdout + res.stderr, /s3cr3t/);
});

test("compares when run through a symlink", () => {
  const link = path.join(root, "linked-overlap.mjs");
  symlinkSync(script, link);
  const res = spawnSync(
    process.execPath,
    [link, ...files("A=one-value\n", "A=one-value\n")],
    { encoding: "utf8" }
  );
  assert.equal(res.status, 1);
});

test("exits 0 when nothing overlaps", () => {
  const res = spawnSync(
    process.execPath,
    [script, ...files("A=one-value\n", "A=other-value\n")],
    { encoding: "utf8" }
  );
  assert.equal(res.status, 0);
  assert.match(res.stdout, /0 shared value\(s\)/);
});

// Exit 1 means "found an overlap"; a file that could not be compared is 2
for (const [label, a] of [
  ["empty", ""],
  ["holds no entry", "# only a comment\n"],
]) {
  test(`exits 2 when a file is ${label}`, () => {
    const res = spawnSync(
      process.execPath,
      [script, ...files(a, "A=x-value\n")],
      {
        encoding: "utf8",
      }
    );
    assert.equal(res.status, 2);
    assert.match(res.stderr, /nothing to compare/);
  });
}

test("exits 2 naming a file it cannot read", () => {
  const [, b] = files("", "A=x-value\n");
  const res = spawnSync(process.execPath, [script, "/nonexistent/p.env", b], {
    encoding: "utf8",
  });
  assert.equal(res.status, 2);
  assert.match(res.stderr, /\/nonexistent\/p\.env: cannot read \(ENOENT\)/);
});

test("--allow takes a comma-separated list", () => {
  const [a, b] = files(
    "URL_A=https://x.example\nURL_B=https://y.example\n",
    "URL_A=https://x.example\nURL_B=https://y.example\n"
  );
  const allowed = spawnSync(
    process.execPath,
    [script, "--allow", "URL_A,URL_B", a, b],
    { encoding: "utf8" }
  );
  assert.equal(allowed.status, 0);
  // The control: without the list, the same files overlap
  const control = spawnSync(process.execPath, [script, a, b], {
    encoding: "utf8",
  });
  assert.equal(control.status, 1);
});

test("exits 3 naming the empty values it could not compare", () => {
  const res = spawnSync(
    process.execPath,
    [script, ...files("A=one-value\nSECRET_X=\n", "A=other-value\n")],
    { encoding: "utf8" }
  );
  assert.equal(res.status, 3);
  assert.match(res.stdout, /not compared, empty in .*a\.env: SECRET_X/);
});
