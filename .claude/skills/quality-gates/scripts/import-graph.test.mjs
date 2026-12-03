import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { analyse, KIND } from "../checks/import-graph.mjs";
import { readConfig, rootAbove } from "./config.mjs";
import { CONFIG_FILE, runWith } from "./gates-check.mjs";
import { INDEX, renderIndex } from "./lint-gates.mjs";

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
const { layout } = CONFIG;
const LIST_PATH = layout.excludeList;
const COUPLING_LIMIT = CONFIG.limits.coupling;
const LAYERED = path.posix.join(layout.client, layout.importGraph.layered);

const CHECK = "import-graph";
const CHECK_FILE = `${CHECK}.mjs`;
const CHECK_MODULE = fileURLToPath(
  new URL("../checks/import-graph.mjs", import.meta.url)
);
const CONFIG_MODULE = fileURLToPath(new URL("./config.mjs", import.meta.url));
const GIT_MODULE = fileURLToPath(
  new URL("../../quality-shared/scripts/git.mjs", import.meta.url)
);
const REAL_ROOT = await rootAbove(path.dirname(CHECK_MODULE));
const NODE_MODULES = "node_modules";
const TSCONFIG = "tsconfig.json";
// The fixture client links the real client's packages, so the check finds typescript
const CLIENT_NODE_MODULES = path.join(
  REAL_ROOT,
  (await readConfig(REAL_ROOT)).layout.client,
  NODE_MODULES
);
const TMP_PREFIX = "import-graph-";
const ENCODING = "utf8";
const REPORT_FLAG = "--report";
const NO_MODULES = /client-v2\/node_modules.*yarn install/;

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

const TSCONFIG_TEXT = JSON.stringify({
  compilerOptions: { paths: { "@/*": ["./src/*"] } },
});

// The check loads typescript and the `@/` alias from the client it analyses
const fixtureRoot = async () => {
  const root = await nextRoot();
  await writeAll(root, {
    [CONFIG_FILE]: JSON.stringify(CONFIG),
    [path.posix.join(layout.client, TSCONFIG)]: TSCONFIG_TEXT,
  });
  await fs.symlink(
    CLIENT_NODE_MODULES,
    path.join(root, layout.client, NODE_MODULES)
  );
  return root;
};

/** The repository path of `rel` under the layered root */
const inLayered = (rel) => path.posix.join(LAYERED, rel);

const src = (files) =>
  Object.fromEntries(
    Object.entries(files).map(([rel, text]) => [inLayered(rel), text])
  );

const others = Array.from({ length: COUPLING_LIMIT + 1 }, (_, i) => `e${i}`);
const importsOf = (names) =>
  names.map((n) => `import "@/entities/${n}";\n`).join("");
const finding = (kind, subject) => `${kind}: ${subject}`;

const splitSlice = (slice) => ({
  [`${slice}/model/a.ts`]: `export const a = 1;\n`,
  [`${slice}/ui/B.tsx`]: `export const B = () => null;\n`,
});

const SLICE = {
  joined: "features/joined",
  split: "features/split",
  atLimit: "features/at-limit",
  overLimit: "features/over-limit",
  gamma: "entities/gamma",
  whole: "entities/whole",
  delta: "entities/delta",
  epsilon: "entities/epsilon",
  lone: "entities/lone",
  twin: "features/twin",
  gone: "features/gone",
  hub: "features/hub",
};
const SLICE_FILES = {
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
};
const SLICES = src(SLICE_FILES);
const LONE_FILES = { "entities/lone/index.ts": `export const lone = 1;\n` };
const NO_MODULES_FILES = { "entities/x/index.ts": `export const x = 1;\n` };

let findings;
before(async () => {
  const root = await fixtureRoot();
  await writeAll(root, SLICES);
  ({ findings } = await analyse(root, CONFIG));
});

it("A root without client-v2/node_modules fails with a message naming yarn install", async () => {
  const root = await nextRoot();
  await writeAll(root, src(NO_MODULES_FILES));
  await assert.rejects(analyse(root, CONFIG), NO_MODULES);
});

