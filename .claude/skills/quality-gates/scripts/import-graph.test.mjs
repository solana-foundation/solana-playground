import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { analyse, KINDS } from "../checks/import-graph.mjs";
import {
  CONFIG_FILE,
  readConfig,
  rootAbove,
} from "../../quality-shared/scripts/config.mjs";
import {
  BASE,
  commit,
  commitBase,
  fixtureConfig,
  gitIn,
  tempRoots,
  writeAll,
} from "../../quality-shared/scripts/fixture.mjs";
import { engineFiles } from "./fixture.mjs";
import { REPORT, runWith } from "./gates-check.mjs";

const CONFIG = fixtureConfig({
  layout: { importGraph: { roots: ["src"], layered: "src" } },
  limits: { coupling: 4 },
});
const { layout } = CONFIG;
const LIST_PATH = layout.excludeList;
const COUPLING_LIMIT = CONFIG.limits.coupling;
const LAYERED = path.posix.join(layout.client, layout.importGraph.layered);

const CHECK = "import-graph";
const CHECK_MODULE = fileURLToPath(
  new URL("../checks/import-graph.mjs", import.meta.url)
);
// The modules the check imports, which its CLI needs beside it
const IMPORTED_MODULES = [
  "../../quality-shared/scripts/config.mjs",
  "../../quality-shared/scripts/git.mjs",
  "../../quality-shared/scripts/walk.mjs",
  "../../quality-shared/scripts/line-list.mjs",
  "./exclude-list.mjs",
].map((rel) => fileURLToPath(new URL(rel, import.meta.url)));
const REAL_ROOT = await rootAbove(path.dirname(CHECK_MODULE));
const NODE_MODULES = "node_modules";
const TSCONFIG = "tsconfig.json";
// The fixture client links the real client's packages, so the check finds typescript
const CLIENT_NODE_MODULES = path.join(
  REAL_ROOT,
  (await readConfig(REAL_ROOT)).layout.client,
  NODE_MODULES
);
const ENCODING = "utf8";
const REPORT_FLAG = "--report";
const NO_MODULES = /client-v2\/node_modules.*yarn install/;

const nextRoot = tempRoots("import-graph-");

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
// The key of a slice one import over the limit
const overByOne = (slice) =>
  finding(KINDS.coupling, `${slice}, 1 over the limit`);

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
  findings = (await analyse(root, CONFIG)).findings.map((f) => f.key);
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
    lacks(finding(KINDS.cohesion, SLICE.joined)));
});

describe("architecture-checks: Two groups joined only through the entry", () => {
  it("THEN reports cohesion: <layer>/<slice>", () =>
    has(finding(KINDS.cohesion, SLICE.split)));
});

describe("architecture-checks: A slice at the limit", () => {
  it("THEN reports no coupling line for the slice", () =>
    lacks(finding(KINDS.coupling, SLICE.atLimit)));
});

describe("architecture-checks: A slice over the limit", () => {
  it("THEN reports coupling: <layer>/<slice>, 1 over the limit", () =>
    has(overByOne(SLICE.overLimit)));
});

describe("architecture-checks: An export only a test imports", () => {
  it("THEN reports unused-export: <layer>/<slice>#unused and no line for used", () => {
    has(finding(KINDS.unusedExport, exportOf(SLICE.gamma, EXPORT.unused)));
    lacks(finding(KINDS.unusedExport, exportOf(SLICE.gamma, EXPORT.used)));
  });
});

describe("architecture-checks: An entry imported as a namespace", () => {
  it("THEN reports no unused-export line for the slice", () =>
    lacks(finding(KINDS.unusedExport, exportOf(SLICE.whole))));
});

describe("architecture-checks: An export only an in-source test block imports", () => {
  it("THEN reports unused-export: <layer>/<slice>#inSource", () =>
    has(finding(KINDS.unusedExport, exportOf(SLICE.delta, EXPORT.inSource))));
});

