import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { promisify } from "node:util";

import { readConfig, rootAbove } from "./config.mjs";
import {
  CONFIG_FILE,
  OLD_LISTS,
  OLD_MAP_PATH,
  REPORT,
  run,
  runWith,
} from "./gates-check.mjs";
import { INDEX, LEFT_TO_REVIEW, renderIndex } from "./lint-gates.mjs";

const SHRINK_LIST = "client-v2/baseline.json";
const LAYOUT = {
  client: "client-v2",
  gates: ".agents/gates",
  checks: ".claude/skills/quality-gates/checks",
  excludeList: ".claude/skills/quality-gates/excluded.txt",
  shrinkOnly: [SHRINK_LIST],
};
const configOf = (bindings, layout = LAYOUT) =>
  JSON.stringify({ layout, bindings });
const LIST_PATH = LAYOUT.excludeList;
const { sections } = REPORT;
const TMP_PREFIX = "gates-check-";
const ENCODING = "utf8";
const README = { file: "README.md", text: "# Gates\n" };
const LIST_HEADER = "# header\n";
const UPDATE = ["--update-excluded"];
const NO_RULES = new Set();
const MISSING = { code: "ENOENT" };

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

const RULE = "A rule.";
const FIX = "Fix it.";
const fixLine = (fix) => `Fix: ${fix}\n`;
const gateFile = (weight, fix = fixLine(FIX)) =>
  `---\nweight: ${weight}\ntest: judgement\n---\n\n${RULE}\n\nFails: a.\nPasses: b.\n${fix}`;

// A gate is its weight, or { weight, fix } with the `Fix:` text its file holds
const gateFiles = (gates) =>
  Object.fromEntries(
    Object.entries(gates).map(([id, w]) => [
      `${id}.md`,
      typeof w === "object" ? gateFile(w.weight, w.fix) : gateFile(w),
    ])
  );

/** The gate files, the index, and the configuration of `gates` ({ id: weight }) bound by `bindings` */
const gatesAndConfig = (gates, bindings) => {
  const files = gateFiles(gates);
  return {
    ...Object.fromEntries(
      Object.entries(files).map(([file, text]) => [
        path.posix.join(LAYOUT.gates, file),
        text,
      ])
    ),
    [path.posix.join(LAYOUT.gates, README.file)]: README.text,
    [path.posix.join(LAYOUT.gates, INDEX)]: renderIndex(bindings, files),
    [CONFIG_FILE]: configOf(bindings),
  };
};

const fixture = async (gates, bindings) => {
  const root = await nextRoot();
  await writeAll(root, gatesAndConfig(gates, bindings));
  return root;
};

const runIn = async (root, args, on) =>
  runWith(async (_root, rule) => on.has(rule))(root, args);

const INDENT = "  ";
const listed = (item) => INDENT + item;
const linesOf = (output) => output.split("\n");

/** Asserts that the error section under `heading` lists `item` */
const sectionHas = (output, heading, item) => {
  const lines = linesOf(output);
  const at = lines.indexOf(heading);
  assert.notEqual(at, -1, output);
  const end = lines.findIndex((l, i) => i > at && !l.startsWith(INDENT));
  assert.ok(
    lines.slice(at + 1, end === -1 ? undefined : end).includes(listed(item)),
    output
  );
};

/** The heading line the report prints above the findings of `gate` */
const headingOf = (output, gate) =>
  linesOf(output).find((l) => l.startsWith(gate + " ("));

// Fixture gate ids, eslint rules, and weights
const GATE = {
  a: "writing/a",
  b: "writing/b",
  gone: "writing/gone",
  heavy: "writing/heavy",
  light: "writing/light",
  top: "writing/top",
  bare: "writing/bare",
  quoted: "writing/quoted",
  stray: "writing/stray",
  owner: "architecture/owner",
};
const ESLINT_RULE = { y: "x/y", z: "x/z" };
const RULE_ID = "layers/owned-literal";
const HEAVY = { [GATE.heavy]: 0.6 };

