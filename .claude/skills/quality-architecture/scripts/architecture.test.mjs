import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { promisify } from "node:util";

import {
  COUPLING_LIMIT,
  EXCLUDED_PATH,
  analyse,
  run,
} from "./architecture.mjs";

const CONCEPTS = {
  cluster: {
    owner: "client-v2/src/entities/cluster",
    literals: ["devnet"],
    patterns: ["api\\.(devnet|testnet|mainnet-beta)\\.solana\\.com"],
  },
};

const tmp = fs.mkdtemp(path.join(os.tmpdir(), "architecture-"));
after(async () => fs.rm(await tmp, { recursive: true, force: true }));

const writeAll = async (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, text);
  }
};

const src = (files) =>
  Object.fromEntries(
    Object.entries(files).map(([rel, text]) => [`client-v2/src/${rel}`, text])
  );

const others = Array.from({ length: COUPLING_LIMIT + 1 }, (_, i) => `e${i}`);
const importsOf = (names) =>
  names.map((n) => `import "@/entities/${n}";\n`).join("");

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
  "utils/net.ts": `export const isDev = (c: string) => c === "devnet";\n`,
  "entities/cluster/model/names.ts": `export const DEV = "devnet";\n`,
  "views/rpc.ts":
    "export const rpc = (p: string) => `https://api.devnet.solana.com/${p}`;\n",
  "entities/delta/index.ts": `export const inSource = 1;\n`,
  "utils/tested.ts": `export const t = 1;\nif (import.meta.vitest) {\n  const { it, expect } = import.meta.vitest;\n  it("x", async () => expect((await import("@/entities/delta")).inSource).not.toBe("devnet"));\n}\n`,
  "utils/branched.ts": `if (import.meta.vitest) {\n} else {\n  console.log("devnet");\n}\n`,
});

