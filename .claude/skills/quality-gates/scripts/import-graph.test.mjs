import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { analyse } from "../checks/import-graph.mjs";
import { CONFIG_FILE, runWith } from "./gates-check.mjs";
import { renderIndex } from "./lint-gates.mjs";

const CONFIG = {
  layout: {
    client: "client-v2",
    gates: ".agents/gates",
    checks: ".claude/skills/quality-gates/checks",
    excludeList: ".claude/skills/quality-gates/excluded.txt",
    importGraph: { roots: ["src", "api"], layered: "src" },
  },
  limits: { coupling: 4 },
};
const LIST_PATH = CONFIG.layout.excludeList;
const COUPLING_LIMIT = CONFIG.limits.coupling;

const CHECK_MODULE = fileURLToPath(
  new URL("../checks/import-graph.mjs", import.meta.url)
);
const GIT_MODULE = fileURLToPath(
  new URL("../../quality-shared/scripts/git.mjs", import.meta.url)
);
const CLIENT_NODE_MODULES = fileURLToPath(
  new URL("../../../../client-v2/node_modules", import.meta.url)
);

const tmp = fs.mkdtemp(path.join(os.tmpdir(), "import-graph-"));
after(async () => fs.rm(await tmp, { recursive: true, force: true }));

const writeAll = async (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, text);
  }
};

// The check loads typescript and the `@/` alias from the client it analyses
const fixtureRoot = async (name) => {
  const root = path.join(await tmp, name);
  await writeAll(root, {
    [CONFIG_FILE]: JSON.stringify(CONFIG),
    "client-v2/tsconfig.json": JSON.stringify({
      compilerOptions: { paths: { "@/*": ["./src/*"] } },
    }),
  });
  await fs.symlink(
    CLIENT_NODE_MODULES,
    path.join(root, "client-v2/node_modules")
  );
  return root;
};

const src = (files) =>
  Object.fromEntries(
    Object.entries(files).map(([rel, text]) => [`client-v2/src/${rel}`, text])
  );

const others = Array.from({ length: COUPLING_LIMIT + 1 }, (_, i) => `e${i}`);
const importsOf = (names) =>
  names.map((n) => `import "@/entities/${n}";\n`).join("");

const splitSlice = (slice) => ({
  [`features/${slice}/model/a.ts`]: `export const a = 1;\n`,
  [`features/${slice}/ui/B.tsx`]: `export const B = () => null;\n`,
});

const SLICES = src({
  "features/joined/index.ts": `export * from "./ui/View";\n`,
  "features/joined/ui/View.tsx": `import { state } from "../model/state";\nexport const View = () => state;\n`,
  "features/joined/model/state.ts": `export const state = 1;\n`,
  "features/split/index.ts": `export * from "./model/a";\nexport * from "./ui/B";\n`,
  "features/split/model/a.ts": `export const a = 1;\n`,
  "features/split/ui/B.tsx": `export const B = () => null;\n`,
  ...Object.fromEntries(
    others.map((n) => [`entities/${n}/index.ts`, `export const ${n} = 1;\n`])
  ),
  "features/at-limit/model/deps.ts": importsOf(others.slice(0, COUPLING_LIMIT)),
  "features/over-limit/model/deps.ts": importsOf(others),
  "entities/gamma/index.ts": `export * from "./model/values";\n`,
  "entities/gamma/model/values.ts": `export const used = 1;\nexport const unused = 2;\n`,
  "features/caller/model/use.ts": `import { used } from "@/entities/gamma";\nexport const x = used;\n`,
  "features/caller/model/use.test.ts": `import { unused } from "@/entities/gamma";\n`,
  "entities/whole/index.ts": `export const one = 1;\nexport const two = 2;\n`,
  "utils/all.ts": `import * as whole from "@/entities/whole";\nexport const all = whole;\n`,
  "entities/delta/index.ts": `export const inSource = 1;\n`,
  "utils/tested.ts": `export const t = 1;\nif (import.meta.vitest) {\n  const { it, expect } = import.meta.vitest;\n  it("x", async () => expect((await import("@/entities/delta")).inSource).toBe(1));\n}\n`,
  "entities/epsilon/index.ts": `export const inElse = 1;\n`,
  "utils/branched.ts": `if (import.meta.vitest) {\n} else {\n  import("@/entities/epsilon");\n}\n`,
});

let findings;
before(async () => {
  const root = await fixtureRoot("slices");
  await writeAll(root, SLICES);
  ({ findings } = await analyse(root, CONFIG));
});

