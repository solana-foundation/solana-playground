import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";

import { CONFIG_FILE } from "../../quality-shared/scripts/config.mjs";
import {
  actedBy,
  BASE,
  commit,
  commitBase,
  fixtureConfig,
  gitIn,
  linkClientModules,
  tempRoots,
  writeAll,
} from "../../quality-shared/scripts/fixture.mjs";
import { engineFiles } from "./fixture.mjs";
import { REPORT, run, runWith } from "./gates-check.mjs";
import { INDEX, LEFT_TO_REVIEW } from "./lint-gates.mjs";

const SHRINK_LIST = "client-v2/baseline.json";
// Spelled out, not built with REPORT, so a formatter that drops a part fails the test
const REPORTED_LINE = {
  ruleOff: "architecture/owner: layers/owned-literal",
  grown: "client-v2/baseline.json: src/added.ts",
  kept: "client-v2/baseline.json: src/kept.ts",
};
const LEGACY = {
  map: ".claude/skills/quality-gates/settled-by.json",
  lists: [
    {
      check: "scenario-coverage",
      kind: "untested-scenario",
      path: ".claude/skills/quality-spec-coverage/excluded.txt",
    },
  ],
};
const LAYOUT = {
  client: "client-v2",
  gates: ".agents/gates",
  checks: ".claude/skills/quality-gates/checks",
  excludeList: ".claude/skills/quality-gates/excluded.txt",
  shrinkOnly: [SHRINK_LIST],
  legacy: LEGACY,
};
const LIST_PATH = LAYOUT.excludeList;
const { sections } = REPORT;
const ENCODING = "utf8";
const README = { "README.md": "# Gates\n" };
const LIST_HEADER = "# header\n";
const UPDATE = ["--update-excluded"];
const NO_RULES = new Set();
const MISSING = { code: "ENOENT" };
const HEAD = "head";
const AGAINST_BASE = ["--base", BASE];

const nextRoot = tempRoots("gates-check-");

const RULE = "A rule.";
const FIX = "Fix it.";
const gateFile = (weight, fix = `Fix: ${FIX}\n`) =>
  `---\nweight: ${weight}\ntest: judgement\n---\n\n${RULE}\n\nFails: a.\nPasses: b.\n${fix}`;

/** The engine files of `gates` ({ id: weight, or { weight, fix } with the `Fix:` text its file holds }) */
const gatesAndConfig = (gates, bindings) =>
  engineFiles(
    { layout: LAYOUT, bindings },
    {
      ...README,
      ...Object.fromEntries(
        Object.entries(gates).map(([id, w]) => [
          `${id}.md`,
          typeof w === "object" ? gateFile(w.weight, w.fix) : gateFile(w),
        ])
      ),
    }
  );

const fixture = async (gates, bindings) => {
  const root = await nextRoot();
  await writeAll(root, gatesAndConfig(gates, bindings));
  return root;
};

const runIn = async (root, args, on = NO_RULES) =>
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

/** The heading line above the first finding line that starts with `key` */
const headingAbove = (output, key) => {
  const lines = linesOf(output);
  const at = lines.findIndex((l) => l.trim().startsWith(key));
  assert.notEqual(at, -1, output);
  return lines.slice(0, at).findLast((l) => /^\S/.test(l));
};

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
    const result = actedBy(async () => {
      const root = await fixture({ [GATE.a]: 0.8 }, [
        { gate: GATE.gone, eslint: ESLINT_RULE.y, partly: true },
      ]);
      return runIn(root, [], new Set([ESLINT_RULE.y]));
    });

    it("THEN exits with an error, naming the gate id", () => {
      assert.equal(result().code, 1);
      sectionHas(result().output, sections.noGate, GATE.gone);
    });
  });
});

describe("quality-gates: A gate bound in full twice", () => {
  describe("WHEN two bindings without `partly` name one gate", () => {
    const result = actedBy(async () => {
      const root = await fixture({ [GATE.a]: 0.8 }, [
        { gate: GATE.a, eslint: ESLINT_RULE.y },
        { gate: GATE.a, eslint: ESLINT_RULE.z },
      ]);
      return runIn(root, [], new Set(Object.values(ESLINT_RULE)));
    });

    it("THEN exits with an error, naming the gate", () => {
      assert.equal(result().code, 1);
      sectionHas(result().output, sections.twiceInFull, GATE.a);
    });
  });
});

