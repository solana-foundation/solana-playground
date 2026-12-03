import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { promisify } from "node:util";

import { gitEnv, readAt } from "./git.mjs";

const root = fs.mkdtemp(path.join(os.tmpdir(), "quality-git-"));
after(async () => fs.rm(await root, { recursive: true, force: true }));

describe("quality git helpers", () => {
  it("reads a file at a ref, undefined on a ref without it, and fails on a bad ref", async () => {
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
        { cwd: dir, env: gitEnv() }
      );
    await git("init", "--quiet");
    await git("commit", "--quiet", "--allow-empty", "-m", "without");
    await git("tag", "without");
    await fs.mkdir(path.join(dir, "lists"));
    await fs.writeFile(path.join(dir, "lists/excluded.txt"), "fixture: A\n");
    await git("add", ".");
    await git("commit", "--quiet", "-m", "with");
    const read = (ref) => readAt(dir, ref, "lists/excluded.txt");
    assert.equal(await read("HEAD"), "fixture: A\n");
    assert.equal(await read("without"), undefined);
    await assert.rejects(read("no-such-ref"));
  });

  it("strips every variable git lists as pinning a repository", async () => {
    const { stdout } = await promisify(execFile)(
      "git",
      ["rev-parse", "--local-env-vars"],
      { env: gitEnv() }
    );
    const names = stdout.split("\n").filter(Boolean);
    assert.ok(names.includes("GIT_DIR"));
    const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
    for (const name of names) process.env[name] = "set-by-a-hook";
    try {
      const left = Object.keys(gitEnv()).filter((n) => names.includes(n));
      assert.deepEqual(left, []);
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});
