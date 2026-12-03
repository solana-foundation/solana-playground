import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { isReasonUrl } from "../checks/scenario-coverage.mjs";
import { CONFIG_FILE, runWith } from "./gates-check.mjs";
import { renderIndex } from "./lint-gates.mjs";

const CHECK_MODULE = fileURLToPath(
  new URL("../checks/scenario-coverage.mjs", import.meta.url)
);

const SCENARIO_GATE = "specs/scenario-has-test";
const BINDING_GATE = "specs/test-names-one-scenario";
const BINDINGS = [
  {
    gate: SCENARIO_GATE,
    check: "scenario-coverage",
    kinds: [
      "untested-scenario",
      "unreasoned-manual",
      "stale-reason",
      "unlinked-reason",
      "duplicate-reason",
    ],
  },
  {
    gate: BINDING_GATE,
    check: "scenario-coverage",
    kinds: ["shared-key", "orphan-title"],
  },
];
const CONFIG = {
  bindings: BINDINGS,
  layout: {
    client: "client-v2",
    gates: ".agents/gates",
    checks: ".claude/skills/quality-gates/checks",
    excludeList: ".claude/skills/quality-gates/excluded.txt",
    manualRegister: ".claude/skills/quality-spec-tests/manual.txt",
    specs: {
      main: "openspec/specs",
      changes: "openspec/changes",
      archive: "openspec/changes/archive",
    },
    tests: [{ dir: "client-v2", include: ["scripts/**/*.test.mjs"] }],
  },
};
const REGISTER = CONFIG.layout.manualRegister;
const GATE_FILES = Object.fromEntries(
  [SCENARIO_GATE, BINDING_GATE].map((id) => [
    `${id}.md`,
    `---\nweight: 0.8\ntest: a count\n---\n\nA rule.\n\nFix: Fix it.\n`,
  ])
);
// The engine, the bindings, and a check that is the real one, so each fixture runs `yarn gates:check` as CI does
const ENGINE = {
  [CONFIG_FILE]: JSON.stringify(CONFIG),
  ".agents/gates/INDEX.md": renderIndex(BINDINGS, GATE_FILES),
  ...Object.fromEntries(
    Object.entries(GATE_FILES).map(([file, text]) => [
      `.agents/gates/${file}`,
      text,
    ])
  ),
  [`${CONFIG.layout.checks}/scenario-coverage.mjs`]: `export * from ${JSON.stringify(
    CHECK_MODULE
  )};\n`,
};

const GATED_SPEC =
  "#### Scenario: Open\n#### Scenario: Tested\n#### Scenario: By hand (manual)\n";
const OPEN_MANUAL_SPEC =
  "#### Scenario: Open (manual)\n#### Scenario: Tested\n#### Scenario: By hand (manual)\n";
const LINEAR_URL = "https://linear.app/acme/issue/ABC-12";

const tmp = fs.mkdtemp(path.join(os.tmpdir(), "scenario-coverage-"));
after(async () => fs.rm(await tmp, { recursive: true, force: true }));

const writeAll = async (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, text);
  }
};

/** The files of a repository whose spec, change, register, tests, and exclude list are as given */
const layout = ({
  spec = GATED_SPEC,
  excluded = [],
  titles = [],
  change,
  reasons = [],
}) => ({
  ...ENGINE,
  "openspec/specs/fixture-capability/spec.md": spec,
  ...(change === undefined
    ? {}
    : {
        "openspec/changes/fixture-change/specs/fixture-capability/spec.md":
          change,
      }),
  [CONFIG.layout.manualRegister]: reasons.map((r) => `${r}\n`).join(""),
  "client-v2/scripts/fixture.test.mjs": titles
    .map((t) => `it("fixture-capability: ${t}", () => {});\n`)
    .join(""),
  [CONFIG.layout.excludeList]: excluded
    .map((k) => `${SCENARIO_GATE}: fixture-capability: ${k}\n`)
    .join(""),
});

const gatesCheck = runWith(async () => false);

