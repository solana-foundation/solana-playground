import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { LIST_PATH, MAP_PATH, run, runWith } from "./gates-check.mjs";
import { renderIndex } from "./lint-gates.mjs";

const tmp = fs.mkdtemp(path.join(os.tmpdir(), "gates-check-"));
after(async () => fs.rm(await tmp, { recursive: true, force: true }));

const writeAll = async (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, text);
  }
};

const gateFile = (weight) =>
  `---\nweight: ${weight}\ntest: judgement\n---\n\nA rule.\n`;

/** A repository with `gates` ({ id: weight }) and the map `map` */
const fixture = async (name, gates, map) => {
  const root = path.join(await tmp, name);
  const files = Object.fromEntries(
    Object.entries(gates).map(([id, w]) => [`${id}.md`, gateFile(w)])
  );
  await writeAll(root, {
    ...Object.fromEntries(
      Object.entries(files).map(([file, text]) => [
        `.agents/gates/${file}`,
        text,
      ])
    ),
    ".agents/gates/README.md": "# Gates\n",
    ".agents/gates/INDEX.md": renderIndex(map, files),
    [MAP_PATH]: JSON.stringify(map),
  });
  return root;
};

const runIn = async (root, args, on) =>
  runWith(async (_root, rule) => on.has(rule))(root, args);

describe("quality-gates: A gate with no map entry", () => {
  describe("WHEN `yarn gates:check` runs over a gate file that the map does not name", () => {
    let result;
    before(async () => {
      const root = await fixture(
        "unmapped",
        { "writing/a": 0.8, "writing/b": 0.6 },
        { "writing/a": { judgement: true } }
      );
      result = await runIn(root, [], new Set());
    });
    it("THEN exits with an error, naming the gate", () => {
      assert.equal(result.code, 1);
      assert.match(result.output, /writing\/b/);
    });
  });
});

describe("quality-gates: A map entry with no gate", () => {
  describe("WHEN `yarn gates:check` runs over a map entry whose gate file does not exist", () => {
    let result;
    before(async () => {
      const root = await fixture(
        "stale-entry",
        { "writing/a": 0.8 },
        {
          "writing/a": { judgement: true },
          "writing/gone": { judgement: true },
        }
      );
      result = await runIn(root, [], new Set());
    });
    it("THEN exits with an error, naming the entry", () => {
      assert.equal(result.code, 1);
      assert.match(result.output, /writing\/gone/);
    });
  });
});

