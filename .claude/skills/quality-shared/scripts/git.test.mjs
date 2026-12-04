import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BASE,
  commit,
  commitBase,
  gitIn,
  tempRoots,
  writeAll,
} from "./fixture.mjs";
import { gitEnv, readAt } from "./git.mjs";

const FILE = { "lists/excluded.txt": "fixture: A\n" };
const [[PATH, TEXT]] = Object.entries(FILE);
const LOCAL_ENV_VARS = ["rev-parse", "--local-env-vars"];
const HOOK_VALUE = "set-by-a-hook";
const PINNING_VAR = "GIT_DIR";

const nextRoot = tempRoots("quality-git-");

describe("quality git helpers", () => {
  it("reads a file at a ref, undefined on a ref without it, and fails on a bad ref", async () => {
    const dir = await nextRoot();
    await commitBase(dir);
    await writeAll(dir, FILE);
    await commit(dir, "with");
    const read = (ref) => readAt(dir, ref, PATH);
    assert.equal(await read("HEAD"), TEXT);
    assert.equal(await read(BASE), undefined);
    await assert.rejects(read("no-such-ref"));
  });

  it("strips every variable git lists as pinning a repository", async () => {
    const { stdout } = await gitIn(await nextRoot())(...LOCAL_ENV_VARS);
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
