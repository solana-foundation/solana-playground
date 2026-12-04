import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  CONFIG_FILE,
  readConfig,
  rootAbove,
} from "../../quality-shared/scripts/config.mjs";
import {
  actedBy,
  commitBase,
  fixtureConfig,
  gitIn,
  linkClientModules,
  tempRoots,
  writeAll,
} from "../../quality-shared/scripts/fixture.mjs";
import { typescriptIn } from "../../quality-shared/scripts/typescript.mjs";
import {
  extractScenarios,
  extractTestSites,
  firstPerKey,
  isReasonUrl,
  keyOf,
  parseReasons,
  readScenarioCopies,
  readTestSites,
  run,
} from "./spec-tests.mjs";

const CAPABILITY = "fixture-capability";
const CONFIG = fixtureConfig({
  layout: {
    tests: [{ dir: "client-v2", include: ["scripts/**/*.test.mjs"] }],
  },
});
// The changes folder is a configured root, which the scenario walk requires
const CHANGES_KEEP = `${CONFIG.layout.specs.changes}/.keep`;
const CONFIG_TEXT = {
  [CONFIG_FILE]: JSON.stringify(CONFIG),
  [CHANGES_KEEP]: "",
};
const SPEC_FILE = `${CONFIG.layout.specs.main}/${CAPABILITY}/spec.md`;
const TEST_DIR = "client-v2/scripts";
const TEST_FILE = `${TEST_DIR}/fixture.test.mjs`;
const ARGS = {
  pairs: ["--pairs"],
  pairsAgainstBase: ["--pairs", "--base", "base"],
  misspelledBase: ["--pairs", "--bsae", "base"],
};
const testLine = (name, body = "") =>
  `it("${CAPABILITY}: ${name}", () => {${body}});\n`;
const key = (name) => keyOf({ capability: CAPABILITY, name });

const REAL_ROOT = await rootAbove(path.dirname(fileURLToPath(import.meta.url)));
const REAL_CONFIG = await readConfig(REAL_ROOT);
const TS = typescriptIn(path.join(REAL_ROOT, REAL_CONFIG.layout.client));

const nextRoot = tempRoots("spec-tests-");

/** A folder whose client links the real client's packages, for a run that parses test files */
const nextRepo = async () => {
  const dir = await nextRoot();
  await linkClientModules(dir, CONFIG.layout.client);
  return dir;
};

const layout = (dir, { spec, titles }) =>
  writeAll(dir, {
    ...CONFIG_TEXT,
    [SPEC_FILE]: spec,
    [TEST_FILE]: titles.map((t) => testLine(t)).join(""),
  });

