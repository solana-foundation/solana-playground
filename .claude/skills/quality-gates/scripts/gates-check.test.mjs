import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { CONFIG_FILE, run, runWith } from "./gates-check.mjs";
import { renderIndex } from "./lint-gates.mjs";

const LAYOUT = {
  client: "client-v2",
  gates: ".agents/gates",
  checks: ".claude/skills/quality-gates/checks",
  excludeList: ".claude/skills/quality-gates/excluded.txt",
};
const configOf = (bindings) => JSON.stringify({ layout: LAYOUT, bindings });
const LIST_PATH = LAYOUT.excludeList;

const tmp = fs.mkdtemp(path.join(os.tmpdir(), "gates-check-"));
after(async () => fs.rm(await tmp, { recursive: true, force: true }));

const writeAll = async (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, text);
  }
};

const gateFile = (weight, fix = "Fix: Fix it.\n") =>
  `---\nweight: ${weight}\ntest: judgement\n---\n\nA rule.\n\nFails: a.\nPasses: b.\n${fix}`;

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
        `.agents/gates/${file}`,
        text,
      ])
    ),
    ".agents/gates/README.md": "# Gates\n",
    ".agents/gates/INDEX.md": renderIndex(bindings, files),
    [CONFIG_FILE]: configOf(bindings),
  };
};

const fixture = async (name, gates, bindings) => {
  const root = path.join(await tmp, name);
  await writeAll(root, gatesAndConfig(gates, bindings));
  return root;
};

const runIn = async (root, args, on) =>
  runWith(async (_root, rule) => on.has(rule))(root, args);

describe("quality-gates: A binding that names no gate", () => {
  describe("WHEN `yarn gates:check` runs over a binding whose gate file does not exist", () => {
    let result;
    before(async () => {
      const root = await fixture("stale-binding", { "writing/a": 0.8 }, [
        { gate: "writing/gone", eslint: "x/y", partly: true },
      ]);
      result = await runIn(root, [], new Set(["x/y"]));
    });
    it("THEN exits with an error, naming the gate id", () => {
      assert.equal(result.code, 1);
      assert.match(
        result.output,
        /name no gate file[^\n]*\n {2}writing\/gone$/m
      );
    });
  });
});

describe("quality-gates: A gate bound in full twice", () => {
  describe("WHEN two bindings without `partly` name one gate", () => {
    let result;
    before(async () => {
      const root = await fixture("bound-twice", { "writing/a": 0.8 }, [
        { gate: "writing/a", eslint: "x/y" },
        { gate: "writing/a", eslint: "x/z" },
      ]);
      result = await runIn(root, [], new Set(["x/y", "x/z"]));
    });
    it("THEN exits with an error, naming the gate", () => {
      assert.equal(result.code, 1);
      assert.match(result.output, /settle in full[^\n]*\n {2}writing\/a$/m);
    });
  });
});

describe("quality-gates: A 1.0 gate nothing binds", () => {
  describe("WHEN `yarn gates:check` runs over a gate of weight 1.0 that only a `partly` binding names", () => {
    let result;
    before(async () => {
      const root = await fixture("heavy-unbound", { "writing/a": "1.0" }, [
        { gate: "writing/a", eslint: "x/y", partly: true },
      ]);
      result = await runIn(root, [], new Set(["x/y"]));
    });
    it("THEN exits with an error, naming the gate", () => {
      assert.equal(result.code, 1);
      assert.match(
        result.output,
        /weight 1\.0 no binding[^\n]*\n {2}writing\/a$/m
      );
    });
  });
});

describe("quality-gates: A gate file the linter rejects", () => {
  describe("WHEN `yarn gates:check` runs over a gate file whose weight is off the scale", () => {
    let result;
    before(async () => {
      const root = await fixture("bad-weight", { "writing/a": 8 }, []);
      result = await runIn(root, [], new Set());
    });
    it("THEN exits with an error, naming the gate", () => {
      assert.equal(result.code, 1);
      assert.match(result.output, /^ {2}writing\/a: weight is 8/m);
      assert.doesNotMatch(result.output, /INDEX\.md is stale/);
    });
  });
});

