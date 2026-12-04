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
import { REPORT, runWith } from "./gates-check.mjs";

const CONFIG = fixtureConfig({ limits: { coupling: 4 } });
const { layout } = CONFIG;
const LIST_PATH = layout.excludeList;
const COUPLING_LIMIT = CONFIG.limits.coupling;

const CHECK = "import-graph";
const CHECK_MODULE = fileURLToPath(
  new URL("../checks/import-graph.mjs", import.meta.url)
);
const REAL_ROOT = await rootAbove(path.dirname(CHECK_MODULE));
const REAL_CONFIG = await readConfig(REAL_ROOT);
const ENCODING = "utf8";
// The fixture analyses with the client's own layer model
const LAYERS_TEXT = await fs.readFile(
  path.join(REAL_ROOT, REAL_CONFIG.layout.importGraph.layers),
  ENCODING
);
const LAYERED = path.posix.join(
  path.posix.dirname(layout.importGraph.layers),
  JSON.parse(LAYERS_TEXT).root
);
// The modules the check imports, which its CLI needs beside it
const IMPORTED_MODULES = [
  "../../quality-shared/scripts/config.mjs",
  "../../quality-shared/scripts/git.mjs",
  "../../quality-shared/scripts/typescript.mjs",
  "../../quality-shared/scripts/walk.mjs",
  "../../quality-shared/scripts/line-list.mjs",
  "./exclude-list.mjs",
].map((rel) => fileURLToPath(new URL(rel, import.meta.url)));
const TSCONFIG = "tsconfig.json";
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
    [layout.importGraph.layers]: LAYERS_TEXT,
  });
  await linkClientModules(root, layout.client);
  return root;
};

const inLayered = (rel) => path.posix.join(LAYERED, rel);

const src = (files) =>
  Object.fromEntries(
    Object.entries(files).map(([rel, text]) => [inLayered(rel), text])
  );

const others = Array.from({ length: COUPLING_LIMIT + 1 }, (_, i) => `e${i}`);
const importsOf = (names) =>
  names.map((n) => `import "@/entities/${n}";\n`).join("");
const finding = (kind, subject) => `${kind}: ${subject}`;
// The key of a slice `count` imports over the limit
const overBy = (count, slice) =>
  finding(KINDS.coupling, `${slice}, ${count} over the limit`);
const overByOne = (slice) => overBy(1, slice);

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

// One analysis of every slice above, which the scenarios of single findings read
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

it("places slices under a layered root nested below the client", async () => {
  const NESTED = "web";
  const nestedRoot = path.posix.join(NESTED, JSON.parse(LAYERS_TEXT).root);
  const root = await fixtureRoot();
  await writeAll(root, {
    [layout.importGraph.layers]: JSON.stringify(
      Object.assign(JSON.parse(LAYERS_TEXT), { root: nestedRoot })
    ),
    ...Object.fromEntries(
      Object.entries(splitSlice(SLICE.split)).map(([rel, text]) => [
        path.posix.join(layout.client, nestedRoot, rel),
        text,
      ])
    ),
  });
  const nested = fixtureConfig({
    layout: {
      importGraph: { roots: [NESTED], layers: layout.importGraph.layers },
    },
    limits: CONFIG.limits,
  });
  const keys = (await analyse(root, nested)).findings.map((f) => f.key);
  assert.deepEqual(keys, [finding(KINDS.cohesion, SLICE.split)]);
});

it("fails naming tsconfig.json when the client has none", async () => {
  const root = await fixtureRoot();
  await fs.rm(path.join(root, layout.client, TSCONFIG));
  await writeAll(root, src(LONE_FILES));
  await assert.rejects(analyse(root, CONFIG), new RegExp(TSCONFIG));
});

const has = (line) => assert.ok(findings.includes(line), line);
const lacks = (prefix) =>
  assert.deepEqual(
    findings.filter((f) => f.startsWith(prefix)),
    []
  );
// A prefix that ends in `#` covers every export of a slice
const exportOf = (slice, name = "") => `${slice}#${name}`;
const EXPORT = {
  lone: "lone",
  used: "used",
  unused: "unused",
  inSource: "inSource",
};

describe("architecture-checks: A slice whose files import each other", () => {
  describe("GIVEN a slice whose `ui/` file imports its `model/` file", () => {
    describe("WHEN `yarn gates:check` runs", () => {
      it("THEN reports no `cohesion` line for the slice", () =>
        lacks(finding(KINDS.cohesion, SLICE.joined)));
    });
  });
});

