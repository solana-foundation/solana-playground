import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { CONFIG_FILE } from "../../quality-gates/scripts/config.mjs";
import { gitEnv } from "../../quality-shared/scripts/git.mjs";
import { run } from "./spec-tests.mjs";

const TMP_PREFIX = "spec-tests-";
const CAPABILITY = "fixture-capability";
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
const SPEC_FILE = `${CONFIG.layout.specs.main}/${CAPABILITY}/spec.md`;
const TEST_DIR = "client-v2/scripts";
const TEST_FILE = `${TEST_DIR}/fixture.test.mjs`;
const BASE = "base";
const ARGS = {
  pairs: ["--pairs"],
  pairsAgainstBase: ["--pairs", "--base", BASE],
};
const GIT = "git";
// A commit in a fresh repository needs an identity and no signing key
const IDENTITY = (name) => [
  "-c",
  `user.name=${name}`,
  "-c",
  `user.email=${name}@example.invalid`,
  "-c",
  "commit.gpgsign=false",
];
const STEPS = {
  init: ["init", "--quiet"],
  addAll: ["add", "."],
  commitEmpty: (message) => [
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    message,
  ],
  tag: (name) => ["tag", name],
};
const testLine = (name, body = "") =>
  `it("${CAPABILITY}: ${name}", () => {${body}});\n`;

const root = fs.mkdtemp(path.join(os.tmpdir(), TMP_PREFIX));
after(async () => fs.rm(await root, { recursive: true, force: true }));

const writeUnder = (dir) => async (rel, text) => {
  const full = path.join(dir, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, text);
};

const layout = async (dir, { spec, titles }) => {
  const write = writeUnder(dir);
  await write(CONFIG_FILE, JSON.stringify(CONFIG));
  await write(SPEC_FILE, spec);
  await write(TEST_FILE, titles.map((t) => testLine(t)).join(""));
};

const gitRepo = async (name, baseLayout) => {
  const dir = path.join(await root, name);
  await fs.mkdir(dir, { recursive: true });
  const git = (args) =>
    promisify(execFile)(GIT, [...IDENTITY("t"), ...args], {
      cwd: dir,
      env: gitEnv(),
    });
  await git(STEPS.init);
  if (baseLayout) await layout(dir, baseLayout);
  await git(STEPS.addAll);
  await git(STEPS.commitEmpty(BASE));
  await git(STEPS.tag(BASE));
  return dir;
};

