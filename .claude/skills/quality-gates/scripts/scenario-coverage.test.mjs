import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { keyOf } from "../../quality-spec-tests/scripts/spec-tests.mjs";
import {
  isReasonUrl,
  KIND,
  parseReasons,
} from "../checks/scenario-coverage.mjs";
import { readConfig, rootAbove } from "./config.mjs";
import { CONFIG_FILE, runWith } from "./gates-check.mjs";
import { INDEX, renderIndex } from "./lint-gates.mjs";

const CHECK_MODULE = fileURLToPath(
  new URL("../checks/scenario-coverage.mjs", import.meta.url)
);
const SCRIPTS_DIR = fileURLToPath(new URL(".", import.meta.url));
const TMP_PREFIX = "scenario-coverage-";
const CHECK = "scenario-coverage";
const CHECK_FILE = `${CHECK}.mjs`;
const LIST_SEPARATOR = ", ";
const ENCODING = "utf8";

const SCENARIO_GATE = "specs/scenario-has-test";
const BINDING_GATE = "specs/test-names-one-scenario";
const BINDINGS = [
  {
    gate: SCENARIO_GATE,
    check: CHECK,
    kinds: [
      KIND.untested,
      KIND.unreasoned,
      KIND.stale,
      KIND.unlinked,
      KIND.missing,
      KIND.duplicate,
    ],
  },
  { gate: BINDING_GATE, check: CHECK, kinds: [KIND.sharedKey, KIND.orphan] },
];
const CONFIG = {
  bindings: BINDINGS,
  layout: {
    client: "client-v2",
    gates: ".agents/gates",
    checks: ".claude/skills/quality-gates/checks",
    excludeList: ".claude/skills/quality-gates/excluded.txt",
    manualRegister: {
      path: ".claude/skills/quality-spec-tests/manual.txt",
      urlPatterns: ["^https://linear\\.app/acme/issue/"],
    },
    specs: {
      main: "openspec/specs",
      changes: "openspec/changes",
      archive: "openspec/changes/archive",
    },
    tests: [{ dir: "client-v2", include: ["scripts/**/*.test.mjs"] }],
  },
};
const { layout } = CONFIG;
const REGISTER = layout.manualRegister.path;
const CAPABILITY = "fixture-capability";
const SPEC_FILE = `${layout.specs.main}/${CAPABILITY}/spec.md`;
const CHANGE_FILE = `${layout.specs.changes}/fixture-change/specs/${CAPABILITY}/spec.md`;
const TEST_FILE = `${layout.tests[0].dir}/scripts/fixture.test.mjs`;
const GATE_TEXT = `---\nweight: 0.8\ntest: a count\n---\n\nA rule.\n\nFix: Fix it.\n`;
const GATE_FILES = Object.fromEntries(
  [SCENARIO_GATE, BINDING_GATE].map((id) => [`${id}.md`, GATE_TEXT])
);
// The engine, the bindings, and a check that is the real one, so each fixture runs `yarn gates:check` as CI does
const ENGINE = {
  [CONFIG_FILE]: JSON.stringify(CONFIG),
  [path.posix.join(layout.gates, INDEX)]: renderIndex(BINDINGS, GATE_FILES),
  ...Object.fromEntries(
    Object.entries(GATE_FILES).map(([file, text]) => [
      path.posix.join(layout.gates, file),
      text,
    ])
  ),
  [path.posix.join(layout.checks, CHECK_FILE)]: `export * from ${JSON.stringify(
    CHECK_MODULE
  )};\n`,
};

// Scenario names and the spec texts that hold them
const OPEN = "Open";
const TESTED = "Tested";
const BY_HAND = "By hand";
const PROPOSED = "Proposed";
const RENAMED = "Renamed";
const GATED_SPEC =
  "#### Scenario: Open\n#### Scenario: Tested\n#### Scenario: By hand (manual)\n";
const OPEN_MANUAL_SPEC =
  "#### Scenario: Open (manual)\n#### Scenario: Tested\n#### Scenario: By hand (manual)\n";
const SPEC_TEXT = {
  proposed: "#### Scenario: Proposed\n",
  proposedManual: "#### Scenario: Proposed (manual)\n",
  openManual: "#### Scenario: Open (manual)\n",
  movedManual: "#### Scenario: Moved (manual)\n",
  modifiedTested: "## MODIFIED Requirements\n#### Scenario: Tested\n",
  testedManual: "#### Scenario: Tested (manual)\n",
};
const LINEAR_URL = "https://linear.app/acme/issue/ABC-12";
const OTHER_LINEAR_URL = `${LINEAR_URL}/other`;
const OTHER_URL = "https://example.com/why";
const REASON = "No script can observe it.";
const BASE = "base";

const key = (name) => keyOf({ capability: CAPABILITY, name });
const reasonLine = (name, url, reason) =>
  [key(name), url, reason].filter(Boolean).join(" ");