const has = (line) => assert.ok(findings.includes(line), line);
// A prefix that ends in `#` covers every export of a slice
const lacks = (prefix) =>
  assert.deepEqual(
    findings.filter((f) => f.startsWith(prefix)),
    []
  );
const exportOf = (slice, name = "") => `${slice}#${name}`;
const EXPORT = {
  lone: "lone",
  used: "used",
  unused: "unused",
  inSource: "inSource",
};

describe("architecture-checks: A slice whose files import each other", () => {
  it("THEN reports no cohesion line for the slice", () =>
    lacks(finding(KIND.cohesion, SLICE.joined)));
});

describe("architecture-checks: Two groups joined only through the entry", () => {
  it("THEN reports cohesion: <layer>/<slice>", () =>
    has(finding(KIND.cohesion, SLICE.split)));
});

describe("architecture-checks: A slice at the limit", () => {
  it("THEN reports no coupling line for the slice", () =>
    lacks(finding(KIND.coupling, SLICE.atLimit)));
});

describe("architecture-checks: A slice over the limit", () => {
  it("THEN reports coupling: <layer>/<slice>", () =>
    has(finding(KIND.coupling, SLICE.overLimit)));
});

describe("architecture-checks: An export only a test imports", () => {
  it("THEN reports unused-export: <layer>/<slice>#unused and no line for used", () => {
    has(finding(KIND.unusedExport, exportOf(SLICE.gamma, EXPORT.unused)));
    lacks(finding(KIND.unusedExport, exportOf(SLICE.gamma, EXPORT.used)));
  });
});

describe("architecture-checks: An entry imported as a namespace", () => {
  it("THEN reports no unused-export line for the slice", () =>
    lacks(finding(KIND.unusedExport, exportOf(SLICE.whole))));
});

describe("architecture-checks: An export only an in-source test block imports", () => {
  it("THEN reports unused-export: <layer>/<slice>#inSource", () =>
    has(finding(KIND.unusedExport, exportOf(SLICE.delta, EXPORT.inSource))));
});

describe("architecture-checks: An export the else branch of an in-source test block imports", () => {
  it("THEN reports no unused-export line for the slice", () =>
    lacks(finding(KIND.unusedExport, exportOf(SLICE.epsilon))));
});

// The fixture's gates, one per finding kind of the check
const GATE = {
  cohesion: "architecture/cohesive-module",
  coupling: "architecture/narrow-coupling",
  exports: "architecture/narrow-exports",
  legacy: "architecture/ui-in-current-structure",
};
const fixOf = (id) => `the fix of ${id}.`;
const fixLine = (id) => `  Fix: ${fixOf(id)}`;
const GATE_FILES = Object.fromEntries(
  Object.values(GATE).map((id) => [
    `${id}.md`,
    `---\nweight: 0.6\ntest: a count\n---\n\nA rule.\n\nFix: ${fixOf(id)}\n`,
  ])
);
const BINDINGS = [
  [GATE.cohesion, KIND.cohesion],
  [GATE.coupling, KIND.coupling],
  [GATE.exports, KIND.unusedExport],
  [GATE.legacy, KIND.legacyUi],
].map(([gate, kind]) => ({ gate, check: CHECK, kinds: [kind] }));
const SETUP = {
  ...Object.fromEntries(
    Object.entries(GATE_FILES).map(([file, text]) => [
      path.posix.join(layout.gates, file),
      text,
    ])
  ),
  [path.posix.join(layout.gates, INDEX)]: renderIndex(BINDINGS, GATE_FILES),
  [CONFIG_FILE]: JSON.stringify({ ...CONFIG, bindings: BINDINGS }),
  [path.posix.join(layout.checks, CHECK_FILE)]: `export * from ${JSON.stringify(
    CHECK_MODULE
  )};\n`,
};