const runIn = async (name, options) => {
  const root = path.join(await tmp, name);
  await writeAll(root, layout(options));
  return gatesCheck(root, []);
};

/** A repository whose commit tagged `base` holds `baseOptions` and whose working tree holds `headOptions` */
const runAgainstBase = async (name, baseOptions, headOptions) => {
  const root = path.join(await tmp, name);
  await writeAll(root, layout(baseOptions));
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
      { cwd: root }
    );
  await git("init", "--quiet");
  await git("add", ".");
  await git("commit", "--quiet", "-m", "base");
  await git("tag", "base");
  await writeAll(root, layout(headOptions));
  return gatesCheck(root, ["--base", "base"]);
};

/** The label of each finding the report prints under `gate`, without its place */
const findingsUnder = (output, gate) => {
  const lines = output.split("\n");
  const at = lines.findIndex((l) => l.startsWith(`${gate} (`));
  if (at === -1) return [];
  const end = lines.findIndex((l, i) => i > at && !l.startsWith("  "));
  return lines
    .slice(at + 1, end === -1 ? undefined : end)
    .filter((l) => /^ {2}\S/.test(l) && !/^ {2}(?:Rule|Fix): /.test(l))
    .map((l) => l.trim().replace(/ {4}\(.*\)$/, ""));
};

describe("scenario-tests: An uncovered scenario not on the exclude list", () => {
  describe("WHEN a scenario of `openspec/specs/` has no test, no `(manual)` mark, and no line in the exclude list", () => {
    let result;
    before(async () => {
      result = await runIn("uncovered", { titles: ["Tested"] });
    });
    it("THEN exits with an error, naming the scenario", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(findingsUnder(result.output, SCENARIO_GATE), [
        "fixture-capability: Open",
      ]);
    });
  });
});

describe("scenario-tests: A proposal adds a scenario", () => {
  describe("WHEN an active change's delta adds a scenario and no test cites it", () => {
    let result;
    before(async () => {
      result = await runIn("proposed", {
        excluded: ["Open"],
        titles: ["Tested"],
        change: "#### Scenario: Proposed\n",
      });
    });
    it("THEN exits without an error", () => {
      assert.equal(result.code, 0, result.output);
    });
  });
});

describe("scenario-tests: A reason for a scenario that is not manual", () => {
  describe("WHEN `yarn gates:check` runs over a line of `manual.txt` whose key is no `(manual)` scenario", () => {
    let result;
    before(async () => {
      result = await runIn("reason-stale", {
        excluded: ["Open"],
        titles: ["Tested"],
        reasons: [`fixture-capability: Tested ${LINEAR_URL}`],
      });
    });
    it("THEN exits with an error, naming the line to remove", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(findingsUnder(result.output, SCENARIO_GATE), [
        `${REGISTER}: fixture-capability: Tested`,
      ]);
    });
  });
});

describe("scenario-tests: A reason without an accepted link", () => {
  describe("WHEN `yarn gates:check` runs over a line of `manual.txt` whose last field is no accepted URL", () => {
    let result;
    before(async () => {
      result = await runIn("reason-unlinked", {
        excluded: ["Open"],
        titles: ["Tested"],
        reasons: ["fixture-capability: By hand https://example.com/why"],
      });
    });
    it("THEN exits with an error, naming the line", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(findingsUnder(result.output, SCENARIO_GATE), [
        `${REGISTER}: fixture-capability: By hand https://example.com/why`,
      ]);
    });
  });
});

describe("scenario-tests: A duplicate reason", () => {
  describe("WHEN `yarn gates:check` runs over `manual.txt` holding two lines with one key", () => {
    let result;
    before(async () => {
      result = await runIn("reason-duplicate", {
        excluded: ["Open"],
        titles: ["Tested"],
        reasons: [
          `fixture-capability: By hand ${LINEAR_URL}`,
          "fixture-capability: By hand https://github.com/hoodieshq/solana-playground/pull/7",
        ],
      });
    });
    it("THEN exits with an error, naming the key", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(findingsUnder(result.output, SCENARIO_GATE), [
        `${REGISTER}: fixture-capability: By hand`,
      ]);
    });
  });
});