describe("quality-gates: A binding that names no gate", () => {
  describe("WHEN `yarn gates:check` runs over a binding whose gate file does not exist", () => {
    let result;
    before(async () => {
      const root = await fixture({ [GATE.a]: 0.8 }, [
        { gate: GATE.gone, eslint: ESLINT_RULE.y, partly: true },
      ]);
      result = await runIn(root, [], new Set([ESLINT_RULE.y]));
    });
    it("THEN exits with an error, naming the gate id", () => {
      assert.equal(result.code, 1);
      sectionHas(result.output, sections.noGate, GATE.gone);
    });
  });
});

describe("quality-gates: A gate bound in full twice", () => {
  describe("WHEN two bindings without `partly` name one gate", () => {
    let result;
    before(async () => {
      const root = await fixture({ [GATE.a]: 0.8 }, [
        { gate: GATE.a, eslint: ESLINT_RULE.y },
        { gate: GATE.a, eslint: ESLINT_RULE.z },
      ]);
      result = await runIn(root, [], new Set(Object.values(ESLINT_RULE)));
    });
    it("THEN exits with an error, naming the gate", () => {
      assert.equal(result.code, 1);
      sectionHas(result.output, sections.twiceInFull, GATE.a);
    });
  });
});

describe("quality-gates: A 1.0 gate nothing binds", () => {
  describe("WHEN `yarn gates:check` runs over a gate of weight 1.0 that only a `partly` binding names", () => {
    const HEAVIEST = "1.0";
    let result;
    before(async () => {
      const root = await fixture({ [GATE.a]: HEAVIEST }, [
        { gate: GATE.a, eslint: ESLINT_RULE.y, partly: true },
      ]);
      result = await runIn(root, [], new Set([ESLINT_RULE.y]));
    });
    it("THEN exits with an error, naming the gate", () => {
      assert.equal(result.code, 1);
      sectionHas(result.output, sections.heavyUnbound, GATE.a);
    });
  });
});

describe("quality-gates: A gate file the linter rejects", () => {
  describe("WHEN `yarn gates:check` runs over a gate file whose weight is off the scale", () => {
    const OFF_SCALE = 8;
    const ERROR = `${GATE.a}: weight is ${OFF_SCALE}`;
    // A gate the linter rejects needs no index change on top
    const STALE_INDEX = `${INDEX} is stale`;
    let result;
    before(async () => {
      const root = await fixture({ [GATE.a]: OFF_SCALE }, []);
      result = await runIn(root, [], NO_RULES);
    });
    it("THEN exits with an error, naming the gate", () => {
      assert.equal(result.code, 1);
      assert.ok(
        linesOf(result.output).some((l) => l.startsWith(listed(ERROR))),
        result.output
      );
      assert.ok(!result.output.includes(STALE_INDEX), result.output);
    });
  });
});

// The fixture client links the real client's packages, so eslint resolves from it
const NODE_MODULES = "node_modules";
const REAL_ROOT = await rootAbove(import.meta.dirname);
const CLIENT_NODE_MODULES = path.join(
  REAL_ROOT,
  (await readConfig(REAL_ROOT)).layout.client,
  NODE_MODULES
);
const lintConfig = (block) =>
  `const layers = { rules: { "owned-literal": { create: () => ({}) } } };\nexport default [{ plugins: { layers } }, ${block}];\n`;
const clientFile = (rel) => path.posix.join(LAYOUT.client, rel);
const LINTED = {
  package: "package.json",
  a: "src/a/a.js",
  b: "src/b/b.js",
  config: "eslint.config.mjs",
};
const LINTED_FILES = {
  [clientFile(LINTED.package)]: JSON.stringify({
    scripts: { lint: "eslint src" },
  }),
  [clientFile(LINTED.a)]: "export const a = 1;\n",
  [clientFile(LINTED.b)]: "export const b = 1;\n",
};
const ESLINT_CONFIG = clientFile(LINTED.config);

/** A repository whose client lints `src` under `config`, for the real `eslintRuleIsOn` */
const lintFixture = async (config) => {
  const root = await fixture({ [GATE.owner]: 0.8 }, [
    { gate: GATE.owner, eslint: RULE_ID },
  ]);
  await writeAll(root, { ...LINTED_FILES, [ESLINT_CONFIG]: config });
  // The fixture sits outside the repository, so eslint resolves through this link
  await fs.symlink(
    CLIENT_NODE_MODULES,
    path.join(root, LAYOUT.client, NODE_MODULES)
  );
  return root;
};