describe("quality-gates: A 1.0 gate nothing binds", () => {
  describe("WHEN `yarn gates:check` runs over a gate of weight 1.0 that only a `partly` binding names", () => {
    const result = actedBy(async () => {
      const root = await fixture({ [GATE.a]: "1.0" }, [
        { gate: GATE.a, eslint: ESLINT_RULE.y, partly: true },
      ]);
      return runIn(root, [], new Set([ESLINT_RULE.y]));
    });

    it("THEN exits with an error, naming the gate", () => {
      assert.equal(result().code, 1);
      sectionHas(result().output, sections.heavyUnbound, GATE.a);
    });
  });
});

describe("quality-gates: A gate file the linter rejects", () => {
  describe("WHEN `yarn gates:check` runs over a gate file whose weight is off the scale", () => {
    const OFF_SCALE = 8;
    const ERROR = `${GATE.a}: weight is ${OFF_SCALE}`;
    // The fixture's index matches its files, so the weight is the only linter error
    const STALE_INDEX = `${INDEX} is stale`;
    const result = actedBy(async () =>
      runIn(await fixture({ [GATE.a]: OFF_SCALE }, []), [])
    );

    it("THEN exits with an error, naming the gate", () => {
      assert.equal(result().code, 1);
      assert.ok(
        linesOf(result().output).some((l) => l.startsWith(listed(ERROR))),
        result().output
      );
      assert.ok(!result().output.includes(STALE_INDEX), result().output);
    });
  });
});

const lintConfig = (block) =>
  `const layers = { rules: { "owned-literal": { create: () => ({}) } } };\nexport default [{ plugins: { layers } }, ${block}];\n`;
const clientFile = (rel) => path.posix.join(LAYOUT.client, rel);
const LINTED_FILES = {
  [clientFile("package.json")]: JSON.stringify({
    scripts: { lint: "eslint src" },
  }),
  [clientFile("src/a/a.js")]: "export const a = 1;\n",
  [clientFile("src/b/b.js")]: "export const b = 1;\n",
};
const ESLINT_CONFIG = clientFile("eslint.config.mjs");

/** A repository whose client lints `src` under `config`, for the real `eslintRuleIsOn` */
const lintFixture = async (config) => {
  const root = await fixture({ [GATE.owner]: 0.8 }, [
    { gate: GATE.owner, eslint: RULE_ID },
  ]);
  await writeAll(root, { ...LINTED_FILES, [ESLINT_CONFIG]: config });
  // The fixture sits outside the repository, so eslint resolves through this link
  await linkClientModules(root, LAYOUT.client);
  return root;
};

describe("quality-gates: A rule the configuration turns on", () => {
  // src/b is walked after src/a, so reading only the first file misses the rule
  const BLOCK = `{ files: ["src/b/*.js"], rules: { "${RULE_ID}": "error" } }`;
  const HEADING = `${GATE.owner} (weight 0.8) settled by yarn lint (${RULE_ID})`;

  describe("WHEN a gate is bound to an ESLint rule that is `error` for one linted file", () => {
    const result = actedBy(async () =>
      run(await lintFixture(lintConfig(BLOCK)), [])
    );

    it("THEN prints the gate as settled by `yarn lint` with the rule id", () => {
      assert.equal(result().code, 0, result().output);
      assert.equal(headingOf(result().output, GATE.owner), HEADING);
    });
  });
});