it("A root without client-v2/node_modules fails with a message naming yarn install", async () => {
  const root = path.join(await tmp, "no-modules");
  await writeAll(root, src({ "entities/x/index.ts": `export const x = 1;\n` }));
  await assert.rejects(
    analyse(root, CONFIG),
    /client-v2\/node_modules.*yarn install/
  );
});

const has = (line) => assert.ok(findings.includes(line), `missing ${line}`);
const lacks = (prefix) =>
  assert.deepEqual(
    findings.filter((f) => f.startsWith(prefix)),
    []
  );

describe("architecture-checks: A slice whose files import each other", () => {
  it("THEN reports no cohesion line for the slice", () =>
    lacks("cohesion: features/joined"));
});

describe("architecture-checks: Two groups joined only through the entry", () => {
  it("THEN reports cohesion: <layer>/<slice>", () =>
    has("cohesion: features/split"));
});

describe("architecture-checks: A slice at the limit", () => {
  it("THEN reports no coupling line for the slice", () =>
    lacks("coupling: features/at-limit"));
});

describe("architecture-checks: A slice over the limit", () => {
  it("THEN reports coupling: <layer>/<slice>", () =>
    has("coupling: features/over-limit"));
});

describe("architecture-checks: An export only a test imports", () => {
  it("THEN reports unused-export: <layer>/<slice>#unused and no line for used", () => {
    has("unused-export: entities/gamma#unused");
    lacks("unused-export: entities/gamma#used");
  });
});

describe("architecture-checks: An entry imported as a namespace", () => {
  it("THEN reports no unused-export line for the slice", () =>
    lacks("unused-export: entities/whole#"));
});

describe("architecture-checks: An export only an in-source test block imports", () => {
  it("THEN reports unused-export: <layer>/<slice>#inSource", () =>
    has("unused-export: entities/delta#inSource"));
});

describe("architecture-checks: An export the else branch of an in-source test block imports", () => {
  it("THEN reports no unused-export line for the slice", () =>
    lacks("unused-export: entities/epsilon#"));
});

const GATE_FILES = Object.fromEntries(
  [
    "architecture/cohesive-module",
    "architecture/narrow-coupling",
    "architecture/narrow-exports",
    "architecture/ui-in-current-structure",
  ].map((id) => [
    `${id}.md`,
    `---\nweight: 0.6\ntest: a count\n---\n\nA rule.\n\nFix: the fix of ${id}.\n`,
  ])
);
const graph = (gate, kinds) => ({ gate, check: "import-graph", kinds });
const BINDINGS = [
  graph("architecture/cohesive-module", ["cohesion"]),
  graph("architecture/narrow-coupling", ["coupling"]),
  graph("architecture/narrow-exports", ["unused-export"]),
  graph("architecture/ui-in-current-structure", ["legacy-ui"]),
];
const SETUP = {
  ...Object.fromEntries(
    Object.entries(GATE_FILES).map(([file, text]) => [
      `.agents/gates/${file}`,
      text,
    ])
  ),
  ".agents/gates/INDEX.md": renderIndex(BINDINGS, GATE_FILES),
  [CONFIG_FILE]: JSON.stringify({ ...CONFIG, bindings: BINDINGS }),
  ".claude/skills/quality-gates/checks/import-graph.mjs": `export * from ${JSON.stringify(
    CHECK_MODULE
  )};\n`,
};

const FINDING = "cohesion: features/split";
const FINDING_LINE = `architecture/cohesive-module: ${FINDING}`;
const ONE_FINDING = { ...SETUP, ...src(splitSlice("split")) };

const listOf = (lines) => ({
  [LIST_PATH]: `# header\n${lines.map((l) => `${l}\n`).join("")}`,
});

const noLint = async () => false;
const gatesCheck = runWith(noLint);

const listRun = async (name, lines, args = []) => {
  const root = await fixtureRoot(name);
  await writeAll(root, { ...ONE_FINDING, ...listOf(lines) });
  return gatesCheck(root, args);
};

describe("architecture-checks: A finding the list names", () => {
  it("THEN exits 0", async () => {
    const { code, output } = await listRun("named", [FINDING_LINE]);
    assert.equal(code, 0, output);
  });
});

describe("architecture-checks: A finding the list lacks", () => {
  it("THEN exits with an error naming the finding", async () => {
    const { code, output } = await listRun("lacks", []);
    assert.equal(code, 1);
    assert.match(output, new RegExp(`^ {2}${FINDING}`, "m"));
  });
});