describe("spec:coverage under a git hook", () => {
  const SPEC = "#### Scenario: Tested\n";
  const TITLE = "Tested";
  const GIT_DIR = ".git";
  const STATE = {
    head: ["rev-parse", "HEAD"],
    count: ["rev-list", "--count", "--all"],
    tags: ["tag", "--list"],
    bare: ["config", "--get", "core.bare"],
    index: ["ls-files", "--stage"],
  };

  // A hook exports GIT_DIR, which outranks a child's working directory: a test's git calls in its temporary folder wrote to the pushing repository
  it("leaves the repository of GIT_DIR untouched", async () => {
    const outer = await nextRoot();
    await commitBase(outer);
    const state = async () =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(STATE).map(async ([name, args]) => [
            name,
            (await gitIn(outer)(...args)).stdout.trim(),
          ])
        )
      );
    const before = await state();

    // Mutates process.env across awaits: safe because node:test runs this file's tests serially
    const hook = {
      GIT_DIR: path.join(outer, GIT_DIR),
      GIT_WORK_TREE: outer,
      GIT_INDEX_FILE: path.join(outer, GIT_DIR, "index"),
    };
    const saved = Object.fromEntries(
      Object.keys(hook).map((name) => [name, process.env[name]])
    );
    Object.assign(process.env, hook);
    let result;
    try {
      const dir = await nextRepo();
      await layout(dir, { spec: SPEC, titles: [TITLE] });
      await commitBase(dir);
      await layout(dir, { spec: SPEC, titles: [TITLE, TITLE] });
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
    spec: "#### Scenario: Open\n#### Scenario: Tested\n#### Scenario: Third\n",
    titles: ["Third", "Tested"],
  };
  const ROWS = [
    `${CAPABILITY}: Tested\t${SPEC_FILE}:2\t${TEST_FILE}:2`,
    `${CAPABILITY}: Third\t${SPEC_FILE}:3\t${TEST_FILE}:1`,
  ];

  describe("WHEN `yarn spec:coverage --pairs` runs without `--base`", () => {
    const result = actedBy(async () => {
      const dir = await nextRepo();
      await layout(dir, FIXTURE);
      return run(dir, ARGS.pairs);
    });

    it("THEN prints a row for every scenario that has a test", () => {
      assert.equal(result().code, 0);
      assert.deepEqual(result().output.split("\n"), ROWS);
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
    output.split("\n").map((row) => row.split("\t").slice(0, 2))
  );

describe("scenario-tests: A rewritten copy of a scenario", () => {
  const FIXTURE = {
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
    [key(FIXTURE.inChange)]: `${CHANGE_SPEC_FILE}:2`,
    [key(FIXTURE.inMain)]: `${SPEC_FILE}:3`,
  };

  describe("WHEN `yarn spec:coverage --pairs --base <ref>` runs on a branch that rewrites one copy of a scenario that `openspec/specs/` and an active change both hold", () => {
    const result = actedBy(async () => {
      const dir = await nextRepo();
      await writeAll(dir, {
        ...CONFIG_TEXT,
        [TEST_FILE]: testLine(FIXTURE.inChange) + testLine(FIXTURE.inMain),
        ...specs(FIXTURE.clauseBefore, FIXTURE.clauseBefore),
      });
      await commitBase(dir);
      await writeAll(dir, specs(FIXTURE.clauseAfter, FIXTURE.clauseAfter));
      return run(dir, ARGS.pairsAgainstBase);
    });

    it("THEN prints the row with the rewritten copy's spec file and line", () => {
      assert.equal(result().code, 0);
      assert.deepEqual(specColumn(result().output), EXPECTED);
    });
  });
});

describe("scenario-tests: A scenario an active change holds", () => {
  const NAME = "Held twice";
  const BLOCK = scenarioBlock(NAME, NAME);

  describe("WHEN `yarn spec:coverage --pairs` runs without `--base` over a scenario that `openspec/specs/` and an active change both hold", () => {
    const result = actedBy(async () => {
      const dir = await nextRepo();
      await layout(dir, { spec: BLOCK, titles: [NAME] });
      await writeAll(dir, { [CHANGE_SPEC_FILE]: DELTA_HEADING + BLOCK });
      return run(dir, ARGS.pairs);
    });

    it("THEN prints the row with the active change's spec file and line", () => {
      assert.equal(result().code, 0);
      assert.deepEqual(specColumn(result().output), {
        [key(NAME)]: `${CHANGE_SPEC_FILE}:2`,
      });
    });
  });
});

describe("scenario-tests: The pairs of a branch", () => {
  const FIXTURE = {
    reworded: "Reworded",
    retested: "Retested",
    untracked: "Untracked",
    unchanged: "Unchanged",
    newBody: " assert.ok(true); ",
  };
  const spec = (clause) =>
    `#### Scenario: Reworded\n- **WHEN** ${clause}\n#### Scenario: Retested\n#### Scenario: Untracked\n#### Scenario: Unchanged\n`;
  const test = (name, body) => ({
    [`${TEST_DIR}/${name.toLowerCase()}.test.mjs`]: testLine(name, body),
  });

  describe("WHEN `yarn spec:coverage --pairs --base <ref>` runs on a branch that changes one scenario's text, changes the test file of a second, and adds an untracked test file for a third", () => {
    const result = actedBy(async () => {
      const dir = await nextRepo();
      await writeAll(dir, {
        ...CONFIG_TEXT,
        [SPEC_FILE]: spec("before"),
        ...test(FIXTURE.reworded),
        ...test(FIXTURE.retested),
        ...test(FIXTURE.unchanged),
      });
      await commitBase(dir);
      await writeAll(dir, {
        [SPEC_FILE]: spec("after"),
        ...test(FIXTURE.retested, FIXTURE.newBody),
        ...test(FIXTURE.untracked),
      });
      return run(dir, ARGS.pairsAgainstBase);
    });

    it("THEN prints a row for each of the three scenarios and no other row", () => {
      assert.equal(result().code, 0);
      assert.deepEqual(
        result()
          .output.split("\n")
          .map((row) => row.split("\t")[0]),
        [key(FIXTURE.retested), key(FIXTURE.reworded), key(FIXTURE.untracked)]
      );
    });
  });
});

describe("spec:coverage", () => {
  const SPEC = `## ADDED Requirements

### Requirement: A theme survives a reload

#### Scenario: A saved Dracula theme
- WHEN the page reloads

#### Scenario: Switching with the keyboard (manual)

## REMOVED Requirements

#### Scenario: Gone with the old picker
`;

  it("reads scenarios with their (manual) mark and skips REMOVED ones", () => {
    assert.deepEqual(
      extractScenarios(SPEC, CAPABILITY).map((s) => [s.name, s.manual, s.line]),
      [
        ["A saved Dracula theme", false, 5],
        ["Switching with the keyboard", true, 8],
      ]
    );
  });

  const titlesIn = (source) =>
    extractTestSites(TS, "probe.test.ts", source)
      .map((s) => s.title)
      .sort();

  const SOURCE = `
      describe("${CAPABILITY}: Kept", () => {});
      test.describe("${CAPABILITY}: Grouped", () => {});
      it("${CAPABILITY}: Flat", () => {});
      test.only("${CAPABILITY}: Only", () => {});
      it.skipIf(process.env.CI)("${CAPABILITY}: Conditional", () => {});
      describe.skip("${CAPABILITY}: Parked", () => {});
      it.todo("${CAPABILITY}: Later");
      test.fixme("${CAPABILITY}: Broken", () => {});
      test.describe.skip("${CAPABILITY}: Off", () => {});
    `;
  const COUNTED = ["Conditional", "Flat", "Grouped", "Kept", "Only"];

  it("counts it, describe, test.describe, and conditional skipIf titles, not their skip, fixme, or todo forms", () => {
    assert.deepEqual(titlesIn(SOURCE), COUNTED.map(key));
  });

  const HIDDEN = `
      // it("${CAPABILITY}: Commented", () => {});
      /* test("${CAPABILITY}: Blocked", () => {}); */
      describe.skip("${CAPABILITY}: Parked", () => {
        it("${CAPABILITY}: Inside skip", () => {});
      });
      test.describe.fixme("${CAPABILITY}: Broken", () => {
        test("${CAPABILITY}: Inside fixme", () => {});
      });
    `;

  it("counts no title in a comment or inside a skipped or fixme describe", () => {
    assert.deepEqual(titlesIn(HIDDEN), []);
  });

  const titled = (letter) =>
    `describe("${CAPABILITY}: ${letter}", () => {});\n`;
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

  it("reads titles from e2e, vitest files, node tests, and skill tests, and not from other modules", async () => {
    const dir = await nextRoot();
    await writeAll(dir, TITLE_FILES);
    assert.deepEqual(
      (await readTestSites(TS, dir, GROUPS)).map((s) => s.title).sort(),
      ["a", "b", "e", "f"].map(key)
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

  it("walks specs/ and active changes once per scenario, skipping changes/archive", async () => {
    const dir = await nextRoot();
    await writeAll(dir, SPEC_FILES);
    const got = firstPerKey(await readScenarioCopies(dir, SPECS));
    assert.deepEqual(got.map((s) => [keyOf(s), s.gated]).sort(), [
      [key("Live"), true],
      [key("Proposed"), false],
    ]);
    assert.equal(got.find((s) => s.name === "Live").file, LIVE_SPEC);
  });

  it("fails the run on a --base ref git cannot read", async () => {
    const dir = await nextRepo();
    await layout(dir, { spec: "#### Scenario: A\n", titles: [] });
    await gitIn(dir)("init", "--quiet");
    await assert.rejects(run(dir, ["--pairs", "--base", "no-such-ref"]));
  });

  it("exits 2 on an unknown argument", async () => {
    const dir = await nextRoot();
    await layout(dir, { spec: "#### Scenario: A\n", titles: [] });
    assert.equal((await run(dir, ARGS.misspelledBase)).code, 2);
  });
});

describe("a line of manual.txt", () => {
  const LINEAR_URL = "https://linear.app/acme/issue/ABC-12";
  const QUOTING = "The agent decides, see https://example.com/why.";

  it("splits at the first field holding a URL, so the reason may hold another", () => {
    assert.deepEqual(
      parseReasons(`${key("By hand")} ${LINEAR_URL} ${QUOTING}`),
      [{ key: key("By hand"), url: LINEAR_URL, reason: QUOTING }]
    );
  });
});

const { urlPatterns } = REAL_CONFIG.layout.manualRegister;

// One URL per branch of the patterns: each host and repository accepted, and each near miss refused
const REASON_URLS = [
  ["https://linear.app/acme/issue/ABC-12/some-title", true],
  ["https://github.com/solana-foundation/solana-playground/pull/231", true],
  ["https://github.com/hoodieshq/solana-playground/pull/7#discussion_r1", true],
  ["https://github.com/solana-playground/solana-playground/pull/5", false],
  ["https://github.com/solana-foundation/solana-playground/issues/5", false],
  ["https://linear.app/acme/project/x", false],
  [undefined, false],
];

describe("the reason URL patterns of quality.config.json", () => {
  for (const [url, accepted] of REASON_URLS) {
    it(`${accepted ? "accepts" : "refuses"} ${url} as a reason`, () => {
      assert.equal(isReasonUrl(urlPatterns, url), accepted);
    });
  }
});