describe("quality-gates: A rule nothing turns on", () => {
  const BLOCKS = [
    `{ files: ["**/*.js"], rules: { "${RULE_ID}": "off" } }`,
    `{}`,
  ];

  describe("WHEN a gate is bound to an ESLint rule that is off, or absent, for every linted file", () => {
    const results = actedBy(async () => {
      const out = [];
      for (const block of BLOCKS) {
        out.push(await run(await lintFixture(lintConfig(block)), []));
      }
      return out;
    });

    it("THEN exits with an error, naming the gate and the rule", () => {
      for (const result of results()) {
        assert.equal(result.code, 1, result.output);
        sectionHas(result.output, sections.rulesOff, REPORTED_LINE.ruleOff);
      }
    });
  });
});

// A check that exports `kinds`, returns the findings of `findings.json` beside the fixture, and appends a line to `runs.log` per run
const FINDINGS_FILE = "findings.json";
const RUNS_LOG = "runs.log";
const ONE_RUN = "run\n";
const fakeCheck = (kinds) => `import fs from "node:fs";
import path from "node:path";
export const KINDS = ${JSON.stringify(
  Object.fromEntries(kinds.map((k) => [k, k]))
)};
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
const FAKE_CHECK_PATH = path.posix.join(LAYOUT.checks, `${FAKE}.mjs`);

// A fixture gate `<topic>/<name>` is settled by the fake check's kind `<name>`
const kindOf = (gate) => path.posix.basename(gate);

const finding = (gate, key) => ({
  kind: kindOf(gate),
  key,
  where: `src/${key ?? "file"}.ts`,
});

const fake = (gate) => ({ gate, check: FAKE, kinds: [kindOf(gate)] });

const findingsOf = (...found) => ({ [FINDINGS_FILE]: JSON.stringify(found) });
const listOf = (...lines) => ({
  [LIST_PATH]: LIST_HEADER + lines.map((l) => `${l}\n`).join(""),
});
const line = (gate, key) => `${gate}: ${key}`;

/** The kinds the bindings name for the fake check */
const fakeKinds = (bindings) => [
  ...new Set(bindings.filter((b) => b.check === FAKE).flatMap((b) => b.kinds)),
];

/** A repository whose `fake` check exports `kinds` and returns `findings`, with the exclude list `lines` */
const checkFixture = async ({
  gates,
  bindings = Object.keys(gates).map(fake),
  kinds = fakeKinds(bindings),
  findings,
  lines = [],
}) => {
  const root = await fixture(gates, bindings);
  await writeAll(root, {
    [FAKE_CHECK_PATH]: fakeCheck(kinds),
    ...findingsOf(...findings),
    ...listOf(...lines),
  });
  return root;
};

/** The run over a fresh {@link checkFixture} of `options` with `args`, and its root */
const checkRun = async (options, args = []) => {
  const root = await checkFixture(options);
  return { root, ...(await runIn(root, args)) };
};

const KEY = { x: "x", y: "y", z: "z", a: "a", gone: "gone" };
const HEAVY_LINE = Object.fromEntries(
  Object.values(KEY).map((k) => [k, line(GATE.heavy, k)])
);

describe("quality-gates: A gate nothing binds", () => {
  describe("WHEN `yarn gates:check` runs over a gate that no binding names", () => {
    const HEADING = `${GATE.a} (weight 0.8) ${LEFT_TO_REVIEW}`;
    const result = actedBy(() =>
      checkRun({ gates: { [GATE.a]: 0.8 }, bindings: [], findings: [] })
    );

    it("THEN prints the gate as left to `gates-review`, and runs no check", async () => {
      assert.equal(result().code, 0, result().output);
      assert.equal(headingOf(result().output, GATE.a), HEADING);
      await assert.rejects(
        fs.access(path.join(result().root, RUNS_LOG)),
        MISSING
      );
    });
  });
});

describe("quality-gates: A rule that settles part of a gate", () => {
  const HEADING = `${GATE.a} (weight 0.8) ${LEFT_TO_REVIEW}, partly settled by yarn lint (${RULE_ID})`;

  describe("WHEN a gate's only binding is an ESLint rule marked `partly`", () => {
    const result = actedBy(async () => {
      const root = await fixture({ [GATE.a]: 0.8 }, [
        { gate: GATE.a, eslint: RULE_ID, partly: true },
      ]);
      return runIn(root, [], new Set([RULE_ID]));
    });

    it("THEN prints the gate as left to `gates-review`, partly settled by `yarn lint` with the rule id", () => {
      assert.equal(result().code, 0, result().output);
      assert.equal(headingOf(result().output, GATE.a), HEADING);
    });
  });
});

describe("quality-gates: A finding kind with no binding", () => {
  describe("WHEN a check returns a finding of a kind no binding names", () => {
    const result = actedBy(() =>
      checkRun({ gates: HEAVY, findings: [finding(GATE.stray, KEY.x)] })
    );

    it("THEN exits with an error, naming the check and the kind", () => {
      assert.equal(result().code, 1);
      sectionHas(
        result().output,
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
    const result = actedBy(() =>
      checkRun({
        gates: { [GATE.a]: 0.6, [GATE.b]: 0.6 },
        bindings: [
          { gate: GATE.a, check: FAKE, kinds: [KIND] },
          { gate: GATE.b, check: FAKE, kinds: [KIND] },
        ],
        findings: [],
      })
    );

    it("THEN exits with an error, naming the kind and both gates", () => {
      assert.equal(result().code, 1);
      sectionHas(result().output, sections.kindTwice, BOTH);
    });
  });
});

describe("quality-gates: Two gates settled by one check", () => {
  describe("WHEN two gates are bound to kinds of one check", () => {
    const result = actedBy(() =>
      checkRun({
        gates: { [GATE.a]: 0.6, [GATE.b]: 0.6 },
        findings: [finding(GATE.a, KEY.x), finding(GATE.b, KEY.y)],
      })
    );

    it("THEN runs the check once and reports each finding under its own gate", async () => {
      const runs = await fs.readFile(
        path.join(result().root, RUNS_LOG),
        ENCODING
      );
      assert.equal(runs, ONE_RUN);
      assert.ok(headingAbove(result().output, KEY.x).startsWith(GATE.a + " "));
      assert.ok(headingAbove(result().output, KEY.y).startsWith(GATE.b + " "));
    });
  });
});

describe("quality-gates: A finding the list lacks", () => {
  describe("WHEN a check returns a finding of a gate of weight 0.6 that has no line in the exclude list", () => {
    const FINDING_LINE = `  ${KEY.x}    (src/${KEY.x}.ts)`;
    const result = actedBy(() =>
      checkRun({ gates: HEAVY, findings: [finding(GATE.heavy, KEY.x)] })
    );

    it("THEN exits with an error, printing the finding's place under its gate", () => {
      assert.equal(result().code, 1);
      assert.ok(
        headingAbove(result().output, KEY.x).startsWith(GATE.heavy + " ")
      );
      assert.ok(
        linesOf(result().output).includes(FINDING_LINE),
        result().output
      );
    });
  });
});

describe("quality-gates: A quoted weight", () => {
  describe("WHEN a check returns an unlisted finding of a gate whose weight is written `'0.8'`", () => {
    const result = actedBy(() =>
      checkRun({
        gates: { [GATE.quoted]: "'0.8'" },
        findings: [finding(GATE.quoted, KEY.x)],
      })
    );

    it("THEN exits with an error", () => {
      assert.equal(result().code, 1, result().output);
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
    const result = actedBy(() =>
      checkRun({
        gates: {
          [GATE.light]: 0.6,
          [GATE.top]: { weight: 0.8, fix: WRAPPED_FIX },
        },
        findings: [finding(GATE.top, KEY.x), finding(GATE.light, KEY.y)],
      })
    );

    it("THEN prints the gate id with `(weight 0.8)`, then the rule and the fix of its gate file, above the finding's place", () => {
      const lines = linesOf(result().output);
      assert.ok(lines[0].startsWith(TOP_HEADING), lines[0]);
      assert.deepEqual(lines.slice(1, 4), BLOCK);
    });
  });
});

describe("quality-gates: A checked gate without a fix", () => {
  describe("WHEN a check settles a gate whose file has no `Fix:` line", () => {
    const result = actedBy(() =>
      checkRun({
        gates: { [GATE.bare]: { weight: 0.6, fix: "" } },
        findings: [],
      })
    );

    it("THEN exits with an error, naming the gate", () => {
      assert.equal(result().code, 1);
      sectionHas(result().output, sections.noFix, GATE.bare);
    });
  });
});

describe("quality-gates: A finding of a 0.4 gate", () => {
  describe("WHEN a check returns a finding of a gate of weight 0.4 that has no line in the exclude list", () => {
    const WARNING = `warning: ${KEY.x}`;
    const LIGHT_HEADING = `${GATE.light} (weight 0.4)`;
    const result = actedBy(() =>
      checkRun({
        gates: { [GATE.light]: 0.4 },
        findings: [finding(GATE.light, KEY.x)],
      })
    );

    it("THEN prints the finding as a warning under its gate and exits without an error", () => {
      assert.equal(result().code, 0);
      assert.ok(
        headingAbove(result().output, WARNING).startsWith(LIGHT_HEADING)
      );
    });
  });
});

describe("quality-gates: A stale line of a 0.4 gate", () => {
  describe("WHEN a line of the exclude list names a finding of a gate of weight 0.4 that no check returns", () => {
    const GONE = line(GATE.light, KEY.gone);
    const result = actedBy(() =>
      checkRun({
        gates: { [GATE.light]: 0.4 },
        findings: [],
        lines: [GONE],
      })
    );

    it("THEN exits with an error, naming the line", () => {
      assert.equal(result().code, 1);
      sectionHas(result().output, sections.stale(LIST_PATH), GONE);
    });
  });
});

describe("quality-gates: A stale line", () => {
  describe("WHEN a line names a finding no check returns", () => {
    const result = actedBy(() =>
      checkRun({
        gates: HEAVY,
        findings: [finding(GATE.heavy, KEY.x)],
        lines: [HEAVY_LINE.x, HEAVY_LINE.gone],
      })
    );

    it("THEN exits with an error, naming the line to remove", () => {
      assert.equal(result().code, 1);
      sectionHas(result().output, sections.stale(LIST_PATH), HEAVY_LINE.gone);
    });
  });
});

describe("quality-gates: A duplicate line", () => {
  describe("WHEN the list holds one line twice", () => {
    const result = actedBy(() =>
      checkRun({
        gates: HEAVY,
        findings: [finding(GATE.heavy, KEY.x)],
        lines: [HEAVY_LINE.x, HEAVY_LINE.x],
      })
    );

    it("THEN exits with an error, naming the line", () => {
      assert.equal(result().code, 1);
      sectionHas(result().output, sections.duplicate(LIST_PATH), HEAVY_LINE.x);
    });
  });
});

describe("quality-gates: A finding no line can hold", () => {
  describe("WHEN a check returns a finding without a key", () => {
    // A 0.4 gate's keyed finding only warns, so this fails only if a keyless finding is weighed like one
    const result = actedBy(async () => {
      const root = await checkFixture({
        gates: { [GATE.light]: 0.4 },
        findings: [finding(GATE.light, undefined)],
      });
      await runIn(root, UPDATE);
      return runIn(root, []);
    });

    it("THEN exits with an error whatever the list holds", () => {
      assert.equal(result().code, 1, result().output);
    });
  });
});

describe("quality-gates: Rewriting the list", () => {
  describe("WHEN `yarn gates:check --update-excluded` runs", () => {
    const list = actedBy(async () => {
      const root = await checkFixture({
        gates: HEAVY,
        findings: [
          finding(GATE.heavy, KEY.z),
          finding(GATE.heavy, undefined),
          finding(GATE.heavy, KEY.a),
        ],
        lines: [HEAVY_LINE.gone],
      });
      await runIn(root, UPDATE);
      return fs.readFile(path.join(root, LIST_PATH), ENCODING);
    });

    it("THEN writes every current finding with a key to the list, sorted, under a header comment", () => {
      const [first, ...rest] = linesOf(list().trimEnd());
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
    const outcome = actedBy(async () => {
      const root = await checkFixture({
        gates: HEAVY,
        findings: [finding(GATE.heavy, KEY.x), finding(GATE.stray, KEY.y)],
        lines: [HEAVY_LINE.x, line(GATE.stray, KEY.y)],
      });
      const listFile = path.join(root, LIST_PATH);
      const listBefore = await fs.readFile(listFile, ENCODING);
      const result = await runIn(root, UPDATE);
      return {
        result,
        listBefore,
        listAfter: await fs.readFile(listFile, ENCODING),
      };
    });

    it("THEN exits with an error naming the check and the kind, and leaves the list unchanged", () => {
      const { result, listBefore, listAfter } = outcome();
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

/** Commits `baseFiles` tagged `base`, then `headFiles`, and runs the comparison against `base` */
const againstBase = async (root, baseFiles, headFiles) => {
  await writeAll(root, baseFiles);
  await commitBase(root);
  await writeAll(root, headFiles);
  await commit(root, HEAD);
  return runIn(root, AGAINST_BASE);
};

describe("quality-gates: A line the base list lacks", () => {
  describe("GIVEN a base branch whose list lacks a line the head's list has, for a gate its configuration binds to a check", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs", () => {
      const result = actedBy(async () => {
        const root = await checkFixture({
          gates: HEAVY,
          findings: [finding(GATE.heavy, KEY.x)],
          lines: [HEAVY_LINE.x],
        });
        return againstBase(
          root,
          {},
          {
            ...findingsOf(
              finding(GATE.heavy, KEY.x),
              finding(GATE.heavy, KEY.y)
            ),
            ...listOf(HEAVY_LINE.x, HEAVY_LINE.y),
          }
        );
      });

      it("THEN exits with an error, naming the line", () => {
        assert.equal(result().code, 1);
        sectionHas(
          result().output,
          sections.added(LIST_PATH, BASE),
          HEAVY_LINE.y
        );
      });
    });
  });
});

describe("quality-gates: The pull request that adds a scripted gate", () => {
  describe("GIVEN a base branch whose configuration binds none of the kinds of a gate and that holds no old list of it", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over lines for that gate", () => {
      const result = actedBy(async () => {
        const root = await checkFixture({
          gates: { [GATE.a]: 0.6 },
          bindings: [],
          findings: [],
        });
        return againstBase(
          root,
          {},
          {
            ...gatesAndConfig({ [GATE.a]: 0.6, ...HEAVY }, [fake(GATE.heavy)]),
            [FAKE_CHECK_PATH]: fakeCheck([kindOf(GATE.heavy)]),
            ...findingsOf(finding(GATE.heavy, KEY.x)),
            ...listOf(HEAVY_LINE.x),
          }
        );
      });

      it("THEN passes the comparison", () => {
        assert.equal(result().code, 0, result().output);
      });
    });
  });
});

describe("quality-gates: A base branch with only the map", () => {
  describe("GIVEN a base branch with no configuration, whose map settles a gate by a check and whose list lacks a line of that gate", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs", () => {
      const result = actedBy(async () =>
        againstBase(
          await nextRoot(),
          {
            [LEGACY.map]: JSON.stringify({ [GATE.heavy]: { check: FAKE } }),
            ...listOf(HEAVY_LINE.x),
          },
          {
            ...gatesAndConfig(HEAVY, [fake(GATE.heavy)]),
            [FAKE_CHECK_PATH]: fakeCheck([kindOf(GATE.heavy)]),
            ...findingsOf(
              finding(GATE.heavy, KEY.x),
              finding(GATE.heavy, KEY.y)
            ),
            ...listOf(HEAVY_LINE.x, HEAVY_LINE.y),
          }
        )
      );

      it("THEN exits with an error, naming the line", () => {
        assert.equal(result().code, 1);
        sectionHas(
          result().output,
          sections.added(LIST_PATH, BASE),
          HEAVY_LINE.y
        );
      });
    });
  });
});

describe("quality-gates: A base branch with only the old scenario list", () => {
  // The old list's check and kind, bound to a gate of the fixture
  const [OLD] = LEGACY.lists;
  const SCENARIO_GATE = "specs/scenario-has-test";
  const SCENARIO = { a: "cap: A", b: "cap: B" };
  const scenarioFinding = (key, where) => ({ kind: OLD.kind, key, where });
  const LINE = {
    a: line(SCENARIO_GATE, SCENARIO.a),
    b: line(SCENARIO_GATE, SCENARIO.b),
  };

  describe("GIVEN a base branch with no configuration, no map, and no shared list, whose old scenario list lacks a scenario's line", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over the shared list holding that scenario's line under `specs/scenario-has-test`", () => {
      const result = actedBy(async () =>
        againstBase(
          await nextRoot(),
          { [OLD.path]: `# old\n${SCENARIO.a}\n` },
          {
            ...gatesAndConfig({ [SCENARIO_GATE]: 0.8 }, [
              { gate: SCENARIO_GATE, check: OLD.check, kinds: [OLD.kind] },
            ]),
            [path.posix.join(LAYOUT.checks, `${OLD.check}.mjs`)]: fakeCheck([
              OLD.kind,
            ]),
            ...findingsOf(
              scenarioFinding(SCENARIO.a, "s:1"),
              scenarioFinding(SCENARIO.b, "s:2")
            ),
            ...listOf(LINE.a, LINE.b),
          }
        )
      );

      it("THEN exits with an error, naming the line", () => {
        assert.equal(result().code, 1);
        sectionHas(result().output, sections.added(LIST_PATH, BASE), LINE.b);
        assert.ok(!linesOf(result().output).includes(listed(LINE.a)));
      });
    });
  });
});