describe("quality-gates: A rule the configuration turns on", () => {
  // src/b is walked after src/a, so reading only the first file misses the rule
  const BLOCK = `{ files: ["src/b/*.js"], rules: { "${RULE_ID}": "error" } }`;
  const HEADING = `${GATE.owner} (weight 0.8) settled by yarn lint (${RULE_ID})`;

  describe("WHEN a gate is bound to an ESLint rule that is `error` for one linted file", () => {
    let result;
    before(async () => {
      result = await run(await lintFixture(lintConfig(BLOCK)), []);
    });
    it("THEN prints the gate as settled by `yarn lint` with the rule id", () => {
      assert.equal(result.code, 0, result.output);
      assert.equal(headingOf(result.output, GATE.owner), HEADING);
    });
  });
});

describe("quality-gates: A rule nothing turns on", () => {
  const BLOCKS = [
    ["off", `{ files: ["**/*.js"], rules: { "${RULE_ID}": "off" } }`],
    ["absent", `{}`],
  ];
  const OFF = REPORT.ruleOff(GATE.owner, RULE_ID);

  describe("WHEN a gate is bound to an ESLint rule that is off, or absent, for every linted file", () => {
    for (const [label, block] of BLOCKS) {
      it(`THEN exits with an error, naming the gate and the rule (${label})`, async () => {
        const result = await run(await lintFixture(lintConfig(block)), []);
        assert.equal(result.code, 1);
        sectionHas(result.output, sections.rulesOff, OFF);
      });
    }
  });
});

// A check that returns the findings of `findings.json` beside the fixture and appends a line to `runs.log` per run
const FINDINGS_FILE = "findings.json";
const RUNS_LOG = "runs.log";
const ONE_RUN = "run\n";
const FAKE_CHECK = `import fs from "node:fs";
import path from "node:path";
export const run = async ({ root }) => {
  fs.appendFileSync(path.join(root, ${JSON.stringify(
    RUNS_LOG
  )}), ${JSON.stringify(ONE_RUN)});
  return JSON.parse(fs.readFileSync(path.join(root, ${JSON.stringify(
    FINDINGS_FILE
  )}), "utf8"));
};
`;
const FAKE = "fake";
const FAKE_CHECK_FILE = `${FAKE}.mjs`;
const FAKE_CHECK_PATH = path.posix.join(LAYOUT.checks, FAKE_CHECK_FILE);

// A fixture gate `<topic>/<name>` is settled by the fake check's kind `<name>`
const kindOf = (gate) => path.posix.basename(gate);

const finding = (gate, key) => ({
  kind: kindOf(gate),
  key,
  where: `src/${key ?? "file"}.ts`,
});

/** A binding of `gate` to the fake check's kind for it */
const fake = (gate) => ({ gate, check: FAKE, kinds: [kindOf(gate)] });

const findingsOf = (...found) => ({ [FINDINGS_FILE]: JSON.stringify(found) });
const listOf = (...lines) => ({
  [LIST_PATH]: LIST_HEADER + lines.map((l) => `${l}\n`).join(""),
});
const line = (gate, key) => `${gate}: ${key}`;

/** A repository whose `fake` check returns `findings`, with the exclude list `lines` */
const checkFixture = async ({
  gates,
  bindings = Object.keys(gates).map(fake),
  findings,
  lines = [],
}) => {
  const root = await fixture(gates, bindings);
  await writeAll(root, {
    [FAKE_CHECK_PATH]: FAKE_CHECK,
    ...findingsOf(...findings),
    ...listOf(...lines),
  });
  return root;
};

// Finding keys and the lines that list them
const KEY = { x: "x", y: "y", z: "z", a: "a", gone: "gone" };
const HEAVY_LINE = {
  x: line(GATE.heavy, KEY.x),
  y: line(GATE.heavy, KEY.y),
  a: line(GATE.heavy, KEY.a),
  z: line(GATE.heavy, KEY.z),
  gone: line(GATE.heavy, KEY.gone),
};