const CLIENT_NODE_MODULES = fileURLToPath(
  new URL("../../../../client-v2/node_modules", import.meta.url)
);
const RULE = "layers/owned-literal";
const lintConfig = (block) =>
  `const layers = { rules: { "owned-literal": { create: () => ({}) } } };\nexport default [{ plugins: { layers } }, ${block}];\n`;

/** A repository whose client-v2 lints `src` under `config`, for the real `eslintRuleIsOn` */
const lintFixture = async (name, config) => {
  const root = await fixture(name, { "architecture/owner": 0.8 }, [
    { gate: "architecture/owner", eslint: RULE },
  ]);
  await writeAll(root, {
    "client-v2/package.json": JSON.stringify({
      scripts: { lint: "eslint src" },
    }),
    "client-v2/eslint.config.mjs": config,
    "client-v2/src/a/a.js": "export const a = 1;\n",
    "client-v2/src/b/b.js": "export const b = 1;\n",
  });
  // The fixture sits outside the repository, so eslint resolves through this link
  await fs.symlink(
    CLIENT_NODE_MODULES,
    path.join(root, "client-v2/node_modules")
  );
  return root;
};

describe("quality-gates: A rule the configuration turns on", () => {
  describe("WHEN a gate is bound to an ESLint rule that is `error` for one linted file", () => {
    let result;
    before(async () => {
      // src/b is walked after src/a, so reading only the first file misses the rule
      const root = await lintFixture(
        "rule-on",
        lintConfig(`{ files: ["src/b/*.js"], rules: { "${RULE}": "error" } }`)
      );
      result = await run(root, []);
    });
    it("THEN prints the gate as settled by `yarn lint` with the rule id", () => {
      assert.equal(result.code, 0, result.output);
      assert.match(
        result.output,
        /architecture\/owner \(weight 0\.8\) settled by yarn lint \(layers\/owned-literal\)/
      );
    });
  });
});

describe("quality-gates: A rule nothing turns on", () => {
  describe("WHEN a gate is bound to an ESLint rule that is off, or absent, for every linted file", () => {
    for (const [label, block] of [
      ["off", `{ files: ["**/*.js"], rules: { "${RULE}": "off" } }`],
      ["absent", `{}`],
    ]) {
      it(`THEN exits with an error, naming the gate and the rule (${label})`, async () => {
        const result = await run(
          await lintFixture(`rule-${label}`, lintConfig(block)),
          []
        );
        assert.equal(result.code, 1);
        assert.match(
          result.output,
          /no linted file turns on[^\n]*\n {2}architecture\/owner: layers\/owned-literal$/m
        );
      });
    }
  });
});

// A check that returns the findings of `findings.json` beside the fixture and appends a line to `runs.log` per run
const FAKE_CHECK = `import fs from "node:fs";
import path from "node:path";
export const run = async ({ root }) => {
  fs.appendFileSync(path.join(root, "runs.log"), "run\\n");
  return JSON.parse(fs.readFileSync(path.join(root, "findings.json"), "utf8"));
};
`;

// A fixture gate `<topic>/<name>` is settled by the fake check's kind `<name>`
const kindOf = (gate) => gate.slice(gate.indexOf("/") + 1);

const finding = (gate, key) => ({
  kind: kindOf(gate),
  key,
  where: `src/${key ?? "file"}.ts`,
});

/** A binding of `gate` to the fake check's kind for it */
const fake = (gate) => ({ gate, check: "fake", kinds: [kindOf(gate)] });

const FAKE_CHECK_PATH = `${LAYOUT.checks}/fake.mjs`;