const ENTRY = { kept: "src/kept.ts", added: "src/added.ts" };
const shrinkListOf = (...entries) => ({
  [SHRINK_LIST]: JSON.stringify(entries),
});

describe("quality-gates: An entry the base copy lacks", () => {
  describe("GIVEN a base branch whose copy of a shrink-only list lacks an entry the head's copy has", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs", () => {
      const result = actedBy(async () =>
        againstBase(
          await fixture({ [GATE.a]: 0.8 }, []),
          shrinkListOf(ENTRY.kept),
          shrinkListOf(ENTRY.kept, ENTRY.added)
        )
      );

      it("THEN exits with an error, naming the list and the entry", () => {
        assert.equal(result().code, 1, result().output);
        sectionHas(result().output, sections.grown(BASE), REPORTED_LINE.grown);
        assert.ok(
          !result().output.includes(listed(REPORTED_LINE.kept)),
          result().output
        );
      });
    });
  });
});

describe("quality-gates: A list the head no longer declares", () => {
  const UNDECLARED = fixtureConfig({ layout: { ...LAYOUT, shrinkOnly: [] } });

  describe("GIVEN a base branch whose configuration declares a shrink-only list that the head's configuration drops", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over an entry the base's copy lacks", () => {
      const result = actedBy(async () =>
        againstBase(
          await fixture({ [GATE.a]: 0.8 }, []),
          shrinkListOf(ENTRY.kept),
          {
            [CONFIG_FILE]: JSON.stringify(UNDECLARED),
            ...shrinkListOf(ENTRY.kept, ENTRY.added),
          }
        )
      );

      it("THEN exits with an error, naming the list and the entry", () => {
        assert.equal(result().code, 1, result().output);
        sectionHas(result().output, sections.grown(BASE), REPORTED_LINE.grown);
      });
    });
  });
});

