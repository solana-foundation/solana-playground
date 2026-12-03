import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { promisify } from "node:util";

import {
  extractScenarios,
  extractTestTitles,
  readScenarios,
  readTestTitles,
  run,
} from "./spec-tests.mjs";

const SPEC = `## ADDED Requirements

### Requirement: A theme survives a reload

#### Scenario: A saved Dracula theme
- WHEN the page reloads

#### Scenario: Switching with the keyboard (manual)

## REMOVED Requirements

#### Scenario: Gone with the old picker
`;

const root = fs.mkdtemp(path.join(os.tmpdir(), "spec-tests-unit-"));
after(async () => fs.rm(await root, { recursive: true, force: true }));

const writeUnder = (dir) => async (rel, text) => {
  const full = path.join(dir, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, text);
};

describe("spec:coverage", () => {
  it("reads scenarios with their (manual) mark and skips REMOVED ones", () => {
    const got = extractScenarios(SPEC, "fixture-capability");
    assert.deepEqual(
      got.map((s) => [s.name, s.manual, s.line]),
      [
        ["A saved Dracula theme", false, 5],
        ["Switching with the keyboard", true, 8],
      ]
    );
  });

  it("counts it, describe, and test.describe titles, not their skip, fixme, or todo forms", () => {
    const src = `
      describe("fixture-capability: Kept", () => {});
      test.describe("fixture-capability: Grouped", () => {});
      it("fixture-capability: Flat", () => {});
      test.only("fixture-capability: Only", () => {});
      describe.skip("fixture-capability: Parked", () => {});
      it.todo("fixture-capability: Later");
      test.fixme("fixture-capability: Broken", () => {});
      test.describe.skip("fixture-capability: Off", () => {});
    `;
    assert.deepEqual(extractTestTitles(src).sort(), [
      "fixture-capability: Flat",
      "fixture-capability: Grouped",
      "fixture-capability: Kept",
      "fixture-capability: Only",
    ]);
  });

  it("reads titles from e2e, vitest files, node tests, and skill tests, and not from other modules", async () => {
    const dir = path.join(await root, "titles");
    const write = writeUnder(dir);
    const titled = (letter) =>
      `describe("fixture-capability: ${letter}", () => {});\n`;
    await write("client-v2/e2e/a.e2e.spec.ts", titled("a"));
    await write("client-v2/src/b.test.ts", titled("b"));
    await write(
      "client-v2/src/c.ts",
      `if (import.meta.vitest) { ${titled("c")} }`
    );
    await write("client-v2/src/d.ts", titled("d"));
    await write("client-v2/scripts/e.test.mjs", titled("e"));
    await write(".claude/skills/x/scripts/f.test.mjs", titled("f"));
    await write("client-v2/node_modules/g/g.test.mjs", titled("g"));
    const groups = [
      { dir: "client-v2", include: ["e2e/**/*.ts"] },
      { dir: "client-v2", include: ["src/**/*.{spec,test}.{js,ts}"] },
      { dir: "client-v2", include: ["*.test.mjs", "scripts/**/*.test.mjs"] },
      { dir: ".claude/skills", include: ["*/scripts/*.test.mjs"] },
    ];
    assert.deepEqual((await readTestTitles(dir, groups)).sort(), [
      "fixture-capability: a",
      "fixture-capability: b",
      "fixture-capability: e",
      "fixture-capability: f",
    ]);
  });

  it("walks specs/ and active changes once per scenario, skipping changes/archive", async () => {
    const dir = path.join(await root, "scenarios");
    const write = writeUnder(dir);
    await write(
      "docs/specs/fixture-capability/spec.md",
      "#### Scenario: Live\n"
    );
    await write(
      "docs/changes/ui-migration/specs/fixture-capability/spec.md",
      "## MODIFIED Requirements\n#### Scenario: Live\n#### Scenario: Proposed\n"
    );
    await write(
      "docs/changes/archive/2026-01-01-old/specs/fixture-capability/spec.md",
      "#### Scenario: Archived\n"
    );
    const got = await readScenarios(dir, {
      main: "docs/specs",
      changes: "docs/changes",
      archive: "docs/changes/archive",
    });
    assert.deepEqual(
      got.map((s) => [`${s.capability}: ${s.name}`, s.gated]).sort(),
      [
        ["fixture-capability: Live", true],
        ["fixture-capability: Proposed", false],
      ]
    );
    assert.equal(
      got.find((s) => s.name === "Live").file,
      "docs/specs/fixture-capability/spec.md"
    );
  });

  it("fails the run on a --base ref git cannot read", async () => {
    const dir = path.join(await root, "bad-ref");
    const write = writeUnder(dir);
    await write(
      "quality.config.json",
      JSON.stringify({
        layout: {
          specs: { main: "specs", changes: "changes", archive: "archive" },
          tests: [],
        },
      })
    );
    await write("specs/fixture-capability/spec.md", "#### Scenario: A\n");
    await promisify(execFile)("git", ["init", "--quiet"], { cwd: dir });
    await assert.rejects(run(dir, ["--pairs", "--base", "no-such-ref"]));
  });
});