const registerFinding = (line) => `${REGISTER}: ${line}`;
// A finding line of the report: its label, then its place
const reportLine = (label, place) => `  ${label}    (${place})`;
const at = (file, line) => `${file}:${line}`;
const places = (...all) => all.join(LIST_SEPARATOR);
const headingOf = (gate) => `${gate} (`;

const tmp = fs.mkdtemp(path.join(os.tmpdir(), TMP_PREFIX));
after(async () => fs.rm(await tmp, { recursive: true, force: true }));
let fixtures = 0;
const nextRoot = async () => path.join(await tmp, String(fixtures++));

const writeAll = async (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, text);
  }
};

/** The files of a repository whose spec, change, register, tests, and exclude list are as given */
const repository = ({
  spec = GATED_SPEC,
  excluded = [],
  titles = [],
  change,
  reasons = [],
}) => ({
  ...ENGINE,
  [SPEC_FILE]: spec,
  ...(change === undefined ? {} : { [CHANGE_FILE]: change }),
  [REGISTER]: reasons.map((r) => `${r}\n`).join(""),
  [TEST_FILE]: titles.map((t) => `it("${key(t)}", () => {});\n`).join(""),
  [layout.excludeList]: excluded
    .map((k) => `${SCENARIO_GATE}: ${key(k)}\n`)
    .join(""),
});

const gatesCheck = runWith(async () => false);

const runIn = async (options) => {
  const root = await nextRoot();
  await writeAll(root, repository(options));
  return gatesCheck(root, []);
};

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
const STEPS = [
  ["init", "--quiet"],
  ["add", "."],
  ["commit", "--quiet", "-m", BASE],
  ["tag", BASE],
];
const AGAINST_BASE = ["--base", BASE];

/** A repository whose commit tagged `base` holds `baseOptions` and whose working tree holds `headOptions` */
const runAgainstBase = async (baseOptions, headOptions) => {
  const root = await nextRoot();
  await writeAll(root, repository(baseOptions));
  for (const step of STEPS) {
    await promisify(execFile)(GIT, [...IDENTITY, ...step], { cwd: root });
  }
  await writeAll(root, repository(headOptions));
  return gatesCheck(root, AGAINST_BASE);
};

const RULE_OR_FIX = /^ {2}(?:Rule|Fix): /;
const PLACE = / {4}\(.*\)$/;

/** The label of each finding the report prints under `gate`, without its place */
const findingsUnder = (output, gate) => {
  const lines = output.split("\n");
  const at = lines.findIndex((l) => l.startsWith(headingOf(gate)));
  if (at === -1) return [];
  const end = lines.findIndex((l, i) => i > at && !/^ {2}/.test(l));
  return lines
    .slice(at + 1, end === -1 ? undefined : end)
    .filter((l) => /^ {2}\S/.test(l) && !RULE_OR_FIX.test(l))
    .map((l) => l.trim().replace(PLACE, ""));
};

const outputHas = (result, line) =>
  assert.ok(result.output.split("\n").includes(line), result.output);

// Most fixtures cover Open by the list and Tested by a test, so only the case's own finding is left
const COVERED = { excluded: [OPEN], titles: [TESTED] };

describe("scenario-tests: An uncovered scenario not on the exclude list", () => {
  describe("WHEN a scenario of `openspec/specs/` has no test, no `(manual)` mark, and no line in the exclude list", () => {
    let result;
    before(async () => {
      result = await runIn({ titles: [TESTED] });
    });
    it("THEN exits with an error, naming the scenario", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(findingsUnder(result.output, SCENARIO_GATE), [
        key(OPEN),
      ]);
    });
  });
});

describe("scenario-tests: A proposal adds a scenario", () => {
  describe("WHEN an active change's delta adds a scenario and no test cites it", () => {
    let result;
    before(async () => {
      result = await runIn({ ...COVERED, change: SPEC_TEXT.proposed });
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
      result = await runIn({
        ...COVERED,
        reasons: [reasonLine(TESTED, LINEAR_URL, REASON)],
      });
    });
    it("THEN exits with an error, naming the line to remove", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(findingsUnder(result.output, SCENARIO_GATE), [
        registerFinding(key(TESTED)),
      ]);
    });
  });
});

describe("scenario-tests: A reason without an accepted link", () => {
  describe("WHEN `yarn gates:check` runs over a line of `manual.txt` whose URL is no accepted URL", () => {
    let result;
    before(async () => {
      result = await runIn({
        ...COVERED,
        reasons: [reasonLine(BY_HAND, OTHER_URL, REASON)],
      });
    });
    it("THEN exits with an error, naming the line", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(findingsUnder(result.output, SCENARIO_GATE), [
        registerFinding(reasonLine(BY_HAND, OTHER_URL)),
      ]);
    });
  });
});