describe("spec:coverage under a git hook", () => {
  const OUTER = {
    dir: "hook-outer",
    user: "o",
    message: "outer",
    git: ".git",
    index: "index",
  };
  const INNER = {
    dir: "hooked",
    spec: "#### Scenario: Tested\n",
    title: "Tested",
  };
  const STATE = {
    head: ["rev-parse", "HEAD"],
    count: ["rev-list", "--count", "--all"],
    tags: ["tag", "--list"],
    bare: ["config", "--get", "core.bare"],
    index: ["ls-files", "--stage"],
  };

  // A hook exports GIT_DIR, which outranks a child's working directory: a test's
  // `git init`/`commit`/`tag` in its temporary folder then wrote to the pushing
  // repository (core.bare=true, commits by "t", a `base` tag). The hook's
  // repository here is a throwaway one, so a regression damages nothing.
  it("leaves the repository of GIT_DIR untouched", async () => {
    const outer = path.join(await root, OUTER.dir);
    await fs.mkdir(outer, { recursive: true });
    const outerGit = async (args) =>
      (
        await promisify(execFile)(GIT, [...IDENTITY(OUTER.user), ...args], {
          cwd: outer,
          env: gitEnv(),
        })
      ).stdout.trim();
    await outerGit(STEPS.init);
    await outerGit(STEPS.commitEmpty(OUTER.message));
    const state = async () =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(STATE).map(async ([name, args]) => [
            name,
            await outerGit(args),
          ])
        )
      );
    const before = await state();

    // Mutates process.env across awaits: safe because node:test runs this file's tests serially
    const hook = {
      GIT_DIR: path.join(outer, OUTER.git),
      GIT_WORK_TREE: outer,
      GIT_INDEX_FILE: path.join(outer, OUTER.git, OUTER.index),
    };
    const saved = Object.fromEntries(
      Object.keys(hook).map((name) => [name, process.env[name]])
    );
    Object.assign(process.env, hook);
    let result;
    try {
      const dir = await gitRepo(INNER.dir, {
        spec: INNER.spec,
        titles: [INNER.title],
      });
      await layout(dir, {
        spec: INNER.spec,
        titles: [INNER.title, INNER.title],
      });
      result = await run(dir, ARGS.pairsAgainstBase);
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
  const FIXTURE = {
    dir: "pairs-all",
    spec: "#### Scenario: Open\n#### Scenario: Tested\n#### Scenario: Third\n",
    titles: ["Third", "Tested"],
  };
  const ROWS = [
    `${CAPABILITY}: Tested\t${SPEC_FILE}:2\t${TEST_FILE}:2`,
    `${CAPABILITY}: Third\t${SPEC_FILE}:3\t${TEST_FILE}:1`,
  ];

  describe("WHEN `yarn spec:coverage --pairs` runs without `--base`", () => {
    let result;
    before(async () => {
      const dir = path.join(await root, FIXTURE.dir);
      await layout(dir, FIXTURE);
      result = await run(dir, ARGS.pairs);
    });
    it("THEN prints a row for every scenario that has a test", () => {
      assert.equal(result.code, 0);
      assert.deepEqual(result.output.split("\n"), ROWS);
    });
  });
});

// A scenario `openspec/specs/` and an active change both hold
const CHANGE_SPEC_FILE = `${CONFIG.layout.specs.changes}/fixture-change/specs/${CAPABILITY}/spec.md`;
const DELTA_HEADING = "## MODIFIED Requirements\n";
const scenarioBlock = (name, clause) =>
  `#### Scenario: ${name}\n- **WHEN** ${clause}\n`;
const specColumn = (output) =>
  Object.fromEntries(
    output.split("\n").map((row) => {
      const [key, spec] = row.split("\t");
      return [key, spec];
    })
  );

describe("scenario-tests: A rewritten copy of a scenario", () => {
  const FIXTURE = {
    dir: "pairs-rewritten-copy",
    inChange: "Rewritten in the change",
    inMain: "Rewritten in the main spec",
    clauseBefore: "before",
    clauseAfter: "after",
  };
  const specs = (changeClause, mainClause) => ({
    [SPEC_FILE]:
      scenarioBlock(FIXTURE.inChange, FIXTURE.clauseBefore) +
      scenarioBlock(FIXTURE.inMain, mainClause),
    [CHANGE_SPEC_FILE]:
      DELTA_HEADING +
      scenarioBlock(FIXTURE.inChange, changeClause) +
      scenarioBlock(FIXTURE.inMain, FIXTURE.clauseBefore),
  });
  // The change's copy of the first scenario starts at its line 2; the main spec's copy of the second at its line 3
  const EXPECTED = {
    [`${CAPABILITY}: ${FIXTURE.inChange}`]: `${CHANGE_SPEC_FILE}:2`,
    [`${CAPABILITY}: ${FIXTURE.inMain}`]: `${SPEC_FILE}:3`,
  };

  describe("WHEN `yarn spec:coverage --pairs --base <ref>` runs on a branch that rewrites one copy of a scenario that `openspec/specs/` and an active change both hold", () => {
    let result;
    before(async () => {
      const dir = path.join(await root, FIXTURE.dir);
      const write = writeUnder(dir);
      const writeSpecs = async (files) => {
        for (const [rel, text] of Object.entries(files)) await write(rel, text);
      };
      await write(CONFIG_FILE, JSON.stringify(CONFIG));
      await write(
        TEST_FILE,
        testLine(FIXTURE.inChange) + testLine(FIXTURE.inMain)
      );
      await writeSpecs(specs(FIXTURE.clauseBefore, FIXTURE.clauseBefore));
      await gitRepo(FIXTURE.dir);
      await writeSpecs(specs(FIXTURE.clauseAfter, FIXTURE.clauseAfter));
      result = await run(dir, ARGS.pairsAgainstBase);
    });
    it("THEN prints the row with the rewritten copy's spec file and line", () => {
      assert.equal(result.code, 0);
      assert.deepEqual(specColumn(result.output), EXPECTED);
    });
  });
});

describe("scenario-tests: A scenario an active change holds", () => {
  const FIXTURE = { dir: "pairs-change-copy", name: "Held twice" };
  const BLOCK = scenarioBlock(FIXTURE.name, FIXTURE.name);
  const EXPECTED = {
    [`${CAPABILITY}: ${FIXTURE.name}`]: `${CHANGE_SPEC_FILE}:2`,
  };

  describe("WHEN `yarn spec:coverage --pairs` runs without `--base` over a scenario that `openspec/specs/` and an active change both hold", () => {
    let result;
    before(async () => {
      const dir = path.join(await root, FIXTURE.dir);
      await layout(dir, { spec: BLOCK, titles: [FIXTURE.name] });
      await writeUnder(dir)(CHANGE_SPEC_FILE, DELTA_HEADING + BLOCK);
      result = await run(dir, ARGS.pairs);
    });
    it("THEN prints the row with the active change's spec file and line", () => {
      assert.equal(result.code, 0);
      assert.deepEqual(specColumn(result.output), EXPECTED);
    });
  });
});

describe("scenario-tests: The pairs of a branch", () => {
  const FIXTURE = {
    dir: "pairs-branch",
    reworded: "Reworded",
    retested: "Retested",
    unchanged: "Unchanged",
    clauseBefore: "before",
    clauseAfter: "after",
    newBody: " assert.ok(true); ",
  };
  const spec = (clause) =>
    `#### Scenario: Reworded\n- **WHEN** ${clause}\n#### Scenario: Retested\n#### Scenario: Unchanged\n`;
  const testFile = (name) => `${TEST_DIR}/${name.toLowerCase()}.test.mjs`;
  const KEYS = [
    `${CAPABILITY}: ${FIXTURE.retested}`,
    `${CAPABILITY}: ${FIXTURE.reworded}`,
  ];

  describe("WHEN `yarn spec:coverage --pairs --base <ref>` runs on a branch that changes one scenario's text and the test file of one other scenario", () => {
    let result;
    before(async () => {
      const dir = path.join(await root, FIXTURE.dir);
      const write = writeUnder(dir);
      const test = (name, body) => write(testFile(name), testLine(name, body));
      await write(CONFIG_FILE, JSON.stringify(CONFIG));
      await write(SPEC_FILE, spec(FIXTURE.clauseBefore));
      await test(FIXTURE.reworded);
      await test(FIXTURE.retested);
      await test(FIXTURE.unchanged);
      await gitRepo(FIXTURE.dir);
      await write(SPEC_FILE, spec(FIXTURE.clauseAfter));
      await test(FIXTURE.retested, FIXTURE.newBody);
      result = await run(dir, ARGS.pairsAgainstBase);
    });
    it("THEN prints a row for each of the two scenarios and no other row", () => {
      assert.equal(result.code, 0);
      assert.deepEqual(
        result.output.split("\n").map((row) => row.split("\t")[0]),
        KEYS
      );
    });
  });
});