describe("quality-gates: A base without the list", () => {
  describe("GIVEN a base branch that holds no copy of a shrink-only list", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs", () => {
      const result = actedBy(async () =>
        againstBase(
          await fixture({ [GATE.a]: 0.8 }, []),
          {},
          shrinkListOf(ENTRY.kept, ENTRY.added)
        )
      );

      it("THEN passes the comparison", () => {
        assert.equal(result().code, 0, result().output);
      });
    });
  });
});

describe("quality-gates: A line the base branch removed after the head branched", () => {
  const TIP = "tip";
  const BRANCH = ["checkout", "--quiet", "-b", HEAD, `${BASE}~1`];
  const MOVE_TAG = ["tag", "--force", BASE];

  describe("GIVEN a base branch that removed a line of the list after the head branched from it", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over a head that still lists the line", () => {
      const result = actedBy(async () => {
        const root = await checkFixture({
          gates: HEAVY,
          findings: [finding(GATE.heavy, KEY.x), finding(GATE.heavy, KEY.y)],
          lines: [HEAVY_LINE.x, HEAVY_LINE.y],
        });
        await commitBase(root);
        await writeAll(root, {
          ...findingsOf(finding(GATE.heavy, KEY.x)),
          ...listOf(HEAVY_LINE.x),
        });
        await commit(root, TIP);
        await gitIn(root)(...MOVE_TAG);
        await gitIn(root)(...BRANCH);
        return runIn(root, AGAINST_BASE);
      });

      it("THEN passes the comparison", () => {
        assert.equal(result().code, 0, result().output);
      });
    });
  });
});