/** A repository whose `fake` check returns `findings`, with the exclude list `lines` */
const checkFixture = async (
  name,
  { gates, bindings = Object.keys(gates).map(fake), findings, lines = [] }
) => {
  const root = await fixture(name, gates, bindings);
  await writeAll(root, {
    [FAKE_CHECK_PATH]: FAKE_CHECK,
    "findings.json": JSON.stringify(findings),
    [LIST_PATH]: `# header\n${lines.map((l) => `${l}\n`).join("")}`,
  });
  return root;
};

const HEAVY = { "writing/heavy": 0.6 };

describe("quality-gates: A gate nothing binds", () => {
  describe("WHEN `yarn gates:check` runs over a gate that no binding names", () => {
    let result;
    let root;
    before(async () => {
      root = await checkFixture("unbound", {
        gates: { "writing/a": 0.8 },
        bindings: [],
        findings: [],
      });
      result = await runIn(root, [], new Set());
    });
    it("THEN prints the gate as left to `gates-review`, and runs no check", async () => {
      assert.equal(result.code, 0, result.output);
      assert.match(
        result.output,
        /^writing\/a \(weight 0\.8\) left to gates-review$/m
      );
      await assert.rejects(fs.access(path.join(root, "runs.log")), {
        code: "ENOENT",
      });
    });
  });
});

describe("quality-gates: A rule that settles part of a gate", () => {
  describe("WHEN a gate's only binding is an ESLint rule marked `partly`", () => {
    let result;
    before(async () => {
      const root = await fixture("partly", { "writing/a": 0.8 }, [
        { gate: "writing/a", eslint: RULE, partly: true },
      ]);
      result = await runIn(root, [], new Set([RULE]));
    });
    it("THEN prints the gate as left to `gates-review`, partly settled by `yarn lint` with the rule id", () => {
      assert.equal(result.code, 0, result.output);
      assert.match(
        result.output,
        /^writing\/a \(weight 0\.8\) left to gates-review, partly settled by yarn lint \(layers\/owned-literal\)$/m
      );
    });
  });
});

describe("quality-gates: A finding kind with no binding", () => {
  describe("WHEN a check returns a finding of a kind no binding names", () => {
    let result;
    before(async () => {
      const root = await checkFixture("kind-unbound", {
        gates: HEAVY,
        findings: [finding("writing/stray", "x")],
        lines: [],
      });
      result = await runIn(root, [], new Set());
    });
    it("THEN exits with an error, naming the check and the kind", () => {
      assert.equal(result.code, 1);
      assert.match(result.output, /no binding[^\n]*\n {2}fake: stray$/m);
    });
  });
});

describe("quality-gates: A finding kind bound to two gates", () => {
  describe("WHEN two bindings name one kind of one check", () => {
    let result;
    before(async () => {
      const root = await checkFixture("kind-twice", {
        gates: { "writing/a": 0.6, "writing/b": 0.6 },
        bindings: [
          { gate: "writing/a", check: "fake", kinds: ["a"] },
          { gate: "writing/b", check: "fake", kinds: ["a"] },
        ],
        findings: [],
      });
      result = await runIn(root, [], new Set());
    });
    it("THEN exits with an error, naming the kind and both gates", () => {
      assert.equal(result.code, 1);
      assert.match(
        result.output,
        /two bindings[^\n]*\n {2}fake: a \(writing\/a, writing\/b\)$/m
      );
    });
  });
});

describe("quality-gates: Two gates settled by one check", () => {
  describe("WHEN two gates are bound to kinds of one check", () => {
    let result;
    let runs;
    before(async () => {
      const root = await checkFixture("one-check", {
        gates: { "writing/a": 0.6, "writing/b": 0.6 },
        findings: [finding("writing/a", "x"), finding("writing/b", "y")],
      });
      result = await runIn(root, [], new Set());
      runs = await fs.readFile(path.join(root, "runs.log"), "utf8");
    });
    it("THEN runs the check once and reports each finding under its own gate", () => {
      assert.equal(runs, "run\n");
      const lines = result.output.split("\n");
      const under = (key) =>
        lines
          .slice(
            0,
            lines.findIndex((l) => l.trim().startsWith(key))
          )
          .findLast((l) => /^\S/.test(l));
      assert.match(under("x"), /^writing\/a /);
      assert.match(under("y"), /^writing\/b /);
    });
  });
});