let findings;
before(async () => {
  const root = path.join(await tmp, "slices");
  await writeAll(root, SLICES);
  ({ findings } = await analyse(root, CONCEPTS));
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

describe("architecture-checks: A cluster name only in an in-source test block", () => {
  it("THEN reports no concept line for the file", () =>
    lacks("concept: cluster client-v2/src/utils/tested.ts"));
});

describe("architecture-checks: A cluster name in the else branch of an in-source test block", () => {
  it("THEN reports concept: cluster <path> for the file", () =>
    has("concept: cluster client-v2/src/utils/branched.ts"));
});

describe("architecture-checks: A cluster name outside its owner", () => {
  it("THEN reports concept: cluster <path> for the file", () =>
    has("concept: cluster client-v2/src/utils/net.ts"));
});

describe("architecture-checks: A cluster name inside its owner", () => {
  it("THEN reports no concept line for the file", () =>
    lacks("concept: cluster client-v2/src/entities/cluster/"));
});

describe("architecture-checks: A public RPC host in a template", () => {
  it("THEN reports concept: cluster <path> for the file", () =>
    has("concept: cluster client-v2/src/views/rpc.ts"));
});

const FINDING = "concept: cluster client-v2/src/utils/net.ts";
const ONE_FINDING = {
  ".claude/skills/quality-architecture/concepts.json": JSON.stringify(CONCEPTS),
  ...src({
    "utils/net.ts": `export const isDev = (c: string) => c === "devnet";\n`,
  }),
};

const listRun = async (name, lines, args = []) => {
  const root = path.join(await tmp, name);
  await writeAll(root, {
    ...ONE_FINDING,
    [EXCLUDED_PATH]: `# header\n${lines.map((l) => `${l}\n`).join("")}`,
  });
  return run(root, args);
};

describe("architecture-checks: A finding the list names", () => {
  it("THEN exits 0", async () => {
    assert.equal((await listRun("named", [FINDING])).failed, false);
  });
});

describe("architecture-checks: A finding the list lacks", () => {
  it("THEN exits with an error naming the finding", async () => {
    const { failed, lines } = await listRun("lacks", []);
    assert.equal(failed, true);
    assert.ok(lines.includes(`  ${FINDING}`));
  });
});

describe("architecture-checks: A stale line", () => {
  it("THEN exits with an error naming the line", async () => {
    const stale = "cohesion: features/gone";
    const { failed, lines } = await listRun("stale", [FINDING, stale]);
    assert.equal(failed, true);
    assert.ok(lines.includes(`  ${stale}`));
  });
});

describe("architecture-checks: A duplicate line", () => {
  it("THEN exits with an error naming the line", async () => {
    const { failed, lines } = await listRun("duplicate", [FINDING, FINDING]);
    assert.equal(failed, true);
    assert.ok(lines.includes(`  ${FINDING}`));
  });
});

describe("architecture-checks: Rewriting the list", () => {
  it("THEN writes every finding to the list, sorted, under a header comment", async () => {
    const root = path.join(await tmp, "rewrite");
    // The analysis yields concept lines before cohesion lines, so an unsorted write fails
    await writeAll(root, {
      ...ONE_FINDING,
      ...src({
        "features/split/model/a.ts": `export const a = 1;\n`,
        "features/split/ui/B.tsx": `export const B = () => null;\n`,
      }),
      ...listOf(["concept: cluster client-v2/src/utils/gone.ts"]),
    });
    assert.equal((await run(root, ["--update-excluded"])).failed, false);
    const [first, ...rest] = (
      await fs.readFile(path.join(root, EXCLUDED_PATH), "utf8")
    )
      .trimEnd()
      .split("\n");
    assert.match(first, /^# /);
    assert.deepEqual(
      rest.filter((l) => !l.startsWith("#")),
      ["cohesion: features/split", FINDING]
    );
  });
});

describe("architecture-checks: The coupling report", () => {
  it("THEN prints the slice's row with Ca 1 and Ce 2, and exits 0", async () => {
    const root = path.join(await tmp, "report");
    await writeAll(root, {
      ...ONE_FINDING,
      ...src({
        "entities/x/index.ts": `export const x = 1;\n`,
        "entities/y/index.ts": `export const y = 1;\n`,
        "features/hub/model/deps.ts": importsOf(["x", "y"]),
        "utils/use.ts": `import "@/features/hub/model/deps";\n`,
      }),
    });
    const { failed, lines } = await run(root, ["--report"]);
    assert.equal(failed, false);
    assert.ok(
      lines.some((l) => /^features\/hub\s+1\s+2$/.test(l)),
      lines.join("\n")
    );
  });
});

const gitFixture = async (name) => {
  const root = path.join(await tmp, name);
  await fs.mkdir(root, { recursive: true });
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

const listOf = (lines) => ({
  [EXCLUDED_PATH]: `# header\n${lines.map((l) => `${l}\n`).join("")}`,
});

describe("architecture-checks: A line the base list lacks", () => {
  it("THEN exits with an error naming the line", async () => {
    const { root, git, commit } = await gitFixture("base-lacks");
    await commit({ ...ONE_FINDING, ...listOf([FINDING]) });
    await git("tag", "base");
    const added = "concept: cluster client-v2/src/utils/net2.ts";
    await commit({
      ...src({ "utils/net2.ts": `export const d = "devnet";\n` }),
      ...listOf([FINDING, added]),
    });
    const { failed, lines } = await run(root, ["--base", "base"]);
    assert.equal(failed, true);
    assert.ok(lines.includes(`  ${added}`));
  });
});

describe("architecture-checks: A base without the list", () => {
  it("THEN exits 0", async () => {
    const { root, git, commit } = await gitFixture("base-without");
    await commit(ONE_FINDING);
    await git("tag", "base");
    await commit(listOf([FINDING]));
    assert.equal((await run(root, ["--base", "base"])).failed, false);
  });
});

let legacyRun;
// Both legacy scenarios read one run, started by whichever test asks first
const legacyResult = () =>
  (legacyRun ??= (async () => {
    const { root, git, commit } = await gitFixture("legacy");
    await commit({ ...ONE_FINDING, ...listOf([FINDING]) });
    await git("tag", "base");
    await commit(
      src({
        "components/Fresh.tsx": "export const Fresh = () => null;\n",
        "components/Fresh.test.tsx": "export {};\n",
      })
    );
    return run(root, ["--base", "base"]);
  })());

describe("architecture-checks: A new component under a legacy root", () => {
  it("THEN exits with an error naming the file", async () => {
    const { failed, lines } = await legacyResult();
    assert.equal(failed, true);
    assert.ok(lines.includes("  client-v2/src/components/Fresh.tsx"));
  });
});

describe("architecture-checks: A component moved under a legacy root", () => {
  it("THEN exits with an error naming the file", async () => {
    const { root, git, commit } = await gitFixture("legacy-moved");
    await commit({
      ...ONE_FINDING,
      ...listOf([FINDING]),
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
    const { failed, lines } = await run(root, ["--base", "base"]);
    assert.equal(failed, true);
    assert.ok(lines.includes("  client-v2/src/components/Card.tsx"));
  });
});

describe("architecture-checks: A new test file under a legacy root", () => {
  it("THEN reports no line for the file", async () => {
    const { lines } = await legacyResult();
    assert.ok(!lines.some((l) => l.includes("Fresh.test.tsx")));
  });
});