describe("scenario-tests: A line added for a scenario manual on the base branch", () => {
  describe("GIVEN a base branch whose exclude list lacks a line and whose `openspec/specs/` marks the line's scenario `(manual)`", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over an exclude list that holds the line", () => {
      let result;
      before(async () => {
        result = await runAgainstBase(
          "added-manual",
          { spec: OPEN_MANUAL_SPEC, titles: ["Tested"] },
          { excluded: ["Open"], titles: ["Tested"] }
        );
      });
      it("THEN passes the comparison", () => {
        assert.equal(result.code, 0, result.output);
      });
    });
  });
});

describe("scenario-tests: A new manual scenario without a reason", () => {
  describe("GIVEN a base branch on which a scenario is not `(manual)`", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over the scenario marked `(manual)` with no line in `manual.txt`", () => {
      let result;
      before(async () => {
        result = await runAgainstBase(
          "new-manual",
          { titles: ["Tested"] },
          { spec: OPEN_MANUAL_SPEC, titles: ["Tested"] }
        );
      });
      it("THEN exits with an error, naming the scenario with its spec file and line", () => {
        assert.equal(result.code, 1);
        assert.match(
          result.output,
          /^ {2}fixture-capability: Open {4}\(openspec\/specs\/fixture-capability\/spec\.md:1\)$/m
        );
      });
    });
  });
});

describe("scenario-tests: A new manual scenario with a reason", () => {
  describe("GIVEN a base branch on which a scenario is not `(manual)`", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over the scenario marked `(manual)` with a line in `manual.txt` holding an accepted URL", () => {
      let result;
      before(async () => {
        result = await runAgainstBase(
          "new-manual-reason",
          { titles: ["Tested"] },
          {
            spec: OPEN_MANUAL_SPEC,
            titles: ["Tested"],
            reasons: [`fixture-capability: Open ${LINEAR_URL}`],
          }
        );
      });
      it("THEN passes the comparison", () => {
        assert.equal(result.code, 0, result.output);
      });
    });
  });
});

describe("scenario-tests: A manual scenario of the base branch", () => {
  describe("GIVEN a base branch on which a scenario is `(manual)`", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over the scenario marked `(manual)` with no line in `manual.txt`", () => {
      let result;
      before(async () => {
        result = await runAgainstBase(
          "base-manual",
          { spec: OPEN_MANUAL_SPEC, titles: ["Tested"] },
          { spec: OPEN_MANUAL_SPEC, titles: ["Tested"] }
        );
      });
      it("THEN passes the comparison", () => {
        assert.equal(result.code, 0, result.output);
      });
    });
  });
});

describe("scenario-tests: A new manual scenario in an active change", () => {
  describe("GIVEN a base branch on which a scenario is not `(manual)`", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over the scenario marked `(manual)` only in an active change's delta, with no line in `manual.txt`", () => {
      let result;
      before(async () => {
        result = await runAgainstBase(
          "change-manual",
          { excluded: ["Open"], titles: ["Tested"] },
          {
            excluded: ["Open"],
            titles: ["Tested"],
            change: "#### Scenario: Proposed (manual)\n",
          }
        );
      });
      it("THEN exits with an error, naming the scenario", () => {
        assert.equal(result.code, 1);
        assert.deepEqual(findingsUnder(result.output, SCENARIO_GATE), [
          "fixture-capability: Proposed",
        ]);
      });
    });
  });
});