describe("quality-gates: A gate nothing binds", () => {
  describe("WHEN `yarn gates:check` runs over a gate that no binding names", () => {
    const HEADING = `${GATE.a} (weight 0.8) ${LEFT_TO_REVIEW}`;
    let result;
    let root;
    before(async () => {
      root = await checkFixture({
        gates: { [GATE.a]: 0.8 },
        bindings: [],
        findings: [],
      });
      result = await runIn(root, [], NO_RULES);
    });
    it("THEN prints the gate as left to `gates-review`, and runs no check", async () => {
      assert.equal(result.code, 0, result.output);
      assert.equal(headingOf(result.output, GATE.a), HEADING);
      await assert.rejects(fs.access(path.join(root, RUNS_LOG)), MISSING);
    });
  });
});

describe("quality-gates: A rule that settles part of a gate", () => {
  const HEADING = `${GATE.a} (weight 0.8) ${LEFT_TO_REVIEW}, partly settled by yarn lint (${RULE_ID})`;

  describe("WHEN a gate's only binding is an ESLint rule marked `partly`", () => {
    let result;
    before(async () => {
      const root = await fixture({ [GATE.a]: 0.8 }, [
        { gate: GATE.a, eslint: RULE_ID, partly: true },
      ]);
      result = await runIn(root, [], new Set([RULE_ID]));
    });
    it("THEN prints the gate as left to `gates-review`, partly settled by `yarn lint` with the rule id", () => {
      assert.equal(result.code, 0, result.output);
      assert.equal(headingOf(result.output, GATE.a), HEADING);
    });
  });
});

describe("quality-gates: A finding kind with no binding", () => {
  describe("WHEN a check returns a finding of a kind no binding names", () => {
    let result;
    before(async () => {
      const root = await checkFixture({
        gates: HEAVY,
        findings: [finding(GATE.stray, KEY.x)],
      });
      result = await runIn(root, [], NO_RULES);
    });
    it("THEN exits with an error, naming the check and the kind", () => {
      assert.equal(result.code, 1);
      sectionHas(
        result.output,
        sections.unbound,
        line(FAKE, kindOf(GATE.stray))
      );
    });
  });
});

describe("quality-gates: A finding kind bound to two gates", () => {
  describe("WHEN two bindings name one kind of one check", () => {
    const KIND = "a";
    const BOTH = `${line(FAKE, KIND)} (${GATE.a}, ${GATE.b})`;
    let result;
    before(async () => {
      const root = await checkFixture({
        gates: { [GATE.a]: 0.6, [GATE.b]: 0.6 },
        bindings: [
          { gate: GATE.a, check: FAKE, kinds: [KIND] },
          { gate: GATE.b, check: FAKE, kinds: [KIND] },
        ],
        findings: [],
      });
      result = await runIn(root, [], NO_RULES);
    });
    it("THEN exits with an error, naming the kind and both gates", () => {
      assert.equal(result.code, 1);
      sectionHas(result.output, sections.kindTwice, BOTH);
    });
  });
});

/** The heading line above the first finding line that starts with `key` */
const headingAbove = (output, key) => {
  const lines = linesOf(output);
  return lines
    .slice(
      0,
      lines.findIndex((l) => l.trim().startsWith(key))
    )
    .findLast((l) => /^\S/.test(l));
};

describe("quality-gates: Two gates settled by one check", () => {
  describe("WHEN two gates are bound to kinds of one check", () => {
    let result;
    let runs;
    before(async () => {
      const root = await checkFixture({
        gates: { [GATE.a]: 0.6, [GATE.b]: 0.6 },
        findings: [finding(GATE.a, KEY.x), finding(GATE.b, KEY.y)],
      });
      result = await runIn(root, [], NO_RULES);
      runs = await fs.readFile(path.join(root, RUNS_LOG), ENCODING);
    });
    it("THEN runs the check once and reports each finding under its own gate", () => {
      assert.equal(runs, ONE_RUN);
      assert.ok(headingAbove(result.output, KEY.x).startsWith(GATE.a + " "));
      assert.ok(headingAbove(result.output, KEY.y).startsWith(GATE.b + " "));
    });
  });
});

describe("quality-gates: A finding the list lacks", () => {
  describe("WHEN a check returns a finding of a gate of weight 0.6 that has no line in the exclude list", () => {
    const FINDING_LINE = `  ${KEY.x}    (src/${KEY.x}.ts)`;
    let result;
    before(async () => {
      const root = await checkFixture({
        gates: HEAVY,
        findings: [finding(GATE.heavy, KEY.x)],
      });
      result = await runIn(root, [], NO_RULES);
    });
    it("THEN exits with an error, printing the finding's place under its gate", () => {
      assert.equal(result.code, 1);
      assert.ok(
        headingAbove(result.output, KEY.x).startsWith(GATE.heavy + " ")
      );
      assert.ok(linesOf(result.output).includes(FINDING_LINE), result.output);
    });
  });
});