const FINDING = finding(KIND.cohesion, SLICE.split);
const line = (gate, found) => `${gate}: ${found}`;
const FINDING_LINE = line(GATE.cohesion, FINDING);
const ONE_FINDING = { ...SETUP, ...src(splitSlice(SLICE.split)) };
const LONE_EXPORT = finding(
  KIND.unusedExport,
  exportOf(SLICE.lone, EXPORT.lone)
);
const OVER_LIMIT = finding(KIND.coupling, SLICE.overLimit);
const GONE = {
  cohesion: line(GATE.cohesion, finding(KIND.cohesion, SLICE.gone)),
  coupling: line(GATE.coupling, finding(KIND.coupling, SLICE.gone)),
};
const TWIN = line(GATE.cohesion, finding(KIND.cohesion, SLICE.twin));

const listOf = (lines) => ({
  [LIST_PATH]: `# header\n${lines.map((l) => `${l}\n`).join("")}`,
});
// A report line of the engine: two spaces, then the finding or the file
const reported = (text) => `  ${text}`;
const outputHas = (output, text) =>
  assert.ok(output.split("\n").includes(reported(text)), output);

const noLint = async () => false;
const gatesCheck = runWith(noLint);
const UPDATE = ["--update-excluded"];

const listRun = async (lines, args = []) => {
  const root = await fixtureRoot();
  await writeAll(root, { ...ONE_FINDING, ...listOf(lines) });
  return gatesCheck(root, args);
};

describe("architecture-checks: A finding the list names", () => {
  it("THEN exits 0", async () => {
    const { code, output } = await listRun([FINDING_LINE]);
    assert.equal(code, 0, output);
  });
});

describe("architecture-checks: A finding the list lacks", () => {
  it("THEN exits with an error naming the finding", async () => {
    const { code, output } = await listRun([]);
    assert.equal(code, 1);
    assert.ok(output.split("\n").some((l) => l.startsWith(reported(FINDING))));
  });
});

describe("architecture-checks: The fix of each finding kind", () => {
  const OVER_LIMIT_FILES = {
    ...Object.fromEntries(
      others.map((n) => [`entities/${n}/index.ts`, `export {};\n`])
    ),
    "features/over-limit/model/deps.ts": importsOf(others),
    ...LONE_FILES,
  };
  // The gate's fix names no number, so the place carries the count and the limit
  const OVER_LIMIT_LINE = `${OVER_LIMIT}    (${SLICE.overLimit}, Ce ${others.length}, limit ${COUPLING_LIMIT})`;

  // The gates-engine delta removes this requirement; the engine prints each gate's fix from its gate file
  it("THEN prints each finding under a heading that names its fix", async () => {
    const root = await fixtureRoot();
    await writeAll(root, { ...ONE_FINDING, ...src(OVER_LIMIT_FILES) });
    const lines = (await gatesCheck(root, [])).output.split("\n");
    const assertFix = (found, gate) => {
      const at = lines.findIndex((l) => l.startsWith(reported(found) + " "));
      assert.notEqual(at, -1, found);
      const top = lines.slice(0, at).findLastIndex((l) => /^\S/.test(l));
      assert.ok(lines[top].startsWith(gate + " "), lines[top]);
      assert.ok(
        lines.slice(top, at).includes(fixLine(gate)),
        lines.slice(top, at + 1).join("\n")
      );
    };
    assertFix(FINDING, GATE.cohesion);
    assertFix(OVER_LIMIT, GATE.coupling);
    assert.ok(lines.includes(reported(OVER_LIMIT_LINE)));
    assertFix(LONE_EXPORT, GATE.exports);
  });
});

describe("architecture-checks: A stale line", () => {
  it("THEN exits with an error naming the line", async () => {
    const { code, output } = await listRun([FINDING_LINE, GONE.cohesion]);
    assert.equal(code, 1);
    outputHas(output, GONE.cohesion);
  });
});