describe("scenario-tests: A delta marks a specified scenario manual", () => {
  describe("GIVEN a base branch on which a scenario of `openspec/specs/` is not `(manual)`", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over an active change's delta that marks the scenario `(manual)`, with no line in `manual.txt`", () => {
      let result;
      before(async () => {
        result = await runAgainstBase(
          "delta-manual",
          { excluded: ["Open"], titles: ["Tested"] },
          {
            excluded: ["Open"],
            titles: ["Tested"],
            change: "#### Scenario: Open (manual)\n",
          }
        );
      });
      it("THEN exits with an error, naming the scenario with the delta's file and line", () => {
        assert.equal(result.code, 1);
        assert.match(
          result.output,
          /^ {2}fixture-capability: Open {4}\(openspec\/changes\/fixture-change\/specs\/fixture-capability\/spec\.md:1\)$/m
        );
      });
    });
  });
});

describe("scenario-tests: A manual scenario the archive moves", () => {
  describe("GIVEN a base branch on which an active change marks a scenario `(manual)`", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over the scenario marked `(manual)` in `openspec/specs/` and no longer in the change", () => {
      let result;
      before(async () => {
        result = await runAgainstBase(
          "archive-manual",
          {
            excluded: ["Open"],
            titles: ["Tested"],
            change: "#### Scenario: Moved (manual)\n",
          },
          {
            spec: `${GATED_SPEC}#### Scenario: Moved (manual)\n`,
            excluded: ["Open"],
            titles: ["Tested"],
            change: "",
          }
        );
      });
      it("THEN passes the comparison", () => {
        assert.equal(result.code, 0, result.output);
      });
    });
  });
});

describe("scenario-tests: Two scenarios with one key", () => {
  describe("WHEN two scenarios of `openspec/specs/` share one capability and name", () => {
    let result;
    before(async () => {
      result = await runIn("binding-duplicate", {
        spec: `${GATED_SPEC}#### Scenario: Tested (manual)\n`,
        titles: ["Open", "Tested"],
      });
    });
    it("THEN reports a finding, naming the key and both spec files and lines", () => {
      assert.deepEqual(findingsUnder(result.output, BINDING_GATE), [
        "fixture-capability: Tested",
      ]);
      assert.match(
        result.output,
        /^ {2}fixture-capability: Tested {4}\(openspec\/specs\/fixture-capability\/spec\.md:2, openspec\/specs\/fixture-capability\/spec\.md:4\)$/m
      );
    });
  });
});

describe("scenario-tests: A delta that modifies a scenario", () => {
  describe("WHEN an active change's delta repeats the key of a scenario of `openspec/specs/`", () => {
    let result;
    before(async () => {
      result = await runIn("binding-modified", {
        titles: ["Open", "Tested"],
        change: "## MODIFIED Requirements\n#### Scenario: Tested\n",
      });
    });
    it("THEN reports no finding", () => {
      assert.deepEqual(findingsUnder(result.output, BINDING_GATE), []);
    });
  });
});

describe("scenario-tests: A test that names no scenario", () => {
  describe("WHEN a test is titled with a known capability and a name no scenario has", () => {
    let result;
    before(async () => {
      result = await runIn("binding-orphan", {
        titles: ["Open", "Tested", "Renamed"],
      });
    });
    it("THEN reports a finding, naming the title and its test file and line", () => {
      assert.deepEqual(findingsUnder(result.output, BINDING_GATE), [
        "fixture-capability: Renamed",
      ]);
      assert.match(
        result.output,
        /^ {2}fixture-capability: Renamed {4}\(client-v2\/scripts\/fixture\.test\.mjs:3\)$/m
      );
    });
  });
});

describe("the reason URLs of manual.txt", () => {
  for (const [url, accepted] of [
    ["https://linear.app/acme/issue/ABC-12/some-title", true],
    ["https://github.com/solana-foundation/solana-playground/pull/231", true],
    [
      "https://github.com/hoodieshq/solana-playground/pull/7#discussion_r1",
      true,
    ],
    ["https://github.com/solana-playground/solana-playground/pull/5", false],
    ["https://github.com/solana-foundation/solana-playground/issues/5", false],
    ["https://linear.app/acme/project/x", false],
    [undefined, false],
  ]) {
    it(`${accepted ? "accepts" : "refuses"} ${url} as a reason`, () => {
      assert.equal(isReasonUrl(url), accepted);
    });
  }
});
