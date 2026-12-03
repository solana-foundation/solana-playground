import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { promisify } from "node:util";

import { CONFIG_FILE } from "../../quality-gates/scripts/config.mjs";
import {
  extractScenarios,
  extractTestTitles,
  keyOf,
  readScenarios,
  readTestTitles,
  run,
} from "./spec-tests.mjs";

const TMP_PREFIX = "spec-tests-unit-";
const CAPABILITY = "fixture-capability";
const SPEC = `## ADDED Requirements

### Requirement: A theme survives a reload

#### Scenario: A saved Dracula theme
- WHEN the page reloads

#### Scenario: Switching with the keyboard (manual)

## REMOVED Requirements

#### Scenario: Gone with the old picker
`;

const root = fs.mkdtemp(path.join(os.tmpdir(), TMP_PREFIX));
after(async () => fs.rm(await root, { recursive: true, force: true }));

const writeUnder = (dir) => async (rel, text) => {
  const full = path.join(dir, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, text);
};

const titled = (letter) => `describe("${CAPABILITY}: ${letter}", () => {});\n`;
const key = (name) => keyOf({ capability: CAPABILITY, name });

describe("spec:coverage", () => {
  it("reads scenarios with their (manual) mark and skips REMOVED ones", () => {
    const got = extractScenarios(SPEC, CAPABILITY);
    assert.deepEqual(
      got.map((s) => [s.name, s.manual, s.line]),
      [
        ["A saved Dracula theme", false, 5],
        ["Switching with the keyboard", true, 8],
      ]
    );
  });

  const SOURCE = `
      describe("${CAPABILITY}: Kept", () => {});
      test.describe("${CAPABILITY}: Grouped", () => {});
      it("${CAPABILITY}: Flat", () => {});
      test.only("${CAPABILITY}: Only", () => {});
      describe.skip("${CAPABILITY}: Parked", () => {});
      it.todo("${CAPABILITY}: Later");
      test.fixme("${CAPABILITY}: Broken", () => {});
      test.describe.skip("${CAPABILITY}: Off", () => {});
    `;
  const COUNTED = ["Flat", "Grouped", "Kept", "Only"];

  it("counts it, describe, and test.describe titles, not their skip, fixme, or todo forms", () => {
    assert.deepEqual(extractTestTitles(SOURCE).sort(), COUNTED.map(key));
  });

  // Each file holds a title named by a letter; only a, b, e, and f sit in a group's include
  const TITLE_FILES = {
    "client-v2/e2e/a.e2e.spec.ts": titled("a"),
    "client-v2/src/b.test.ts": titled("b"),
    "client-v2/src/c.ts": `if (import.meta.vitest) { ${titled("c")} }`,
    "client-v2/src/d.ts": titled("d"),
    "client-v2/scripts/e.test.mjs": titled("e"),
    ".claude/skills/x/scripts/f.test.mjs": titled("f"),
    "client-v2/node_modules/g/g.test.mjs": titled("g"),
  };
  const GROUPS = [
    { dir: "client-v2", include: ["e2e/**/*.ts"] },
    { dir: "client-v2", include: ["src/**/*.{spec,test}.{js,ts}"] },
    { dir: "client-v2", include: ["*.test.mjs", "scripts/**/*.test.mjs"] },
    { dir: ".claude/skills", include: ["*/scripts/*.test.mjs"] },
  ];
  const TITLES_DIR = "titles";
  const READ_TITLES = ["a", "b", "e", "f"];

  it("reads titles from e2e, vitest files, node tests, and skill tests, and not from other modules", async () => {
    const dir = path.join(await root, TITLES_DIR);
    const write = writeUnder(dir);
    for (const [rel, text] of Object.entries(TITLE_FILES))
      await write(rel, text);
    assert.deepEqual(
      (await readTestTitles(dir, GROUPS)).sort(),
      READ_TITLES.map(key)
    );
  });

  const SPECS = {
    main: "docs/specs",
    changes: "docs/changes",
    archive: "docs/changes/archive",
  };
  const LIVE_SPEC = `${SPECS.main}/${CAPABILITY}/spec.md`;
  const SPEC_FILES = {
    [LIVE_SPEC]: "#### Scenario: Live\n",
    [`${SPECS.changes}/ui-migration/specs/${CAPABILITY}/spec.md`]:
      "## MODIFIED Requirements\n#### Scenario: Live\n#### Scenario: Proposed\n",
    [`${SPECS.archive}/2026-01-01-old/specs/${CAPABILITY}/spec.md`]:
      "#### Scenario: Archived\n",
  };
  const SCENARIO_DIR = "scenarios";
  const LIVE = "Live";
  const PROPOSED = "Proposed";
  const GATED = [
    [key(LIVE), true],
    [key(PROPOSED), false],
  ];

  it("walks specs/ and active changes once per scenario, skipping changes/archive", async () => {
    const dir = path.join(await root, SCENARIO_DIR);
    const write = writeUnder(dir);
    for (const [rel, text] of Object.entries(SPEC_FILES))
      await write(rel, text);
    const got = await readScenarios(dir, SPECS);
    assert.deepEqual(got.map((s) => [keyOf(s), s.gated]).sort(), GATED);
    assert.equal(got.find((s) => s.name === LIVE).file, LIVE_SPEC);
  });

  const BAD_REF = {
    dir: "bad-ref",
    config: {
      layout: {
        specs: { main: "specs", changes: "changes", archive: "archive" },
        tests: [],
      },
    },
    spec: { file: `specs/${CAPABILITY}/spec.md`, text: "#### Scenario: A\n" },
    git: { command: "git", init: ["init", "--quiet"] },
    args: ["--pairs", "--base", "no-such-ref"],
  };

  it("fails the run on a --base ref git cannot read", async () => {
    const dir = path.join(await root, BAD_REF.dir);
    const write = writeUnder(dir);
    await write(CONFIG_FILE, JSON.stringify(BAD_REF.config));
    await write(BAD_REF.spec.file, BAD_REF.spec.text);
    await promisify(execFile)(BAD_REF.git.command, BAD_REF.git.init, {
      cwd: dir,
    });
    await assert.rejects(run(dir, BAD_REF.args));
  });
});