describe("quality-gates: A finding the list lacks", () => {
  describe("WHEN a check returns a finding of a gate of weight 0.6 that has no line in the exclude list", () => {
    let result;
    before(async () => {
      const root = await checkFixture("lacks", {
        gates: HEAVY,
        findings: [finding("writing/heavy", "x")],
      });
      result = await runIn(root, [], new Set());
    });
    it("THEN exits with an error, printing the finding's place under its gate", () => {
      assert.equal(result.code, 1);
      assert.match(
        result.output,
        /^writing\/heavy \(weight 0\.6\)[^\n]*\n(?: {2}(?:Rule|Fix): [^\n]*\n)*  x {4}\(src\/x\.ts\)$/m
      );
    });
  });
});

describe("quality-gates: A quoted weight", () => {
  describe("WHEN a check returns an unlisted finding of a gate whose weight is written `'0.8'`", () => {
    let result;
    before(async () => {
      const root = await checkFixture("quoted", {
        gates: { "writing/quoted": "'0.8'" },
        findings: [finding("writing/quoted", "x")],
      });
      result = await runIn(root, [], new Set());
    });
    it("THEN exits with an error", () => {
      assert.equal(result.code, 1, result.output);
    });
  });
});

describe("quality-gates: A failing gate's block", () => {
  describe("WHEN a check returns an unlisted finding for a gate of weight 0.8", () => {
    let result;
    before(async () => {
      const root = await checkFixture("block", {
        gates: {
          "writing/light": 0.6,
          "writing/top": { weight: 0.8, fix: "Fix: Split the\nmodule.\n" },
        },
        findings: [finding("writing/top", "x"), finding("writing/light", "y")],
      });
      result = await runIn(root, [], new Set());
    });
    it("THEN prints the gate id with `(weight 0.8)`, then the rule and the fix of its gate file, above the finding's place", () => {
      const lines = result.output.split("\n");
      assert.match(lines[0], /^writing\/top \(weight 0\.8\)/);
      assert.deepEqual(lines.slice(1, 4), [
        "  Rule: A rule.",
        "  Fix: Split the module.",
        "  x    (src/x.ts)",
      ]);
    });
  });
});

describe("quality-gates: A checked gate without a fix", () => {
  describe("WHEN a check settles a gate whose file has no `Fix:` line", () => {
    let result;
    before(async () => {
      const root = await checkFixture("no-fix", {
        gates: { "writing/bare": { weight: 0.6, fix: "" } },
        findings: [],
      });
      result = await runIn(root, [], new Set());
    });
    it("THEN exits with an error, naming the gate", () => {
      assert.equal(result.code, 1);
      assert.match(result.output, /no Fix: line[^\n]*\n {2}writing\/bare$/m);
    });
  });
});

describe("quality-gates: A finding of a 0.4 gate", () => {
  describe("WHEN a check returns a finding of a gate of weight 0.4 that has no line in the exclude list", () => {
    let result;
    before(async () => {
      const root = await checkFixture("light", {
        gates: { "writing/light": 0.4 },
        findings: [finding("writing/light", "x")],
      });
      result = await runIn(root, [], new Set());
    });
    it("THEN prints the finding as a warning under its gate and exits without an error", () => {
      assert.equal(result.code, 0);
      const lines = result.output.split("\n");
      const at = lines.findIndex((l) => l.startsWith("  warning: x"));
      assert.notEqual(at, -1, result.output);
      assert.match(
        lines.slice(0, at).findLast((l) => /^\S/.test(l)),
        /^writing\/light \(weight 0\.4\)/
      );
    });
  });
});

