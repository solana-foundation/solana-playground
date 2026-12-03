import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { promisify } from "node:util";

import { gitEnv, readAt } from "./git.mjs";

const TMP_PREFIX = "quality-git-";
const GIT = "git";
// A commit in a fresh repository needs an identity and no signing key
const IDENTITY = [
  "-c",
  "user.name=t",
  "-c",
  "user.email=t@example.invalid",
  "-c",
  "commit.gpgsign=false",
];
const STEPS = {
  init: ["init", "--quiet"],
  commitEmpty: (message) => [
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    message,
  ],
  tag: (name) => ["tag", name],
  addAll: ["add", "."],
  commit: (message) => ["commit", "--quiet", "-m", message],
  localEnvVars: ["rev-parse", "--local-env-vars"],
};
const FIXTURE = {
  dir: "lists",
  file: "lists/excluded.txt",
  text: "fixture: A\n",
  without: "without",
  with: "with",
  head: "HEAD",
  badRef: "no-such-ref",
};
const HOOK_VALUE = "set-by-a-hook";
const PINNING_VAR = "GIT_DIR";

const root = fs.mkdtemp(path.join(os.tmpdir(), TMP_PREFIX));
after(async () => fs.rm(await root, { recursive: true, force: true }));

describe("quality git helpers", () => {
  it("reads a file at a ref, undefined on a ref without it, and fails on a bad ref", async () => {
    const dir = await root;
    const git = (args) =>
      promisify(execFile)(GIT, [...IDENTITY, ...args], {
        cwd: dir,
        env: gitEnv(),
      });
    await git(STEPS.init);
    await git(STEPS.commitEmpty(FIXTURE.without));
    await git(STEPS.tag(FIXTURE.without));
    await fs.mkdir(path.join(dir, FIXTURE.dir));
    await fs.writeFile(path.join(dir, FIXTURE.file), FIXTURE.text);
    await git(STEPS.addAll);
    await git(STEPS.commit(FIXTURE.with));
    const read = (ref) => readAt(dir, ref, FIXTURE.file);
    assert.equal(await read(FIXTURE.head), FIXTURE.text);
    assert.equal(await read(FIXTURE.without), undefined);
    await assert.rejects(read(FIXTURE.badRef));
  });

  it("strips every variable git lists as pinning a repository", async () => {
    const { stdout } = await promisify(execFile)(GIT, STEPS.localEnvVars, {
      env: gitEnv(),
    });
    const names = stdout.split("\n").filter(Boolean);
    assert.ok(names.includes(PINNING_VAR));
    const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
    for (const name of names) process.env[name] = HOOK_VALUE;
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