describe("scenario-tests: A duplicate reason", () => {
  describe("WHEN `yarn gates:check` runs over `manual.txt` holding two lines with one key", () => {
    let result;
    before(async () => {
      result = await runIn({
        ...COVERED,
        reasons: [
          reasonLine(BY_HAND, LINEAR_URL, REASON),
          reasonLine(BY_HAND, OTHER_LINEAR_URL, REASON),
        ],
      });
    });
    it("THEN exits with an error, naming the key", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(findingsUnder(result.output, SCENARIO_GATE), [
        registerFinding(key(BY_HAND)),
      ]);
    });
  });
});

describe("scenario-tests: A register line without a reason", () => {
  describe("WHEN `yarn gates:check` runs over a line of `manual.txt` holding an accepted URL and nothing after it", () => {
    let result;
    before(async () => {
      result = await runIn({
        ...COVERED,
        reasons: [reasonLine(BY_HAND, LINEAR_URL)],
      });
    });
    it("THEN exits with an error, naming the line", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(findingsUnder(result.output, SCENARIO_GATE), [
        registerFinding(reasonLine(BY_HAND, LINEAR_URL)),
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
          { spec: OPEN_MANUAL_SPEC, titles: [TESTED] },
          COVERED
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
          { titles: [TESTED] },
          { spec: OPEN_MANUAL_SPEC, titles: [TESTED] }
        );
      });
      it("THEN exits with an error, naming the scenario with its spec file and line", () => {
        assert.equal(result.code, 1);
        outputHas(result, reportLine(key(OPEN), at(SPEC_FILE, 1)));
      });
    });
  });
});

describe("scenario-tests: A new manual scenario with a reason", () => {
  describe("GIVEN a base branch on which a scenario is not `(manual)`", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over the scenario marked `(manual)` with a line in `manual.txt` holding an accepted URL and a reason", () => {
      let result;
      before(async () => {
        result = await runAgainstBase(
          { titles: [TESTED] },
          {
            spec: OPEN_MANUAL_SPEC,
            titles: [TESTED],
            reasons: [reasonLine(OPEN, LINEAR_URL, REASON)],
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
        const manual = { spec: OPEN_MANUAL_SPEC, titles: [TESTED] };
        result = await runAgainstBase(manual, manual);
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
        result = await runAgainstBase(COVERED, {
          ...COVERED,
          change: SPEC_TEXT.proposedManual,
        });
      });
      it("THEN exits with an error, naming the scenario", () => {
        assert.equal(result.code, 1);
        assert.deepEqual(findingsUnder(result.output, SCENARIO_GATE), [
          key(PROPOSED),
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
        result = await runAgainstBase(COVERED, {
          ...COVERED,
          change: SPEC_TEXT.openManual,
        });
      });
      it("THEN exits with an error, naming the scenario with the delta's file and line", () => {
        assert.equal(result.code, 1);
        outputHas(result, reportLine(key(OPEN), at(CHANGE_FILE, 1)));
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
          { ...COVERED, change: SPEC_TEXT.movedManual },
          {
            ...COVERED,
            spec: GATED_SPEC + SPEC_TEXT.movedManual,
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
      result = await runIn({
        spec: GATED_SPEC + SPEC_TEXT.testedManual,
        titles: [OPEN, TESTED],
      });
    });
    it("THEN reports a finding, naming the key and both spec files and lines", () => {
      assert.deepEqual(findingsUnder(result.output, BINDING_GATE), [
        key(TESTED),
      ]);
      outputHas(
        result,
        reportLine(key(TESTED), places(at(SPEC_FILE, 2), at(SPEC_FILE, 4)))
      );
    });
  });
});

describe("scenario-tests: A delta that modifies a scenario", () => {
  describe("WHEN an active change's delta repeats the key of a scenario of `openspec/specs/`", () => {
    let result;
    before(async () => {
      result = await runIn({
        titles: [OPEN, TESTED],
        change: SPEC_TEXT.modifiedTested,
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
      result = await runIn({ titles: [OPEN, TESTED, RENAMED] });
    });
    it("THEN reports a finding, naming the title and its test file and line", () => {
      assert.deepEqual(findingsUnder(result.output, BINDING_GATE), [
        key(RENAMED),
      ]);
      outputHas(result, reportLine(key(RENAMED), at(TEST_FILE, 3)));
    });
  });
});

describe("a line of manual.txt", () => {
  const QUOTING = `The agent decides, see ${OTHER_URL}.`;

  it("splits at the first field holding a URL, so the reason may hold another", () => {
    assert.deepEqual(parseReasons(reasonLine(BY_HAND, LINEAR_URL, QUOTING)), [
      { key: key(BY_HAND), url: LINEAR_URL, reason: QUOTING },
    ]);
  });
});

const { urlPatterns } = (await readConfig(await rootAbove(SCRIPTS_DIR))).layout
  .manualRegister;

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