describe("quality-gates: A kind re-bound to a gate the base does not compare", () => {
  const KIND = kindOf(GATE.a);
  const bound = (gate) => [{ gate, check: FAKE, kinds: [KIND] }];
  const GATES = { [GATE.a]: 0.6, [GATE.b]: 0.6 };
  const ADDED = line(GATE.b, KEY.x);

  describe("GIVEN a base branch whose configuration binds a check's kind to one gate", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over a new line for that kind, bound to another gate", () => {
      const result = actedBy(async () => {
        const root = await checkFixture({
          gates: GATES,
          bindings: bound(GATE.a),
          findings: [],
        });
        return againstBase(
          root,
          {},
          {
            ...gatesAndConfig(GATES, bound(GATE.b)),
            ...findingsOf({ kind: KIND, key: KEY.x, where: KEY.x }),
            ...listOf(ADDED),
          }
        );
      });

      it("THEN exits with an error, naming the line", () => {
        assert.equal(result().code, 1, result().output);
        sectionHas(result().output, sections.added(LIST_PATH, BASE), ADDED);
      });
    });
  });
});

describe("quality-gates: A bound kind the check does not export", () => {
  describe("WHEN a binding names a kind its check does not export", () => {
    const result = actedBy(() =>
      checkRun({ gates: HEAVY, kinds: [], findings: [] })
    );

    it("THEN exits with an error, naming the check and the kind", () => {
      assert.equal(result().code, 1, result().output);
      sectionHas(
        result().output,
        sections.unexported,
        line(FAKE, kindOf(GATE.heavy))
      );
    });
  });
});