describe("architecture-checks: The fix of each finding kind", () => {
  // The gates-engine delta removes this requirement; the engine prints each gate's fix from its gate file
  it("THEN prints each finding under a heading that names its fix", async () => {
    const root = await fixtureRoot("headings");
    await writeAll(root, {
      ...ONE_FINDING,
      ...src({
        ...Object.fromEntries(
          others.map((n) => [`entities/${n}/index.ts`, `export {};\n`])
        ),
        "features/over-limit/model/deps.ts": importsOf(others),
        "entities/lone/index.ts": `export const lone = 1;\n`,
      }),
    });
    const lines = (await gatesCheck(root, [])).output.split("\n");
    const assertFix = (finding, gate) => {
      const at = lines.findIndex((l) => l.startsWith(`  ${finding} `));
      assert.notEqual(at, -1, `missing ${finding}`);
      const top = lines.slice(0, at).findLastIndex((l) => /^\S/.test(l));
      assert.ok(
        lines[top].startsWith(`${gate} `),
        `${finding} under ${lines[top]}`
      );
      assert.ok(
        lines.slice(top, at).includes(`  Fix: the fix of ${gate}.`),
        lines.slice(top, at + 1).join("\n")
      );
    };
    assertFix(FINDING, "architecture/cohesive-module");
    assertFix("coupling: features/over-limit", "architecture/narrow-coupling");
    // The gate's fix names no number, so the place carries the count and the limit
    assert.ok(
      lines.includes(
        `  coupling: features/over-limit    (features/over-limit, Ce ${others.length}, limit ${COUPLING_LIMIT})`
      )
    );
    assertFix(
      "unused-export: entities/lone#lone",
      "architecture/narrow-exports"
    );
  });
});

describe("architecture-checks: A stale line", () => {
  it("THEN exits with an error naming the line", async () => {
    const stale = "architecture/cohesive-module: cohesion: features/gone";
    const { code, output } = await listRun("stale", [FINDING_LINE, stale]);
    assert.equal(code, 1);
    assert.match(output, new RegExp(`^ {2}${stale}$`, "m"));
  });
});

describe("architecture-checks: A duplicate line", () => {
  it("THEN exits with an error naming the line", async () => {
    const { code, output } = await listRun("duplicate", [
      FINDING_LINE,
      FINDING_LINE,
    ]);
    assert.equal(code, 1);
    assert.match(output, new RegExp(`^ {2}${FINDING_LINE}$`, "m"));
  });
});