describe("architecture-checks: Two groups joined only through the entry", () => {
  describe("GIVEN a slice whose `index.ts` re-exports two files that never import each other", () => {
    describe("WHEN `yarn gates:check` runs", () => {
      it("THEN reports `cohesion: <layer>/<slice>`", () =>
        has(finding(KINDS.cohesion, SLICE.split)));
    });
  });
});

describe("architecture-checks: A slice at the limit", () => {
  describe("WHEN a slice imports exactly as many other slices as the limit", () => {
    it("THEN reports no `coupling` line for the slice", () =>
      lacks(finding(KINDS.coupling, SLICE.atLimit)));
  });
});

describe("architecture-checks: A slice over the limit", () => {
  describe("WHEN a slice imports one slice more than the limit", () => {
    it("THEN reports `coupling: <layer>/<slice>, 1 over the limit`", () =>
      has(overByOne(SLICE.overLimit)));
  });
});

describe("architecture-checks: An export only a test imports", () => {
  describe("GIVEN a slice's `index.ts` that re-exports `used` and `unused` with `export *`", () => {
    describe("AND a production file outside the slice that imports `used` through the `@/` alias", () => {
      describe("AND a test file outside the slice that imports `unused`", () => {
        describe("WHEN `yarn gates:check` runs", () => {
          it("THEN reports `unused-export: <layer>/<slice>#unused` and no line for `used`", () => {
            has(
              finding(KINDS.unusedExport, exportOf(SLICE.gamma, EXPORT.unused))
            );
            lacks(
              finding(KINDS.unusedExport, exportOf(SLICE.gamma, EXPORT.used))
            );
          });
        });
      });
    });
  });
});

describe("architecture-checks: An entry imported as a namespace", () => {
  describe("WHEN a production file outside the slice imports the slice's `index.ts` with `import * as`", () => {
    it("THEN reports no `unused-export` line for the slice", () =>
      lacks(finding(KINDS.unusedExport, exportOf(SLICE.whole))));
  });
});

describe("architecture-checks: An export only an in-source test block imports", () => {
  describe("GIVEN a slice's `index.ts` that exports `inSource`", () => {
    describe("WHEN a production file outside the slice imports the entry only inside its `if (import.meta.vitest)` block", () => {
      it("THEN reports `unused-export: <layer>/<slice>#inSource`", () =>
        has(
          finding(KINDS.unusedExport, exportOf(SLICE.delta, EXPORT.inSource))
        ));
    });
  });
});