describe("quality-gates: A quoted weight", () => {
  describe("WHEN a check returns an unlisted finding of a gate whose weight is written `'0.8'`", () => {
    const QUOTED = "'0.8'";
    let result;
    before(async () => {
      const root = await checkFixture({
        gates: { [GATE.quoted]: QUOTED },
        findings: [finding(GATE.quoted, KEY.x)],
      });
      result = await runIn(root, [], NO_RULES);
    });
    it("THEN exits with an error", () => {
      assert.equal(result.code, 1, result.output);
    });
  });
});

describe("quality-gates: A failing gate's block", () => {
  // A fix wrapped over two lines prints unwrapped on one
  const WRAPPED_FIX = "Fix: Split the\nmodule.\n";
  const TOP_HEADING = `${GATE.top} (weight 0.8)`;
  const BLOCK = [
    "  Rule: A rule.",
    "  Fix: Split the module.",
    "  x    (src/x.ts)",
  ];

  describe("WHEN a check returns an unlisted finding for a gate of weight 0.8", () => {
    let result;
    before(async () => {
      const root = await checkFixture({
        gates: {
          [GATE.light]: 0.6,
          [GATE.top]: { weight: 0.8, fix: WRAPPED_FIX },
        },
        findings: [finding(GATE.top, KEY.x), finding(GATE.light, KEY.y)],
      });
      result = await runIn(root, [], NO_RULES);
    });
    it("THEN prints the gate id with `(weight 0.8)`, then the rule and the fix of its gate file, above the finding's place", () => {
      const lines = linesOf(result.output);
      assert.ok(lines[0].startsWith(TOP_HEADING), lines[0]);
      assert.deepEqual(lines.slice(1, 4), BLOCK);
    });
  });
});

describe("quality-gates: A checked gate without a fix", () => {
  describe("WHEN a check settles a gate whose file has no `Fix:` line", () => {
    let result;
    before(async () => {
      const root = await checkFixture({
        gates: { [GATE.bare]: { weight: 0.6, fix: "" } },
        findings: [],
      });
      result = await runIn(root, [], NO_RULES);
    });
    it("THEN exits with an error, naming the gate", () => {
      assert.equal(result.code, 1);
      sectionHas(result.output, sections.noFix, GATE.bare);
    });
  });
});

describe("quality-gates: A finding of a 0.4 gate", () => {
  describe("WHEN a check returns a finding of a gate of weight 0.4 that has no line in the exclude list", () => {
    const WARNING = `  warning: ${KEY.x}`;
    const LIGHT_HEADING = `${GATE.light} (weight 0.4)`;
    let result;
    before(async () => {
      const root = await checkFixture({
        gates: { [GATE.light]: 0.4 },
        findings: [finding(GATE.light, KEY.x)],
      });
      result = await runIn(root, [], NO_RULES);
    });
    it("THEN prints the finding as a warning under its gate and exits without an error", () => {
      assert.equal(result.code, 0);
      const lines = linesOf(result.output);
      const at = lines.findIndex((l) => l.startsWith(WARNING));
      assert.notEqual(at, -1, result.output);
      assert.ok(
        lines
          .slice(0, at)
          .findLast((l) => /^\S/.test(l))
          .startsWith(LIGHT_HEADING)
      );
    });
  });
});

describe("quality-gates: A stale line of a 0.4 gate", () => {
  describe("WHEN a line of the exclude list names a finding of a gate of weight 0.4 that no check returns", () => {
    const GONE = line(GATE.light, KEY.gone);
    let result;
    before(async () => {
      const root = await checkFixture({
        gates: { [GATE.light]: 0.4 },
        findings: [],
        lines: [GONE],
      });
      result = await runIn(root, [], NO_RULES);
    });
    it("THEN exits with an error, naming the line", () => {
      assert.equal(result.code, 1);
      sectionHas(result.output, sections.stale(LIST_PATH), GONE);
    });
  });
});