describe("architecture-checks: A duplicate line", () => {
  it("THEN exits with an error naming the line", async () => {
    const { code, output } = await listRun([FINDING_LINE, FINDING_LINE]);
    assert.equal(code, 1);
    outputHas(output, FINDING_LINE);
  });
});

describe("architecture-checks: Rewriting the list", () => {
  it("THEN writes every finding to the list, sorted, under a header comment", async () => {
    const root = await fixtureRoot();
    // The analysis yields entities/lone's unused export before features/split's cohesion, so an unsorted write fails
    await writeAll(root, {
      ...ONE_FINDING,
      ...src(LONE_FILES),
      ...listOf([GONE.coupling]),
    });
    assert.equal((await gatesCheck(root, UPDATE)).code, 0);
    const [first, ...rest] = (
      await fs.readFile(path.join(root, LIST_PATH), ENCODING)
    )
      .trimEnd()
      .split("\n");
    assert.match(first, /^# /);
    assert.deepEqual(
      rest.filter((l) => !l.startsWith("#")),
      [FINDING_LINE, line(GATE.exports, LONE_EXPORT)]
    );
  });
});

// The module's CLI reads the repository it sits in, so a copy in the fixture reports on the fixture
const CLI_MODULES = [CHECK_MODULE, CONFIG_MODULE, GIT_MODULE];
const cliIn = async (root, files) => {
  await writeAll(root, files);
  for (const from of CLI_MODULES) {
    await writeAll(root, {
      [path.relative(REAL_ROOT, from)]: await fs.readFile(from, ENCODING),
    });
  }
  // The CLI guard matches only the real path of a symlinked tmpdir
  return fs.realpath(path.join(root, path.relative(REAL_ROOT, CHECK_MODULE)));
};

describe("architecture-checks: The coupling report", () => {
  const HUB_DEPS = ["x", "y"];
  const REPORT_FILES = {
    "entities/x/index.ts": `export const x = 1;\n`,
    "entities/y/index.ts": `export const y = 1;\n`,
    "features/hub/model/deps.ts": importsOf(HUB_DEPS),
    "utils/use.ts": `import "@/features/hub/model/deps";\n`,
  };
  const HUB_ROW = /^(\S+)\s+(\d+)\s+(\d+)$/;
  const HUB_ROW_VALUES = [SLICE.hub, "1", "2"];

  it("THEN prints the slice's row with Ca 1 and Ce 2, and exits 0", async () => {
    const cli = await cliIn(await fixtureRoot(), src(REPORT_FILES));
    // execFile rejects on a non-zero exit
    const { stdout } = await promisify(execFile)(process.execPath, [
      cli,
      REPORT_FLAG,
    ]);
    const rows = stdout.split("\n").map((l) => HUB_ROW.exec(l)?.slice(1));
    assert.deepEqual(
      rows.find((r) => r?.[0] === SLICE.hub),
      HUB_ROW_VALUES
    );
  });
});

describe("the import-graph CLI", () => {
  it("exits 2 without --report", async () => {
    const cli = await cliIn(await fixtureRoot(), {});
    await assert.rejects(promisify(execFile)(process.execPath, [cli]), {
      code: 2,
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
const STEPS = {
  init: ["init", "--quiet"],
  addAll: ["add", "."],
  commit: (message) => ["commit", "--quiet", "-m", message],
  tagBase: ["tag", BASE],
  move: (from, to) => ["mv", from, to],
};
const AGAINST_BASE = ["--base", BASE];
const COMMIT_MESSAGE = "c";

const gitFixture = async () => {
  const root = await fixtureRoot();
  const git = (args) =>
    promisify(execFile)(GIT, [...IDENTITY, ...args], { cwd: root });
  await git(STEPS.init);
  const commit = async (files) => {
    await writeAll(root, files);
    await git(STEPS.addAll);
    await git(STEPS.commit(COMMIT_MESSAGE));
  };
  return { root, git, commit };
};

describe("architecture-checks: A line the base list lacks", () => {
  it("THEN exits with an error naming the line", async () => {
    const { root, git, commit } = await gitFixture();
    await commit({ ...ONE_FINDING, ...listOf([FINDING_LINE]) });
    await git(STEPS.tagBase);
    await commit({
      ...src(splitSlice(SLICE.twin)),
      ...listOf([FINDING_LINE, TWIN]),
    });
    const { code, output } = await gatesCheck(root, AGAINST_BASE);
    assert.equal(code, 1);
    outputHas(output, TWIN);
  });
});

describe("architecture-checks: A base without the list", () => {
  it("THEN exits 0", async () => {
    const { root, git, commit } = await gitFixture();
    await commit(src(splitSlice(SLICE.split)));
    await git(STEPS.tagBase);
    await commit({ ...SETUP, ...listOf([FINDING_LINE]) });
    const { code, output } = await gatesCheck(root, AGAINST_BASE);
    assert.equal(code, 0, output);
  });
});

// Components under `components/`, a root of the layered folder that is no layer
const LEGACY = {
  fresh: "components/Fresh.tsx",
  freshTest: "components/Fresh.test.tsx",
  draft: "components/Draft.tsx",
  moved: "components/Card.tsx",
  movedFrom: "features/moved/ui/Card.tsx",
  dir: "components",
};
const COMPONENT = (name) => `export const ${name} = () => null;\n`;
const EMPTY_MODULE = "export {};\n";
const UI_EXT = ".tsx";

let legacyRun;
// Both legacy scenarios read one run, started by whichever test asks first
const legacyResult = () =>
  (legacyRun ??= (async () => {
    const { root, git, commit } = await gitFixture();
    await commit({ ...ONE_FINDING, ...listOf([FINDING_LINE]) });
    await git(STEPS.tagBase);
    await commit(
      src({
        [LEGACY.fresh]: COMPONENT(path.basename(LEGACY.fresh, UI_EXT)),
        [LEGACY.freshTest]: EMPTY_MODULE,
      })
    );
    return gatesCheck(root, AGAINST_BASE);
  })());

describe("architecture-checks: A new component under a legacy root", () => {
  it("THEN exits with an error naming the file", async () => {
    const { code, output } = await legacyResult();
    assert.equal(code, 1);
    outputHas(output, inLayered(LEGACY.fresh));
  });
});

describe("architecture-checks: An uncommitted component under a legacy root", () => {
  it("THEN exits with an error naming the file", async () => {
    const { root, git, commit } = await gitFixture();
    await commit({ ...ONE_FINDING, ...listOf([FINDING_LINE]) });
    await git(STEPS.tagBase);
    await writeAll(
      root,
      src({ [LEGACY.draft]: COMPONENT(path.basename(LEGACY.draft, UI_EXT)) })
    );
    const { code, output } = await gatesCheck(root, AGAINST_BASE);
    assert.equal(code, 1);
    outputHas(output, inLayered(LEGACY.draft));
  });
});

describe("architecture-checks: A component moved under a legacy root", () => {
  it("THEN exits with an error naming the file", async () => {
    const { root, git, commit } = await gitFixture();
    await commit({
      ...ONE_FINDING,
      ...listOf([FINDING_LINE]),
      ...src({
        [LEGACY.movedFrom]: COMPONENT(path.basename(LEGACY.moved, UI_EXT)),
      }),
    });
    await git(STEPS.tagBase);
    await fs.mkdir(path.join(root, inLayered(LEGACY.dir)));
    await git(STEPS.move(inLayered(LEGACY.movedFrom), inLayered(LEGACY.moved)));
    await git(STEPS.commit(COMMIT_MESSAGE));
    const { code, output } = await gatesCheck(root, AGAINST_BASE);
    assert.equal(code, 1);
    outputHas(output, inLayered(LEGACY.moved));
  });
});

describe("architecture-checks: A new test file under a legacy root", () => {
  it("THEN reports no line for the file", async () => {
    const { output } = await legacyResult();
    assert.ok(!output.includes(path.basename(LEGACY.freshTest)));
  });
});