describe("architecture-checks: An export the else branch of an in-source test block imports", () => {
  it("THEN reports no unused-export line for the slice", () =>
    lacks(finding(KINDS.unusedExport, exportOf(SLICE.epsilon))));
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
const BINDINGS = [
  [GATE.cohesion, KINDS.cohesion],
  [GATE.coupling, KINDS.coupling],
  [GATE.exports, KINDS.unusedExport],
  [GATE.legacy, KINDS.legacyUi],
].map(([gate, kind]) => ({ gate, check: CHECK, kinds: [kind] }));
const SETUP = engineFiles(
  { ...CONFIG, bindings: BINDINGS },
  Object.fromEntries(
    Object.values(GATE).map((id) => [
      `${id}.md`,
      `---\nweight: 0.6\ntest: a count\n---\n\nA rule.\n\nFix: ${fixOf(id)}\n`,
    ])
  ),
  { [CHECK]: CHECK_MODULE }
);

const FINDING = finding(KINDS.cohesion, SLICE.split);
const line = (gate, found) => `${gate}: ${found}`;
const FINDING_LINE = line(GATE.cohesion, FINDING);
const ONE_FINDING = { ...SETUP, ...src(splitSlice(SLICE.split)) };
const LONE_EXPORT = finding(
  KINDS.unusedExport,
  exportOf(SLICE.lone, EXPORT.lone)
);
const OVER_LIMIT = overByOne(SLICE.overLimit);
const GONE = {
  cohesion: line(GATE.cohesion, finding(KINDS.cohesion, SLICE.gone)),
  coupling: line(GATE.coupling, finding(KINDS.coupling, SLICE.gone)),
};
const TWIN = line(GATE.cohesion, finding(KINDS.cohesion, SLICE.twin));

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
const CLI_MODULES = [CHECK_MODULE, ...IMPORTED_MODULES];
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

const AGAINST_BASE = ["--base", BASE];
const HEAD = "head";

/** A fixture whose commit tagged `base` holds `baseFiles`, then `headFiles` committed when given */
const againstBase = async (baseFiles, headFiles) => {
  const root = await fixtureRoot();
  await writeAll(root, baseFiles);
  await commitBase(root);
  if (headFiles) {
    await writeAll(root, headFiles);
    await commit(root, HEAD);
  }
  return root;
};

describe("architecture-checks: A line the base list lacks", () => {
  it("THEN exits with an error naming the line", async () => {
    const root = await againstBase(
      { ...ONE_FINDING, ...listOf([FINDING_LINE]) },
      { ...src(splitSlice(SLICE.twin)), ...listOf([FINDING_LINE, TWIN]) }
    );
    const { code, output } = await gatesCheck(root, AGAINST_BASE);
    assert.equal(code, 1);
    outputHas(output, TWIN);
  });
});

describe("architecture-checks: A base without the list", () => {
  it("THEN exits 0", async () => {
    const root = await againstBase(src(splitSlice(SLICE.split)), {
      ...SETUP,
      ...listOf([FINDING_LINE]),
    });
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

const LISTED = { ...ONE_FINDING, ...listOf([FINDING_LINE]) };

let legacyRun;
// Both legacy scenarios read one run, started by whichever test asks first
const legacyResult = () =>
  (legacyRun ??= (async () => {
    const root = await againstBase(
      LISTED,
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
    const root = await againstBase(LISTED);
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
    const root = await againstBase({
      ...LISTED,
      ...src({
        [LEGACY.movedFrom]: COMPONENT(path.basename(LEGACY.moved, UI_EXT)),
      }),
    });
    await fs.mkdir(path.join(root, inLayered(LEGACY.dir)));
    await gitIn(root)(
      "mv",
      inLayered(LEGACY.movedFrom),
      inLayered(LEGACY.moved)
    );
    await commit(root, HEAD);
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

// A listed slice over the limit by `over`, its list written by the engine, committed as the base
const COUPLED = Array.from({ length: COUPLING_LIMIT + 2 }, (_, i) => `c${i}`);
const coupledFiles = (over) =>
  src({
    ...Object.fromEntries(
      COUPLED.map((n) => [`entities/${n}/index.ts`, EMPTY_MODULE])
    ),
    "features/over-limit/model/deps.ts": importsOf(
      COUPLED.slice(0, COUPLING_LIMIT + over)
    ),
  });

/** The result of `--base` over a head whose slice is over the limit by `headOver`, the base's by `baseOver` */
const couplingAgainstBase = async (baseOver, headOver) => {
  const root = await fixtureRoot();
  await writeAll(root, { ...SETUP, ...coupledFiles(baseOver) });
  await gatesCheck(root, UPDATE);
  await commitBase(root);
  await writeAll(root, coupledFiles(headOver));
  await gatesCheck(root, UPDATE);
  await commit(root, HEAD);
  return gatesCheck(root, AGAINST_BASE);
};

describe("architecture-checks: A listed slice that gains an import", () => {
  const ADDED = REPORT.sections.added(LIST_PATH, BASE);
  const COUPLING_LINE = reported(
    line(GATE.coupling, finding(KINDS.coupling, SLICE.overLimit))
  );

  describe("GIVEN a base branch whose exclude list holds the coupling line of a slice over the limit", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over the slice importing one slice more, its line rewritten", () => {
      it("THEN exits with an error, naming the slice's new line", async () => {
        const { code, output } = await couplingAgainstBase(1, 2);
        assert.equal(code, 1, output);
        const lines = output.split("\n");
        const at = lines.indexOf(ADDED);
        assert.notEqual(at, -1, output);
        assert.ok(lines[at + 1].startsWith(COUPLING_LINE), output);
      });
    });
  });
});

describe("architecture-checks: A listed slice that drops an import", () => {
  describe("GIVEN a base branch whose exclude list holds the coupling line of a slice over the limit", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over the slice importing one slice fewer, still over the limit, its line rewritten", () => {
      it("THEN passes the comparison", async () => {
        const { code, output } = await couplingAgainstBase(2, 1);
        assert.equal(code, 0, output);
      });
    });
  });
});