describe("quality-gates: A stale line", () => {
  describe("WHEN a line names a finding no check returns", () => {
    let result;
    before(async () => {
      const root = await checkFixture({
        gates: HEAVY,
        findings: [finding(GATE.heavy, KEY.x)],
        lines: [HEAVY_LINE.x, HEAVY_LINE.gone],
      });
      result = await runIn(root, [], NO_RULES);
    });
    it("THEN exits with an error, naming the line to remove", () => {
      assert.equal(result.code, 1);
      sectionHas(result.output, sections.stale(LIST_PATH), HEAVY_LINE.gone);
    });
  });
});

describe("quality-gates: A duplicate line", () => {
  describe("WHEN the list holds one line twice", () => {
    let result;
    before(async () => {
      const root = await checkFixture({
        gates: HEAVY,
        findings: [finding(GATE.heavy, KEY.x)],
        lines: [HEAVY_LINE.x, HEAVY_LINE.x],
      });
      result = await runIn(root, [], NO_RULES);
    });
    it("THEN exits with an error, naming the line", () => {
      assert.equal(result.code, 1);
      sectionHas(result.output, sections.duplicate(LIST_PATH), HEAVY_LINE.x);
    });
  });
});

describe("quality-gates: A finding no line can hold", () => {
  // A light gate's keyed finding only warns, so the 0.4 row fails only if keyless findings ignore weight
  const WEIGHTS = [
    [GATE.heavy, 0.6],
    [GATE.light, 0.4],
  ];

  describe("WHEN a check returns a finding without a key", () => {
    for (const [gate, weight] of WEIGHTS) {
      it(`THEN exits with an error whatever the list holds (weight ${weight})`, async () => {
        const root = await checkFixture({
          gates: { [gate]: weight },
          findings: [finding(gate, undefined)],
        });
        await runIn(root, UPDATE, NO_RULES);
        const result = await runIn(root, [], NO_RULES);
        assert.equal(result.code, 1, result.output);
      });
    }
  });
});