describe("quality-gates: An exported kind nothing binds", () => {
  const STRAY = kindOf(GATE.stray);

  describe("WHEN a check exports a kind no binding names", () => {
    const result = actedBy(() =>
      checkRun({
        gates: HEAVY,
        kinds: [kindOf(GATE.heavy), STRAY],
        findings: [],
      })
    );

    it("THEN exits with an error, naming the check and the kind", () => {
      assert.equal(result().code, 1, result().output);
      sectionHas(result().output, sections.unbound, line(FAKE, STRAY));
    });
  });
});

describe("gates-check", () => {
  it("rejects an ESLint binding whose rule id is empty", async () => {
    const binding = { gate: GATE.a, eslint: "" };
    const root = await fixture({ [GATE.a]: 0.8 }, [binding]);
    const result = await runIn(root, []);
    assert.equal(result.code, 1, result.output);
    sectionHas(result.output, sections.malformed, JSON.stringify(binding));
  });

  it("reports a list line without a separator in its own section", async () => {
    const BARE = "writing/heavy";
    const result = await checkRun({
      gates: HEAVY,
      findings: [],
      lines: [BARE],
    });
    assert.equal(result.code, 1, result.output);
    sectionHas(result.output, sections.malformedLines(LIST_PATH), BARE);
  });

  for (const [label, args] of [
    ["--base without a ref", ["--base"]],
    ["an unknown flag", ["--bsae", BASE]],
  ]) {
    it(`exits 2 on ${label}`, async () => {
      const root = await fixture({ [GATE.a]: 0.8 }, []);
      assert.equal((await runIn(root, args)).code, 2);
    });
  }
});