describe("architecture-checks: An export the else branch of an in-source test block imports", () => {
  describe("GIVEN a slice's `index.ts` that exports `inElse`", () => {
    describe("WHEN a production file outside the slice imports the entry only in the `else` branch of its `if (import.meta.vitest)` block", () => {
      it("THEN reports no `unused-export` line for the slice", () =>
        lacks(finding(KINDS.unusedExport, exportOf(SLICE.epsilon))));
    });
  });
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

// The gates-engine delta removes the requirements of the eight exclude-list scenarios; archiving it deletes their tests, keeping the coupling place and the sorted write as plain tests
describe("architecture-checks: A finding the list names", () => {
  describe("WHEN every finding has its line in the list", () => {
    const result = actedBy(() => listRun([FINDING_LINE]));

    it("THEN exits 0", () => {
      assert.equal(result().code, 0, result().output);
    });
  });
});

describe("architecture-checks: A finding the list lacks", () => {
  describe("WHEN a finding has no line in the list", () => {
    const result = actedBy(() => listRun([]));

    it("THEN exits with an error naming the finding", () => {
      assert.equal(result().code, 1);
      assert.ok(
        result()
          .output.split("\n")
          .some((l) => l.startsWith(reported(FINDING)))
      );
    });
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

  describe("WHEN the code has a cohesion, a coupling, and an unused-export finding that the list lacks", () => {
    const lines = actedBy(async () => {
      const root = await fixtureRoot();
      await writeAll(root, { ...ONE_FINDING, ...src(OVER_LIMIT_FILES) });
      return (await gatesCheck(root, [])).output.split("\n");
    });

    it("THEN prints each finding under a heading that names its fix", () => {
      const assertFix = (found, gate) => {
        const at = lines().findIndex((l) =>
          l.startsWith(reported(found) + " ")
        );
        assert.notEqual(at, -1, found);
        const top = lines()
          .slice(0, at)
          .findLastIndex((l) => /^\S/.test(l));
        assert.ok(lines()[top].startsWith(gate + " "), lines()[top]);
        assert.ok(
          lines().slice(top, at).includes(fixLine(gate)),
          lines()
            .slice(top, at + 1)
            .join("\n")
        );
      };
      assertFix(FINDING, GATE.cohesion);
      assertFix(OVER_LIMIT, GATE.coupling);
      assert.ok(lines().includes(reported(OVER_LIMIT_LINE)));
      assertFix(LONE_EXPORT, GATE.exports);
    });
  });
});

describe("architecture-checks: A stale line", () => {
  describe("WHEN a line names a finding the code no longer has", () => {
    const result = actedBy(() => listRun([FINDING_LINE, GONE.cohesion]));

    it("THEN exits with an error naming the line", () => {
      assert.equal(result().code, 1);
      outputHas(result().output, GONE.cohesion);
    });
  });
});

describe("architecture-checks: A duplicate line", () => {
  describe("WHEN a line appears twice in the list", () => {
    const result = actedBy(() => listRun([FINDING_LINE, FINDING_LINE]));

    it("THEN exits with an error naming the line", () => {
      assert.equal(result().code, 1);
      outputHas(result().output, FINDING_LINE);
    });
  });
});

describe("architecture-checks: Rewriting the list", () => {
  describe("WHEN `yarn arch:check --update-excluded` runs over code whose findings the analysis yields out of order", () => {
    const outcome = actedBy(async () => {
      const root = await fixtureRoot();
      // The analysis yields entities/lone's unused export before features/split's cohesion, so an unsorted write fails
      await writeAll(root, {
        ...ONE_FINDING,
        ...src(LONE_FILES),
        ...listOf([GONE.coupling]),
      });
      const { code } = await gatesCheck(root, UPDATE);
      return {
        code,
        list: await fs.readFile(path.join(root, LIST_PATH), ENCODING),
      };
    });

    it("THEN writes every finding to the list, sorted, under a header comment", () => {
      assert.equal(outcome().code, 0);
      const [first, ...rest] = outcome().list.trimEnd().split("\n");
      assert.match(first, /^# /);
      assert.deepEqual(
        rest.filter((l) => !l.startsWith("#")),
        [FINDING_LINE, line(GATE.exports, LONE_EXPORT)]
      );
    });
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

// execFile rejects on a non-zero exit
const reportOf = async (files) => {
  const cli = await cliIn(await fixtureRoot(), src(files));
  return (await promisify(execFile)(process.execPath, [cli, REPORT_FLAG]))
    .stdout;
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

  describe("WHEN the import-graph check runs with `--report` over a slice that imports two other slices and that one other module imports", () => {
    const stdout = actedBy(() => reportOf(REPORT_FILES));

    it("THEN prints the slice's row with Ca 1 and Ce 2, and exits 0", () => {
      const rows = stdout()
        .split("\n")
        .map((l) => HUB_ROW.exec(l)?.slice(1));
      assert.deepEqual(
        rows.find((r) => r?.[0] === SLICE.hub),
        HUB_ROW_VALUES
      );
    });
  });
});

describe("the import-graph CLI", () => {
  it("exits 2 without --report", async () => {
    const cli = await cliIn(await fixtureRoot(), {});
    await assert.rejects(promisify(execFile)(process.execPath, [cli]), {
      code: 2,
    });
  });

  it("names in --report the slices a namespace import exempts from unused-export", async () => {
    const stdout = await reportOf({
      "entities/whole/index.ts": `export const one = 1;\n`,
      "utils/all.ts": `import * as whole from "@/entities/whole";\nexport const all = whole;\n`,
    });
    assert.ok(
      stdout
        .split("\n")
        .some((l) => /unused-export/.test(l) && l.includes(SLICE.whole)),
      stdout
    );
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
  describe("GIVEN a base branch whose list lacks a line the head's list has", () => {
    describe("WHEN `yarn arch:check --base <base>` runs", () => {
      const result = actedBy(async () => {
        const root = await againstBase(
          { ...ONE_FINDING, ...listOf([FINDING_LINE]) },
          { ...src(splitSlice(SLICE.twin)), ...listOf([FINDING_LINE, TWIN]) }
        );
        return gatesCheck(root, AGAINST_BASE);
      });

      it("THEN exits with an error naming the line", () => {
        assert.equal(result().code, 1);
        outputHas(result().output, TWIN);
      });
    });
  });
});

describe("architecture-checks: A base without the list", () => {
  describe("GIVEN a base branch that has no exclude list", () => {
    describe("WHEN `yarn arch:check --base <base>` runs over listed findings", () => {
      const result = actedBy(async () => {
        const root = await againstBase(src(splitSlice(SLICE.split)), {
          ...SETUP,
          ...listOf([FINDING_LINE]),
        });
        return gatesCheck(root, AGAINST_BASE);
      });

      it("THEN exits 0", () => {
        assert.equal(result().code, 0, result().output);
      });
    });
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
// A component under a layer and a non-UI file under a legacy root, both of which the legacy check lets in
const ALLOWED = {
  layered: "features/fresh/ui/New.tsx",
  helper: "utils/helper.ts",
};
const COMPONENT = (name) => `export const ${name} = () => null;\n`;
const EMPTY_MODULE = "export {};\n";
const UI_EXT = ".tsx";

const LISTED = { ...ONE_FINDING, ...listOf([FINDING_LINE]) };

let legacyRun;
// Both legacy scenarios read one run, started by whichever hook asks first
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
  describe("WHEN a commit since the base adds `client-v2/src/components/<name>.tsx`", () => {
    const result = actedBy(legacyResult);

    it("THEN exits with an error naming the file", () => {
      assert.equal(result().code, 1);
      outputHas(result().output, inLayered(LEGACY.fresh));
    });
  });
});

describe("architecture-checks: An uncommitted component under a legacy root", () => {
  describe("WHEN the working tree adds `client-v2/src/components/<name>.tsx` that no commit holds", () => {
    const result = actedBy(async () => {
      const root = await againstBase(LISTED);
      await writeAll(
        root,
        src({ [LEGACY.draft]: COMPONENT(path.basename(LEGACY.draft, UI_EXT)) })
      );
      return gatesCheck(root, AGAINST_BASE);
    });

    it("THEN exits with an error naming the file", () => {
      assert.equal(result().code, 1);
      outputHas(result().output, inLayered(LEGACY.draft));
    });
  });
});

describe("architecture-checks: A component moved under a legacy root", () => {
  describe("WHEN a commit since the base moves a slice's `.tsx` file to `client-v2/src/components/<name>.tsx` with `git mv`", () => {
    const result = actedBy(async () => {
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
      return gatesCheck(root, AGAINST_BASE);
    });

    it("THEN exits with an error naming the file", () => {
      assert.equal(result().code, 1);
      outputHas(result().output, inLayered(LEGACY.moved));
    });
  });
});

describe("architecture-checks: A new test file under a legacy root", () => {
  describe("WHEN a commit since the base adds `client-v2/src/components/<name>.test.tsx`", () => {
    const result = actedBy(legacyResult);

    it("THEN reports no line for the file", () => {
      assert.ok(!result().output.includes(path.basename(LEGACY.freshTest)));
    });
  });
});

describe("the legacy-UI check", () => {
  it("names neither a component under a layer nor a non-UI file under a legacy root", async () => {
    const root = await againstBase(
      LISTED,
      src({
        [ALLOWED.layered]: COMPONENT(path.basename(ALLOWED.layered, UI_EXT)),
        [ALLOWED.helper]: EMPTY_MODULE,
      })
    );
    const { output } = await gatesCheck(root, AGAINST_BASE);
    for (const file of Object.values(ALLOWED)) {
      assert.ok(!output.includes(inLayered(file)), output);
    }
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
  // The head's slice is two over the limit, the base's line one over
  const COUPLING_LINE = reported(
    line(GATE.coupling, overBy(2, SLICE.overLimit))
  );

  describe("GIVEN a base branch whose exclude list holds the coupling line of a slice over the limit", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over the slice importing one slice more, its line rewritten", () => {
      const result = actedBy(() => couplingAgainstBase(1, 2));

      it("THEN exits with an error, naming the slice's new line", () => {
        const { code, output } = result();
        assert.equal(code, 1, output);
        const lines = output.split("\n");
        const at = lines.indexOf(ADDED);
        assert.notEqual(at, -1, output);
        assert.equal(lines[at + 1], COUPLING_LINE, output);
      });
    });
  });
});

describe("architecture-checks: A listed slice that drops an import", () => {
  describe("GIVEN a base branch whose exclude list holds the coupling line of a slice over the limit", () => {
    describe("WHEN `yarn gates:check --base <ref>` runs over the slice importing one slice fewer, still over the limit, its line rewritten", () => {
      const result = actedBy(() => couplingAgainstBase(2, 1));

      it("THEN passes the comparison", () => {
        assert.equal(result().code, 0, result().output);
      });
    });
  });
});