describe("quality-gates: A gate file the linter rejects", () => {
  describe("WHEN `yarn gates:check` runs over a gate file whose weight is off the scale", () => {
    let result;
    before(async () => {
      const root = await fixture(
        "bad-weight",
        { "writing/a": 8 },
        { "writing/a": { judgement: true } }
      );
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
  const root = await fixture(
    name,
    { "architecture/owner": 0.8 },
    { "architecture/owner": { eslint: RULE } }
  );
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
  describe("WHEN a gate is mapped to an ESLint rule that is `error` for one linted file", () => {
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
  describe("WHEN a gate is mapped to an ESLint rule that is off, or absent, for every linted file", () => {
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

const finding = (gate, key, message = `${key} is wrong; fix it`) => ({
  gate,
  key,
  where: `src/${key ?? "file"}.ts`,
  message,
});

/** A repository whose `fake` check returns `findings`, with the exclude list `lines` */
const checkFixture = async (name, { gates, map, findings, lines = [] }) => {
  const root = await fixture(name, gates, map);
  await writeAll(root, {
    ".claude/skills/quality-gates/checks/fake.mjs": FAKE_CHECK,
    "findings.json": JSON.stringify(findings),
    [LIST_PATH]: `# header\n${lines.map((l) => `${l}\n`).join("")}`,
  });
  return root;
};

const FAKE = { check: "fake" };
const HEAVY = { "writing/heavy": 0.6 };

describe("quality-gates: A judgement gate", () => {
  describe("WHEN `yarn gates:check` runs over a gate mapped to judgement", () => {
    let result;
    let root;
    before(async () => {
      root = await checkFixture("judgement", {
        gates: { "writing/a": 0.8 },
        map: { "writing/a": { judgement: true, partly: RULE } },
        findings: [],
      });
      result = await runIn(root, [], new Set());
    });
    it("THEN prints the gate as left to `gates-review`, and runs no check", async () => {
      assert.equal(result.code, 0);
      assert.match(
        result.output,
        /writing\/a \(weight 0\.8\) left to gates-review, partly settled by yarn lint \(layers\/owned-literal\)/
      );
      await assert.rejects(fs.access(path.join(root, "runs.log")), {
        code: "ENOENT",
      });
    });
  });
});

describe("quality-gates: Two gates settled by one check", () => {
  describe("WHEN two gates are mapped to one check", () => {
    let result;
    let runs;
    before(async () => {
      const root = await checkFixture("one-check", {
        gates: { "writing/a": 0.6, "writing/b": 0.6 },
        map: { "writing/a": FAKE, "writing/b": FAKE },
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
        map: { "writing/heavy": FAKE },
        findings: [finding("writing/heavy", "x", "x is wrong; fix it")],
      });
      result = await runIn(root, [], new Set());
    });
    it("THEN exits with an error, printing the finding's place and message under its gate", () => {
      assert.equal(result.code, 1);
      assert.match(
        result.output,
        /writing\/heavy \(weight 0\.6\)[^\n]*\n {2}x {4}\(src\/x\.ts\)\n {4}x is wrong; fix it/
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
        map: { "writing/quoted": FAKE },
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
        gates: { "writing/light": 0.6, "writing/top": 0.8 },
        map: { "writing/light": FAKE, "writing/top": FAKE },
        findings: [finding("writing/top", "x"), finding("writing/light", "y")],
      });
      result = await runIn(root, [], new Set());
    });
    it("THEN prints the gate id with `(weight 0.8)` above the finding's place and message", () => {
      const lines = result.output.split("\n");
      assert.match(lines[0], /^writing\/top \(weight 0\.8\)/);
      assert.equal(lines[1], "  x    (src/x.ts)");
      assert.equal(lines[2], "    x is wrong; fix it");
    });
  });
});

describe("quality-gates: A finding of a 0.4 gate", () => {
  describe("WHEN a check returns a finding of a gate of weight 0.4 that has no line in the exclude list", () => {
    let result;
    before(async () => {
      const root = await checkFixture("light", {
        gates: { "writing/light": 0.4 },
        map: { "writing/light": FAKE },
        findings: [finding("writing/light", "x")],
      });
      result = await runIn(root, [], new Set());
    });
    it("THEN prints the finding as a warning under its gate and exits without an error", () => {
      assert.equal(result.code, 0);
      const lines = result.output.split("\n");
      const at = lines.findIndex((l) => l.startsWith("  warning: x"));
      assert.notEqual(at, -1, result.output);
      assert.match(lines[at - 1], /^writing\/light \(weight 0\.4\)/);
    });
  });
});

describe("quality-gates: A stale line of a 0.4 gate", () => {
  describe("WHEN a line of the exclude list names a finding of a gate of weight 0.4 that no check returns", () => {
    let result;
    before(async () => {
      const root = await checkFixture("light-stale", {
        gates: { "writing/light": 0.4 },
        map: { "writing/light": FAKE },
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
        map: { "writing/heavy": FAKE },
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
        map: { "writing/heavy": FAKE },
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
        map: { "writing/heavy": FAKE },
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
        map: { "writing/heavy": FAKE },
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

describe("quality-gates: A line the base list lacks", () => {
  describe("GIVEN a base branch whose list lacks a line the head's list has, for a gate mapped there", () => {
    let result;
    before(async () => {
      const root = await checkFixture("base-lacks", {
        gates: HEAVY,
        map: { "writing/heavy": FAKE },
        findings: [finding("writing/heavy", "x")],
        lines: ["writing/heavy: x"],
      });
      await git(root)("init", "--quiet");
      await commitAll(root, "base");
      await git(root)("tag", "base");
      await writeAll(root, {
        "findings.json": JSON.stringify([
          finding("writing/heavy", "x"),
          finding("writing/heavy", "y"),
        ]),
        [LIST_PATH]: "# header\nwriting/heavy: x\nwriting/heavy: y\n",
      });
      await commitAll(root, "head");
      result = await runIn(root, ["--base", "base"], new Set());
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
  describe("GIVEN a base branch whose map does not name a gate and that holds no old list of it", () => {
    let result;
    before(async () => {
      const root = await checkFixture("adds-gate", {
        gates: { "writing/a": 0.6 },
        map: { "writing/a": { judgement: true } },
        findings: [],
      });
      await git(root)("init", "--quiet");
      await commitAll(root, "base");
      await git(root)("tag", "base");
      await writeAll(root, {
        ".agents/gates/writing/heavy.md": gateFile(0.6),
        ".agents/gates/INDEX.md": renderIndex(
          { "writing/a": { judgement: true }, "writing/heavy": FAKE },
          { "writing/a.md": gateFile(0.6), "writing/heavy.md": gateFile(0.6) }
        ),
        [MAP_PATH]: JSON.stringify({
          "writing/a": { judgement: true },
          "writing/heavy": FAKE,
        }),
        "findings.json": JSON.stringify([finding("writing/heavy", "x")]),
        [LIST_PATH]: "# header\nwriting/heavy: x\n",
      });
      await commitAll(root, "head");
      result = await runIn(root, ["--base", "base"], new Set());
    });
    describe("WHEN `yarn gates:check --base <ref>` runs over lines for that gate", () => {
      it("THEN passes the comparison", () => {
        assert.equal(result.code, 0, result.output);
      });
    });
  });
});

describe("quality-gates: A base branch with only the old scenario list", () => {
  describe("GIVEN a base branch with no map and no shared list, whose old scenario list lacks a scenario's line", () => {
    let result;
    before(async () => {
      const root = path.join(await tmp, "old-list");
      await writeAll(root, {
        ".claude/skills/quality-spec-coverage/excluded.txt": "# old\ncap: A\n",
      });
      await git(root)("init", "--quiet");
      await commitAll(root, "base");
      await git(root)("tag", "base");
      await writeAll(root, {
        ".agents/gates/specs/scenario-has-test.md": gateFile(0.8),
        ".agents/gates/INDEX.md": renderIndex(
          { "specs/scenario-has-test": FAKE },
          { "specs/scenario-has-test.md": gateFile(0.8) }
        ),
        [MAP_PATH]: JSON.stringify({ "specs/scenario-has-test": FAKE }),
        ".claude/skills/quality-gates/checks/fake.mjs": FAKE_CHECK,
        "findings.json": JSON.stringify([
          finding("specs/scenario-has-test", "cap: A"),
          finding("specs/scenario-has-test", "cap: B"),
        ]),
        [LIST_PATH]:
          "# header\nspecs/scenario-has-test: cap: A\nspecs/scenario-has-test: cap: B\n",
      });
      await commitAll(root, "head");
      result = await runIn(root, ["--base", "base"], new Set());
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