describe("quality-gates: Rewriting the list", () => {
  describe("WHEN `yarn gates:check --update-excluded` runs", () => {
    let list;
    before(async () => {
      const root = await checkFixture({
        gates: HEAVY,
        findings: [
          finding(GATE.heavy, KEY.z),
          finding(GATE.heavy, undefined),
          finding(GATE.heavy, KEY.a),
        ],
        lines: [HEAVY_LINE.gone],
      });
      await runIn(root, UPDATE, NO_RULES);
      list = await fs.readFile(path.join(root, LIST_PATH), ENCODING);
    });
    it("THEN writes every current finding with a key to the list, sorted, under a header comment", () => {
      const [first, ...rest] = linesOf(list.trimEnd());
      assert.match(first, /^# /);
      assert.deepEqual(
        rest.filter((l) => !l.startsWith("#")),
        [HEAVY_LINE.a, HEAVY_LINE.z]
      );
    });
  });
});

describe("quality-gates: Rewriting the list over an unbound kind", () => {
  describe("WHEN `yarn gates:check --update-excluded` runs while a check returns a finding of a kind no binding names", () => {
    let result;
    let listBefore;
    let listAfter;
    before(async () => {
      const root = await checkFixture({
        gates: HEAVY,
        findings: [finding(GATE.heavy, KEY.x), finding(GATE.stray, KEY.y)],
        lines: [HEAVY_LINE.x, line(GATE.stray, KEY.y)],
      });
      const listFile = path.join(root, LIST_PATH);
      listBefore = await fs.readFile(listFile, ENCODING);
      result = await runIn(root, UPDATE, NO_RULES);
      listAfter = await fs.readFile(listFile, ENCODING);
    });
    it("THEN exits with an error naming the check and the kind, and leaves the list unchanged", () => {
      assert.equal(result.code, 1, result.output);
      sectionHas(
        result.output,
        sections.unbound,
        line(FAKE, kindOf(GATE.stray))
      );
      assert.equal(listAfter, listBefore);
    });
  });
});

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
const BASE = "base";
const HEAD = "head";
const STEPS = {
  init: ["init", "--quiet"],
  addAll: ["add", "."],
  commit: (message) => ["commit", "--quiet", "-m", message],
  tagBase: ["tag", BASE],
};
const AGAINST_BASE = ["--base", BASE];

const git = (root) => (args) =>
  promisify(execFile)(GIT, [...IDENTITY, ...args], { cwd: root });

const commitAll = async (root, message) => {
  await git(root)(STEPS.addAll);
  await git(root)(STEPS.commit(message));
};

/** Commits `baseFiles` tagged `base`, then `headFiles`, and runs the comparison against `base` */
const againstBase = async (root, baseFiles, headFiles) => {
  await writeAll(root, baseFiles);
  await git(root)(STEPS.init);
  await commitAll(root, BASE);
  await git(root)(STEPS.tagBase);
  await writeAll(root, headFiles);
  await commitAll(root, HEAD);
  return runIn(root, AGAINST_BASE, NO_RULES);
};

describe("quality-gates: A line the base list lacks", () => {
  describe("GIVEN a base branch whose list lacks a line the head's list has, for a gate its configuration binds to a check", () => {
    let result;
    before(async () => {
      const root = await checkFixture({
        gates: HEAVY,
        findings: [finding(GATE.heavy, KEY.x)],
        lines: [HEAVY_LINE.x],
      });
      result = await againstBase(
        root,
        {},
        {
          ...findingsOf(finding(GATE.heavy, KEY.x), finding(GATE.heavy, KEY.y)),
          ...listOf(HEAVY_LINE.x, HEAVY_LINE.y),
        }
      );
    });
    describe("WHEN `yarn gates:check --base <ref>` runs", () => {
      it("THEN exits with an error, naming the line", () => {
        assert.equal(result.code, 1);
        sectionHas(
          result.output,
          sections.added(LIST_PATH, BASE),
          HEAVY_LINE.y
        );
      });
    });
  });
});

describe("quality-gates: The pull request that adds a scripted gate", () => {
  describe("GIVEN a base branch whose configuration binds no check to a gate and that holds no old list of it", () => {
    let result;
    before(async () => {
      const root = await checkFixture({
        gates: { [GATE.a]: 0.6 },
        bindings: [],
        findings: [],
      });
      const gates = { [GATE.a]: 0.6, ...HEAVY };
      result = await againstBase(
        root,
        {},
        {
          ...gatesAndConfig(gates, [fake(GATE.heavy)]),
          ...findingsOf(finding(GATE.heavy, KEY.x)),
          ...listOf(HEAVY_LINE.x),
        }
      );
    });
    describe("WHEN `yarn gates:check --base <ref>` runs over lines for that gate", () => {
      it("THEN passes the comparison", () => {
        assert.equal(result.code, 0, result.output);
      });
    });
  });
});

describe("quality-gates: A base branch with only the map", () => {
  describe("GIVEN a base branch with no configuration, whose map settles a gate by a check and whose list lacks a line of that gate", () => {
    let result;
    before(async () => {
      result = await againstBase(
        await nextRoot(),
        {
          [OLD_MAP_PATH]: JSON.stringify({ [GATE.heavy]: { check: FAKE } }),
          ...listOf(HEAVY_LINE.x),
        },
        {
          ...gatesAndConfig(HEAVY, [fake(GATE.heavy)]),
          [FAKE_CHECK_PATH]: FAKE_CHECK,
          ...findingsOf(finding(GATE.heavy, KEY.x), finding(GATE.heavy, KEY.y)),
          ...listOf(HEAVY_LINE.x, HEAVY_LINE.y),
        }
      );
    });
    describe("WHEN `yarn gates:check --base <ref>` runs", () => {
      it("THEN exits with an error, naming the line", () => {
        assert.equal(result.code, 1);
        sectionHas(
          result.output,
          sections.added(LIST_PATH, BASE),
          HEAVY_LINE.y
        );
      });
    });
  });
});

describe("quality-gates: A base branch with only the old scenario list", () => {
  // The old list's check and kind, bound to a gate of the fixture
  const [OLD] = OLD_LISTS;
  const SCENARIO_GATE = "specs/scenario-has-test";
  const SCENARIO = { a: "cap: A", b: "cap: B" };
  const WHERE = { a: "s:1", b: "s:2" };
  const OLD_CHECK_FILE = `${OLD.check}.mjs`;
  const OLD_CHECK_PATH = path.posix.join(LAYOUT.checks, OLD_CHECK_FILE);
  const OLD_LIST_TEXT = `# old\n${SCENARIO.a}\n`;
  const scenarioFinding = (key, where) => ({ kind: OLD.kind, key, where });
  const LINE = {
    a: line(SCENARIO_GATE, SCENARIO.a),
    b: line(SCENARIO_GATE, SCENARIO.b),
  };

  describe("GIVEN a base branch with no configuration, no map, and no shared list, whose old scenario list lacks a scenario's line", () => {
    let result;
    before(async () => {
      result = await againstBase(
        await nextRoot(),
        { [OLD.path]: OLD_LIST_TEXT },
        {
          ...gatesAndConfig({ [SCENARIO_GATE]: 0.8 }, [
            { gate: SCENARIO_GATE, check: OLD.check, kinds: [OLD.kind] },
          ]),
          [OLD_CHECK_PATH]: FAKE_CHECK,
          ...findingsOf(
            scenarioFinding(SCENARIO.a, WHERE.a),
            scenarioFinding(SCENARIO.b, WHERE.b)
          ),
          ...listOf(LINE.a, LINE.b),
        }
      );
    });
    describe("WHEN `yarn gates:check --base <ref>` runs over the shared list holding that scenario's line under `specs/scenario-has-test`", () => {
      it("THEN exits with an error, naming the line", () => {
        assert.equal(result.code, 1);
        const added = sections.added(LIST_PATH, BASE);
        sectionHas(result.output, added, LINE.b);
        assert.ok(!linesOf(result.output).includes(listed(LINE.a)));
      });
    });
  });
});

// Entries of the fixture's shrink-only list
const ENTRY = { kept: "src/kept.ts", added: "src/added.ts" };
const shrinkListOf = (...entries) => ({
  [SHRINK_LIST]: JSON.stringify(entries),
});
const GROWN = REPORT.listEntry(SHRINK_LIST, ENTRY.added);

describe("quality-gates: An entry the base copy lacks", () => {
  describe("GIVEN a base branch whose copy of a shrink-only list lacks an entry the head's copy has", () => {
    let result;
    before(async () => {
      result = await againstBase(
        await fixture({ [GATE.a]: 0.8 }, []),
        shrinkListOf(ENTRY.kept),
        shrinkListOf(ENTRY.kept, ENTRY.added)
      );
    });
    describe("WHEN `yarn gates:check --base <ref>` runs", () => {
      it("THEN exits with an error, naming the list and the entry", () => {
        assert.equal(result.code, 1, result.output);
        sectionHas(result.output, sections.grown(BASE), GROWN);
        assert.ok(
          !result.output.includes(
            listed(REPORT.listEntry(SHRINK_LIST, ENTRY.kept))
          ),
          result.output
        );
      });
    });
  });
});

describe("quality-gates: A list the head no longer declares", () => {
  const UNDECLARED = {
    client: LAYOUT.client,
    gates: LAYOUT.gates,
    checks: LAYOUT.checks,
    excludeList: LAYOUT.excludeList,
  };

  describe("GIVEN a base branch whose configuration declares a shrink-only list that the head's configuration drops", () => {
    let result;
    before(async () => {
      result = await againstBase(
        await fixture({ [GATE.a]: 0.8 }, []),
        shrinkListOf(ENTRY.kept),
        {
          [CONFIG_FILE]: configOf([], UNDECLARED),
          ...shrinkListOf(ENTRY.kept, ENTRY.added),
        }
      );
    });
    describe("WHEN `yarn gates:check --base <ref>` runs over an entry the base's copy lacks", () => {
      it("THEN exits with an error, naming the list and the entry", () => {
        assert.equal(result.code, 1, result.output);
        sectionHas(result.output, sections.grown(BASE), GROWN);
      });
    });
  });
});

describe("quality-gates: A base without the list", () => {
  describe("GIVEN a base branch that holds no copy of a shrink-only list", () => {
    let result;
    before(async () => {
      result = await againstBase(
        await fixture({ [GATE.a]: 0.8 }, []),
        {},
        shrinkListOf(ENTRY.kept, ENTRY.added)
      );
    });
    describe("WHEN `yarn gates:check --base <ref>` runs", () => {
      it("THEN passes the comparison", () => {
        assert.equal(result.code, 0, result.output);
      });
    });
  });
});