describe("quality-gates: A stale line of a 0.4 gate", () => {
  describe("WHEN a line of the exclude list names a finding of a gate of weight 0.4 that no check returns", () => {
    let result;
    before(async () => {
      const root = await checkFixture("light-stale", {
        gates: { "writing/light": 0.4 },
        findings: [],
        lines: ["writing/light: gone"],
      });
      result = await runIn(root, [], new Set());
    });
    it("THEN exits with an error, naming the line", () => {
      assert.equal(result.code, 1);
      assert.match(result.output, /^ {2}writing\/light: gone$/m);
    });
  });
});

describe("quality-gates: A stale line", () => {
  describe("WHEN a line names a finding no check returns", () => {
    let result;
    before(async () => {
      const root = await checkFixture("stale", {
        gates: HEAVY,
        findings: [finding("writing/heavy", "x")],
        lines: ["writing/heavy: x", "writing/heavy: gone"],
      });
      result = await runIn(root, [], new Set());
    });
    it("THEN exits with an error, naming the line to remove", () => {
      assert.equal(result.code, 1);
      assert.match(
        result.output,
        /name no current finding \(remove the line\):\n {2}writing\/heavy: gone$/m
      );
    });
  });
});

describe("quality-gates: A duplicate line", () => {
  describe("WHEN the list holds one line twice", () => {
    let result;
    before(async () => {
      const root = await checkFixture("duplicate", {
        gates: HEAVY,
        findings: [finding("writing/heavy", "x")],
        lines: ["writing/heavy: x", "writing/heavy: x"],
      });
      result = await runIn(root, [], new Set());
    });
    it("THEN exits with an error, naming the line", () => {
      assert.equal(result.code, 1);
      assert.match(
        result.output,
        /more than once \(remove the copies\):\n {2}writing\/heavy: x$/m
      );
    });
  });
});

describe("quality-gates: A finding no line can hold", () => {
  describe("WHEN a check returns a finding without a key", () => {
    let result;
    before(async () => {
      const root = await checkFixture("keyless", {
        gates: HEAVY,
        findings: [finding("writing/heavy", undefined)],
      });
      result = await runIn(root, ["--update-excluded"], new Set());
      result = await runIn(root, [], new Set());
    });
    it("THEN exits with an error whatever the list holds", () => {
      assert.equal(result.code, 1);
    });
  });
});