describe("architecture-checks: Rewriting the list", () => {
  it("THEN writes every finding to the list, sorted, under a header comment", async () => {
    const root = await fixtureRoot("rewrite");
    // The analysis yields entities/lone's unused export before features/split's cohesion, so an unsorted write fails
    await writeAll(root, {
      ...ONE_FINDING,
      ...src({ "entities/lone/index.ts": `export const lone = 1;\n` }),
      ...listOf(["architecture/narrow-coupling: coupling: features/gone"]),
    });
    assert.equal((await gatesCheck(root, ["--update-excluded"])).code, 0);
    const [first, ...rest] = (
      await fs.readFile(path.join(root, LIST_PATH), "utf8")
    )
      .trimEnd()
      .split("\n");
    assert.match(first, /^# /);
    assert.deepEqual(
      rest.filter((l) => !l.startsWith("#")),
      [
        FINDING_LINE,
        "architecture/narrow-exports: unused-export: entities/lone#lone",
      ]
    );
  });
});

describe("architecture-checks: The coupling report", () => {
  it("THEN prints the slice's row with Ca 1 and Ce 2, and exits 0", async () => {
    const root = await fixtureRoot("report");
    const copy = path.join(
      root,
      ".claude/skills/quality-gates/checks/import-graph.mjs"
    );
    // The module's CLI reads the repository it sits in, so a copy in the fixture reports on the fixture
    await writeAll(root, {
      ...src({
        "entities/x/index.ts": `export const x = 1;\n`,
        "entities/y/index.ts": `export const y = 1;\n`,
        "features/hub/model/deps.ts": importsOf(["x", "y"]),
        "utils/use.ts": `import "@/features/hub/model/deps";\n`,
      }),
      ".claude/skills/quality-gates/checks/import-graph.mjs": await fs.readFile(
        CHECK_MODULE,
        "utf8"
      ),
      ".claude/skills/quality-shared/scripts/git.mjs": await fs.readFile(
        GIT_MODULE,
        "utf8"
      ),
    });
    // execFile rejects on a non-zero exit; the CLI guard matches only the real path of a symlinked tmpdir
    const { stdout } = await promisify(execFile)(process.execPath, [
      await fs.realpath(copy),
      "--report",
    ]);
    assert.match(stdout, /^features\/hub\s+1\s+2$/m);
  });
});

const gitFixture = async (name) => {
  const root = await fixtureRoot(name);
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
  const commit = async (files) => {
    await writeAll(root, files);
    await git("add", ".");
    await git("commit", "--quiet", "-m", "c");
  };
  return { root, git, commit };
};

describe("architecture-checks: A line the base list lacks", () => {
  it("THEN exits with an error naming the line", async () => {
    const { root, git, commit } = await gitFixture("base-lacks");
    await commit({ ...ONE_FINDING, ...listOf([FINDING_LINE]) });
    await git("tag", "base");
    const added = "architecture/cohesive-module: cohesion: features/twin";
    await commit({
      ...src(splitSlice("twin")),
      ...listOf([FINDING_LINE, added]),
    });
    const { code, output } = await gatesCheck(root, ["--base", "base"]);
    assert.equal(code, 1);
    assert.match(output, new RegExp(`^ {2}${added}$`, "m"));
  });
});

describe("architecture-checks: A base without the list", () => {
  it("THEN exits 0", async () => {
    const { root, git, commit } = await gitFixture("base-without");
    await commit(src(splitSlice("split")));
    await git("tag", "base");
    await commit({ ...SETUP, ...listOf([FINDING_LINE]) });
    const { code, output } = await gatesCheck(root, ["--base", "base"]);
    assert.equal(code, 0, output);
  });
});

let legacyRun;
// Both legacy scenarios read one run, started by whichever test asks first
const legacyResult = () =>
  (legacyRun ??= (async () => {
    const { root, git, commit } = await gitFixture("legacy");
    await commit({ ...ONE_FINDING, ...listOf([FINDING_LINE]) });
    await git("tag", "base");
    await commit(
      src({
        "components/Fresh.tsx": "export const Fresh = () => null;\n",
        "components/Fresh.test.tsx": "export {};\n",
      })
    );
    return gatesCheck(root, ["--base", "base"]);
  })());

describe("architecture-checks: A new component under a legacy root", () => {
  it("THEN exits with an error naming the file", async () => {
    const { code, output } = await legacyResult();
    assert.equal(code, 1);
    assert.match(output, /^ {2}client-v2\/src\/components\/Fresh\.tsx$/m);
  });
});

describe("architecture-checks: An uncommitted component under a legacy root", () => {
  it("THEN exits with an error naming the file", async () => {
    const { root, git, commit } = await gitFixture("legacy-uncommitted");
    await commit({ ...ONE_FINDING, ...listOf([FINDING_LINE]) });
    await git("tag", "base");
    await writeAll(
      root,
      src({ "components/Draft.tsx": "export const Draft = () => null;\n" })
    );
    const { code, output } = await gatesCheck(root, ["--base", "base"]);
    assert.equal(code, 1);
    assert.match(output, /^ {2}client-v2\/src\/components\/Draft\.tsx$/m);
  });
});

describe("architecture-checks: A component moved under a legacy root", () => {
  it("THEN exits with an error naming the file", async () => {
    const { root, git, commit } = await gitFixture("legacy-moved");
    await commit({
      ...ONE_FINDING,
      ...listOf([FINDING_LINE]),
      ...src({
        "features/moved/ui/Card.tsx": "export const Card = () => null;\n",
      }),
    });
    await git("tag", "base");
    await fs.mkdir(path.join(root, "client-v2/src/components"));
    await git(
      "mv",
      "client-v2/src/features/moved/ui/Card.tsx",
      "client-v2/src/components/Card.tsx"
    );
    await git("commit", "--quiet", "-m", "move");
    const { code, output } = await gatesCheck(root, ["--base", "base"]);
    assert.equal(code, 1);
    assert.match(output, /^ {2}client-v2\/src\/components\/Card\.tsx$/m);
  });
});

describe("architecture-checks: A new test file under a legacy root", () => {
  it("THEN reports no line for the file", async () => {
    const { output } = await legacyResult();
    assert.ok(!output.includes("Fresh.test.tsx"));
  });
});
