import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { promisify } from "node:util";

import { addedLines, parseExcluded, readExcludedAt } from "./exclude-list.mjs";

const root = fs.mkdtemp(path.join(os.tmpdir(), "exclude-list-"));
after(async () => fs.rm(await root, { recursive: true, force: true }));

describe("exclude list", () => {
  it("parses lines without comments, blanks, or trailing spaces", () => {
    assert.deepEqual(parseExcluded("# c\n\nfixture: A  \n"), ["fixture: A"]);
  });

  const cases = [
    ["a base branch without the list adds nothing", undefined, ["x"], []],
    ["a line the base lacks is added", ["x"], ["x", "y"], ["y"]],
    ["an allowed line is not added", ["x"], ["x", "allowed"], []],
    ["a removed line adds nothing", ["x", "y"], ["x"], []],
  ];
  for (const [title, base, head, expected] of cases) {
    it(title, () => {
      assert.deepEqual(addedLines(base, head, new Set(["allowed"])), expected);
    });
  }

  it("reads the list at a ref, undefined on a ref without it, and fails on a bad ref", async () => {
    const dir = await root;
    const git = (...args) =>
      promisify(execFile)(
        "git",
        [
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@example.invalid",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        { cwd: dir }
      );
    await git("init", "--quiet");
    await git("commit", "--quiet", "--allow-empty", "-m", "without");
    await git("tag", "without");
    await fs.mkdir(path.join(dir, "lists"));
    await fs.writeFile(
      path.join(dir, "lists/excluded.txt"),
      "# c\nfixture: A\n"
    );
    await git("add", ".");
    await git("commit", "--quiet", "-m", "with");
    const read = (ref) => readExcludedAt(dir, ref, "lists/excluded.txt");
    assert.deepEqual(await read("HEAD"), ["fixture: A"]);
    assert.equal(await read("without"), undefined);
    await assert.rejects(read("no-such-ref"));
  });
});
