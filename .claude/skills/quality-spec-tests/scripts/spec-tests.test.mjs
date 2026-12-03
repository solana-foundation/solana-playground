import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { gitEnv } from "../../quality-shared/scripts/git.mjs";
import { run } from "./spec-tests.mjs";

const root = fs.mkdtemp(path.join(os.tmpdir(), "spec-tests-"));
after(async () => fs.rm(await root, { recursive: true, force: true }));

const writeUnder = (dir) => async (rel, text) => {
  const full = path.join(dir, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, text);
};

const CONFIG = {
  layout: {
    specs: {
      main: "openspec/specs",
      changes: "openspec/changes",
      archive: "openspec/changes/archive",
    },
    tests: [{ dir: "client-v2", include: ["scripts/**/*.test.mjs"] }],
  },
};

const layout = async (dir, { spec, titles }) => {
  const write = writeUnder(dir);
  await write("quality.config.json", JSON.stringify(CONFIG));
  await write("openspec/specs/fixture-capability/spec.md", spec);
  await write(
    "client-v2/scripts/fixture.test.mjs",
    titles.map((t) => `it("fixture-capability: ${t}", () => {});\n`).join("")
  );
};

const gitRepo = async (name, baseLayout) => {
  const dir = path.join(await root, name);
  await fs.mkdir(dir, { recursive: true });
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
  if (baseLayout) await layout(dir, baseLayout);
  await git("add", ".");
  await git("commit", "--quiet", "--allow-empty", "-m", "base");
  await git("tag", "base");
  return dir;
};

describe("spec:coverage under a git hook", () => {
  // A hook exports GIT_DIR, which outranks a child's working directory: a test's
  // `git init`/`commit`/`tag` in its temporary folder then wrote to the pushing
  // repository (core.bare=true, commits by "t", a `base` tag). The hook's
  // repository here is a throwaway one, so a regression damages nothing.
  it("leaves the repository of GIT_DIR untouched", async () => {
    const outer = path.join(await root, "hook-outer");
    await fs.mkdir(outer, { recursive: true });
    const outerGit = async (...args) =>
      (
        await promisify(execFile)("git", ["-C", outer, ...args], {
          env: gitEnv(),
        })
      ).stdout.trim();
    await outerGit("init", "--quiet");
    await outerGit(
      "-c",
      "user.name=o",
      "-c",
      "user.email=o@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "outer"
    );
    const state = async () => ({
      head: await outerGit("rev-parse", "HEAD"),
      count: await outerGit("rev-list", "--count", "--all"),
      tags: await outerGit("tag", "--list"),
      bare: await outerGit("config", "--get", "core.bare"),
      index: await outerGit("ls-files", "--stage"),
    });
    const before = await state();

    // Mutates process.env across awaits: safe because node:test runs this file's tests serially
    const hook = {
      GIT_DIR: path.join(outer, ".git"),
      GIT_WORK_TREE: outer,
      GIT_INDEX_FILE: path.join(outer, ".git", "index"),
    };
    const saved = Object.fromEntries(
      Object.keys(hook).map((name) => [name, process.env[name]])
    );
    Object.assign(process.env, hook);
    let result;
    try {
      const spec = "#### Scenario: Tested\n";
      const dir = await gitRepo("hooked", { spec, titles: ["Tested"] });
      await layout(dir, { spec, titles: ["Tested", "Tested"] });
      result = await run(dir, ["--pairs", "--base", "base"]);
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }

    // The base is read from the temporary repository, so the changed test file yields both of its rows
    assert.equal(result.output.split("\n").length, 2, result.output);
    assert.deepEqual(await state(), before);
  });
});

describe("scenario-tests: Every pair", () => {
  describe("WHEN `yarn spec:coverage --pairs` runs without `--base`", () => {
    let result;
    before(async () => {
      const dir = path.join(await root, "pairs-all");
      await layout(dir, {
        spec: "#### Scenario: Open\n#### Scenario: Tested\n#### Scenario: Third\n",
        titles: ["Third", "Tested"],
      });
      result = await run(dir, ["--pairs"]);
    });
    it("THEN prints a row for every scenario that has a test", () => {
      assert.equal(result.code, 0);
      assert.deepEqual(result.output.split("\n"), [
        "fixture-capability: Tested\topenspec/specs/fixture-capability/spec.md:2\tclient-v2/scripts/fixture.test.mjs:2",
        "fixture-capability: Third\topenspec/specs/fixture-capability/spec.md:3\tclient-v2/scripts/fixture.test.mjs:1",
      ]);
    });
  });
});

describe("scenario-tests: The pairs of a branch", () => {
  describe("WHEN `yarn spec:coverage --pairs --base <ref>` runs on a branch that changes one scenario's text and the test file of one other scenario", () => {
    let result;
    before(async () => {
      const dir = path.join(await root, "pairs-branch");
      const write = writeUnder(dir);
      const spec = (clause) =>
        `#### Scenario: Reworded\n- **WHEN** ${clause}\n#### Scenario: Retested\n#### Scenario: Unchanged\n`;
      const test = (name, body = "") =>
        write(
          `client-v2/scripts/${name.toLowerCase()}.test.mjs`,
          `it("fixture-capability: ${name}", () => {${body}});\n`
        );
      await write("quality.config.json", JSON.stringify(CONFIG));
      await write("openspec/specs/fixture-capability/spec.md", spec("before"));
      await test("Reworded");
      await test("Retested");
      await test("Unchanged");
      await gitRepo("pairs-branch");
      await write("openspec/specs/fixture-capability/spec.md", spec("after"));
      await test("Retested", " assert.ok(true); ");
      result = await run(dir, ["--pairs", "--base", "base"]);
    });
    it("THEN prints a row for each of the two scenarios and no other row", () => {
      assert.equal(result.code, 0);
      assert.deepEqual(
        result.output.split("\n").map((row) => row.split("\t")[0]),
        ["fixture-capability: Retested", "fixture-capability: Reworded"]
      );
    });
  });
});