describe("quality-gates: Rewriting the list", () => {
  describe("WHEN `yarn gates:check --update-excluded` runs", () => {
    let list;
    before(async () => {
      const root = await checkFixture("rewrite", {
        gates: HEAVY,
        findings: [
          finding("writing/heavy", "z"),
          finding("writing/heavy", undefined),
          finding("writing/heavy", "a"),
        ],
        lines: ["writing/heavy: gone"],
      });
      await runIn(root, ["--update-excluded"], new Set());
      list = await fs.readFile(path.join(root, LIST_PATH), "utf8");
    });
    it("THEN writes every current finding with a key to the list, sorted, under a header comment", () => {
      const [first, ...rest] = list.trimEnd().split("\n");
      assert.match(first, /^# /);
      assert.deepEqual(
        rest.filter((l) => !l.startsWith("#")),
        ["writing/heavy: a", "writing/heavy: z"]
      );
    });
  });
});

const git =
  (root) =>
  (...args) =>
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

const commitAll = async (root, message) => {
  await git(root)("add", ".");
  await git(root)("commit", "--quiet", "-m", message);
};

/** Commits `baseFiles` tagged `base`, then `headFiles`, and runs the comparison against `base` */
const againstBase = async (root, baseFiles, headFiles) => {
  await writeAll(root, baseFiles);
  await git(root)("init", "--quiet");
  await commitAll(root, "base");
  await git(root)("tag", "base");
  await writeAll(root, headFiles);
  await commitAll(root, "head");
  return runIn(root, ["--base", "base"], new Set());
};

const findingsOf = (...found) => ({ "findings.json": JSON.stringify(found) });
const listOf = (...lines) => ({
  [LIST_PATH]: `# header\n${lines.map((l) => `${l}\n`).join("")}`,
});

describe("quality-gates: A line the base list lacks", () => {
  describe("GIVEN a base branch whose list lacks a line the head's list has, for a gate its configuration binds to a check", () => {
    let result;
    before(async () => {
      const root = await checkFixture("base-lacks", {
        gates: HEAVY,
        findings: [finding("writing/heavy", "x")],
        lines: ["writing/heavy: x"],
      });
      result = await againstBase(
        root,
        {},
        {
          ...findingsOf(
            finding("writing/heavy", "x"),
            finding("writing/heavy", "y")
          ),
          ...listOf("writing/heavy: x", "writing/heavy: y"),
        }
      );
    });
    describe("WHEN `yarn gates:check --base <ref>` runs", () => {
      it("THEN exits with an error, naming the line", () => {
        assert.equal(result.code, 1);
        assert.match(result.output, /lacks[^\n]*\n {2}writing\/heavy: y$/m);
      });
    });
  });
});

describe("quality-gates: The pull request that adds a scripted gate", () => {
  describe("GIVEN a base branch whose configuration binds no check to a gate and that holds no old list of it", () => {
    let result;
    before(async () => {
      const root = await checkFixture("adds-gate", {
        gates: { "writing/a": 0.6 },
        bindings: [],
        findings: [],
      });
      const gates = { "writing/a": 0.6, "writing/heavy": 0.6 };
      result = await againstBase(
        root,
        {},
        {
          ...gatesAndConfig(gates, [fake("writing/heavy")]),
          ...findingsOf(finding("writing/heavy", "x")),
          ...listOf("writing/heavy: x"),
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
      const root = path.join(await tmp, "old-map");
      result = await againstBase(
        root,
        {
          ".claude/skills/quality-gates/settled-by.json": JSON.stringify({
            "writing/heavy": { check: "fake" },
          }),
          ...listOf("writing/heavy: x"),
        },
        {
          ...gatesAndConfig(HEAVY, [fake("writing/heavy")]),
          [FAKE_CHECK_PATH]: FAKE_CHECK,
          ...findingsOf(
            finding("writing/heavy", "x"),
            finding("writing/heavy", "y")
          ),
          ...listOf("writing/heavy: x", "writing/heavy: y"),
        }
      );
    });
    describe("WHEN `yarn gates:check --base <ref>` runs", () => {
      it("THEN exits with an error, naming the line", () => {
        assert.equal(result.code, 1);
        assert.match(result.output, /lacks[^\n]*\n {2}writing\/heavy: y$/m);
      });
    });
  });
});

describe("quality-gates: A base branch with only the old scenario list", () => {
  describe("GIVEN a base branch with no configuration, no map, and no shared list, whose old scenario list lacks a scenario's line", () => {
    let result;
    before(async () => {
      const root = path.join(await tmp, "old-list");
      const gate = "specs/scenario-has-test";
      result = await againstBase(
        root,
        {
          ".claude/skills/quality-spec-coverage/excluded.txt":
            "# old\ncap: A\n",
        },
        {
          ...gatesAndConfig({ [gate]: 0.8 }, [
            { gate, check: "scenario-coverage", kinds: ["untested-scenario"] },
          ]),
          [`${LAYOUT.checks}/scenario-coverage.mjs`]: FAKE_CHECK,
          ...findingsOf(
            { kind: "untested-scenario", key: "cap: A", where: "s:1" },
            { kind: "untested-scenario", key: "cap: B", where: "s:2" }
          ),
          ...listOf(`${gate}: cap: A`, `${gate}: cap: B`),
        }
      );
    });
    describe("WHEN `yarn gates:check --base <ref>` runs over the shared list holding that scenario's line under `specs/scenario-has-test`", () => {
      it("THEN exits with an error, naming the line", () => {
        assert.equal(result.code, 1);
        assert.match(
          result.output,
          /lacks[^\n]*\n {2}specs\/scenario-has-test: cap: B$/m
        );
        assert.doesNotMatch(
          result.output,
          /^ {2}specs\/scenario-has-test: cap: A$/m
        );
      });
    });
  });
});
