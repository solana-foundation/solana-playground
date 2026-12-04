import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  extractScenarios,
  extractTestTitles,
  gitEnv,
  parseExcluded,
  readScenarios,
  readTestTitles,
  run,
} from "./spec-coverage.mjs";

// A git hook (the opt-in pre-push runs this suite) exports GIT_DIR and friends, which would point the
// throwaway repositories below at the repository being pushed: "this operation must be run in a work tree"
for (const key of Object.keys(process.env)) {
  if (key.startsWith("GIT_")) delete process.env[key];
}

const SPEC = `## ADDED Requirements

### Requirement: A theme survives a reload

#### Scenario: A saved Dracula theme
- WHEN the page reloads

#### Scenario: Switching with the keyboard (manual)

## REMOVED Requirements

#### Scenario: Gone with the old picker
`;

const root = fs.mkdtemp(path.join(os.tmpdir(), "spec-coverage-"));
after(async () => fs.rm(await root, { recursive: true, force: true }));

const writeUnder = (dir) => async (rel, text) => {
  const full = path.join(dir, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, text);
};

describe("spec:coverage", () => {
  it("reads scenarios with their (manual) mark and skips REMOVED ones", () => {
    const got = extractScenarios(SPEC, "fixture-capability");
    assert.deepEqual(
      got.map((s) => [s.name, s.manual, s.line]),
      [
        ["A saved Dracula theme", false, 5],
        ["Switching with the keyboard", true, 8],
      ]
    );
  });

  it("counts it, describe, and test.describe titles, not their skip, fixme, or todo forms", () => {
    const src = `
      describe("fixture-capability: Kept", () => {});
      test.describe("fixture-capability: Grouped", () => {});
      it("fixture-capability: Flat", () => {});
      test.only("fixture-capability: Only", () => {});
      describe.skip("fixture-capability: Parked", () => {});
      it.todo("fixture-capability: Later");
      test.fixme("fixture-capability: Broken", () => {});
      test.describe.skip("fixture-capability: Off", () => {});
    `;
    assert.deepEqual(extractTestTitles(src).sort(), [
      "fixture-capability: Flat",
      "fixture-capability: Grouped",
      "fixture-capability: Kept",
      "fixture-capability: Only",
    ]);
  });

  it("reads titles from e2e, vitest files, node tests, and skill tests, and not from other modules", async () => {
    const dir = path.join(await root, "titles");
    const write = writeUnder(dir);
    const titled = (letter) =>
      `describe("fixture-capability: ${letter}", () => {});\n`;
    await write("client-v2/e2e/a.e2e.spec.ts", titled("a"));
    await write("client-v2/src/b.test.ts", titled("b"));
    await write(
      "client-v2/src/c.ts",
      `if (import.meta.vitest) { ${titled("c")} }`
    );
    await write("client-v2/src/d.ts", titled("d"));
    await write("client-v2/scripts/e.test.mjs", titled("e"));
    await write(".claude/skills/x/scripts/f.test.mjs", titled("f"));
    await write("client-v2/node_modules/g/g.test.mjs", titled("g"));
    assert.deepEqual(
      (await readTestTitles(path.join(dir, "client-v2"))).sort(),
      [
        "fixture-capability: a",
        "fixture-capability: b",
        "fixture-capability: e",
        "fixture-capability: f",
      ]
    );
  });

  it("walks specs/ and active changes once per scenario, skipping changes/archive", async () => {
    const dir = path.join(await root, "openspec");
    const write = writeUnder(dir);
    await write("specs/fixture-capability/spec.md", "#### Scenario: Live\n");
    await write(
      "changes/ui-migration/specs/fixture-capability/spec.md",
      "## MODIFIED Requirements\n#### Scenario: Live\n#### Scenario: Proposed\n"
    );
    await write(
      "changes/archive/2026-01-01-old/specs/fixture-capability/spec.md",
      "#### Scenario: Archived\n"
    );
    const got = await readScenarios(dir);
    assert.deepEqual(
      got.map((s) => [`${s.capability}: ${s.name}`, s.gated]).sort(),
      [
        ["fixture-capability: Live", true],
        ["fixture-capability: Proposed", false],
      ]
    );
    assert.equal(
      got.find((s) => s.name === "Live").file,
      "specs/fixture-capability/spec.md"
    );
  });

  it("parses exclude lines without comments, blanks, or trailing spaces", () => {
    assert.deepEqual(parseExcluded("# c\n\nfixture-capability: A  \n"), [
      "fixture-capability: A",
    ]);
  });
});

const EXCLUDED = ".claude/skills/quality-spec-coverage/excluded.txt";
const GATED_SPEC =
  "#### Scenario: Open\n#### Scenario: Tested\n#### Scenario: By hand (manual)\n";
const MISSING = "Scenarios with no test";
const COVERED = "Lines in excluded.txt whose scenario now has a test";
const UNKNOWN = "Lines in excluded.txt that name no scenario";
const DUPLICATE = "Lines in excluded.txt that appear more than once";
const REPORTED = "Scenarios only an active change adds";
const ADDED = "Lines in excluded.txt that base's list lacks";

/** Writes `fixture-capability` with the given exclude lines and test titles, both scenario names */
const layout = async (
  dir,
  { spec = GATED_SPEC, excluded = [], titles = [], proposed = false }
) => {
  const write = writeUnder(dir);
  await write("openspec/specs/fixture-capability/spec.md", spec);
  if (proposed) {
    await write(
      "openspec/changes/fixture-change/specs/fixture-capability/spec.md",
      "#### Scenario: Proposed\n"
    );
  }
  await write(
    "client-v2/scripts/fixture.test.mjs",
    titles.map((t) => `it("fixture-capability: ${t}", () => {});\n`).join("")
  );
  await write(
    EXCLUDED,
    excluded.map((k) => `fixture-capability: ${k}\n`).join("")
  );
};

const runIn = async (name, options, args = []) => {
  const dir = path.join(await root, name);
  await layout(dir, options);
  return run(dir, args);
};

/** The keys under the report heading that starts with `heading` */
const group = (output, heading) => {
  const lines = output.split("\n");
  const at = lines.findIndex((l) => l.startsWith(heading));
  if (at === -1) return [];
  return lines
    .slice(at + 1, lines.indexOf("", at))
    .map((l) => l.trim().replace(/\s+\(.*\)$/, ""));
};

describe("scenario-tests: An uncovered scenario not on the exclude list", () => {
  describe("WHEN a scenario of `openspec/specs/` has no test, no `(manual)` mark, and no line in the exclude list", () => {
    let result;
    before(async () => {
      result = await runIn("uncovered", { titles: ["Tested"] });
    });
    it("THEN exits with an error, naming the scenario", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(group(result.output, MISSING), [
        "fixture-capability: Open",
      ]);
    });
  });
});

describe("scenario-tests: A listed scenario that now has a test", () => {
  describe("WHEN a scenario on the exclude list is up to standard", () => {
    let result;
    before(async () => {
      result = await runIn("listed-tested", {
        excluded: ["Open", "Tested"],
        titles: ["Tested"],
      });
    });
    it("THEN exits with an error, naming the line to remove", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(group(result.output, COVERED), [
        "fixture-capability: Tested",
      ]);
    });
  });
});

describe("scenario-tests: A listed name that is no scenario", () => {
  describe("WHEN the exclude list names a scenario that `openspec/specs/` does not hold", () => {
    let result;
    before(async () => {
      result = await runIn("listed-gone", {
        excluded: ["Open", "Gone"],
        titles: ["Tested"],
      });
    });
    it("THEN exits with an error, naming the line to remove", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(group(result.output, UNKNOWN), [
        "fixture-capability: Gone",
      ]);
    });
  });
});

describe("scenario-tests: A listed manual scenario", () => {
  describe("WHEN the exclude list names a scenario whose heading ends with `(manual)`", () => {
    let result;
    before(async () => {
      result = await runIn("listed-manual", {
        excluded: ["Open", "By hand"],
        titles: ["Tested"],
      });
    });
    it("THEN exits with an error, naming the line to remove", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(group(result.output, UNKNOWN), [
        "fixture-capability: By hand",
      ]);
    });
  });
});

describe("scenario-tests: A duplicate line", () => {
  describe("WHEN the exclude list holds one line twice", () => {
    let result;
    before(async () => {
      result = await runIn("duplicate", {
        excluded: ["Open", "Open"],
        titles: ["Tested"],
      });
    });
    it("THEN exits with an error, naming the line", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(group(result.output, DUPLICATE), [
        "fixture-capability: Open",
      ]);
    });
  });
});

describe("scenario-tests: A proposal adds a scenario", () => {
  describe("WHEN an active change's delta adds a scenario and no test cites it", () => {
    let result;
    before(async () => {
      result = await runIn("proposed", {
        excluded: ["Open"],
        titles: ["Tested"],
        proposed: true,
      });
    });
    it("THEN reports the scenario as uncovered and exits without an error", () => {
      assert.equal(result.code, 0);
      assert.deepEqual(group(result.output, REPORTED), [
        "fixture-capability: Proposed",
      ]);
    });
  });
});

describe("scenario-tests: A proposal adds a scenario, with the strict flag", () => {
  describe("WHEN `yarn spec:coverage --strict` runs and an active change's delta adds a scenario no test cites", () => {
    let result;
    before(async () => {
      result = await runIn(
        "proposed-strict",
        { titles: ["Open", "Tested"], proposed: true },
        ["--strict"]
      );
    });
    it("THEN exits with an error, naming the scenario", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(group(result.output, REPORTED), [
        "fixture-capability: Proposed",
      ]);
    });
  });
});

describe("scenario-tests: A listed scenario with the strict flag", () => {
  describe("WHEN `yarn spec:coverage --strict` runs and a scenario on the exclude list has no test", () => {
    let result;
    before(async () => {
      result = await runIn(
        "listed-strict",
        { excluded: ["Open"], titles: ["Tested"] },
        ["--strict"]
      );
    });
    it("THEN exits with an error, naming the scenario", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(group(result.output, MISSING), [
        "fixture-capability: Open",
      ]);
    });
  });
});

/** A git repository whose commit tagged `base` holds `baseLayout` (none: an empty commit) */
const gitRepo = async (name, baseLayout) => {
  const dir = path.join(await root, name);
  await fs.mkdir(dir, { recursive: true });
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
      { cwd: dir, env: gitEnv() }
    );
  await git("init", "--quiet");
  if (baseLayout) await layout(dir, baseLayout);
  await git("add", ".");
  await git("commit", "--quiet", "--allow-empty", "-m", "base");
  await git("tag", "base");
  return dir;
};

describe("scenario-tests: A line added to the list", () => {
  describe("GIVEN a base branch whose exclude list lacks a line", () => {
    let dir;
    before(async () => {
      dir = await gitRepo("added", { titles: ["Tested"] });
    });
    describe("WHEN `yarn spec:coverage --base <ref>` runs over an exclude list that holds the line", () => {
      let result;
      before(async () => {
        await layout(dir, { excluded: ["Open"], titles: ["Tested"] });
        result = await run(dir, ["--base", "base"]);
      });
      it("THEN exits with an error, naming the line", () => {
        assert.equal(result.code, 1);
        assert.deepEqual(group(result.output, ADDED), [
          "fixture-capability: Open",
        ]);
      });
    });
  });
});

describe("scenario-tests: A line added for a scenario manual on the base branch", () => {
  describe("GIVEN a base branch whose exclude list lacks a line and whose `openspec/specs/` marks the line's scenario `(manual)`", () => {
    let dir;
    before(async () => {
      dir = await gitRepo("added-manual", {
        spec: "#### Scenario: Open (manual)\n#### Scenario: Tested\n",
        titles: ["Tested"],
      });
    });
    describe("WHEN `yarn spec:coverage --base <ref>` runs over an exclude list that holds the line", () => {
      let result;
      before(async () => {
        await layout(dir, { excluded: ["Open"], titles: ["Tested"] });
        result = await run(dir, ["--base", "base"]);
      });
      it("THEN passes the comparison", () => {
        assert.equal(result.code, 0);
        assert.deepEqual(group(result.output, ADDED), []);
      });
    });
  });
});

describe("scenario-tests: A line removed from the list", () => {
  describe("GIVEN a base branch whose exclude list holds a line", () => {
    let dir;
    before(async () => {
      dir = await gitRepo("removed", {
        excluded: ["Open"],
        titles: ["Tested"],
      });
    });
    describe("WHEN `yarn spec:coverage --base <ref>` runs over an exclude list without the line", () => {
      let result;
      before(async () => {
        await layout(dir, { titles: ["Open", "Tested"] });
        result = await run(dir, ["--base", "base"]);
      });
      it("THEN passes the comparison", () => {
        assert.equal(result.code, 0);
      });
    });
  });
});

describe("scenario-tests: A base branch without the list", () => {
  describe("WHEN `yarn spec:coverage --base <ref>` runs and the base branch has no exclude list", () => {
    let result;
    before(async () => {
      const dir = await gitRepo("no-base-list");
      await layout(dir, { excluded: ["Open"], titles: ["Tested"] });
      result = await run(dir, ["--base", "base"]);
    });
    it("THEN skips the comparison", () => {
      assert.equal(result.code, 0);
    });
  });
});

describe("scenario-tests: A run without a base branch", () => {
  describe("WHEN `yarn spec:coverage` runs without `--base`", () => {
    let result;
    before(async () => {
      const dir = await gitRepo("no-base", { titles: ["Tested"] });
      await layout(dir, { excluded: ["Open"], titles: ["Tested"] });
      result = await run(dir, []);
    });
    it("THEN compares no exclude lists", () => {
      assert.equal(result.code, 0);
    });
  });
});

describe("spec:coverage --base", () => {
  it("fails the run on a ref git cannot read", async () => {
    const dir = await gitRepo("bad-ref", { titles: ["Tested"] });
    await assert.rejects(run(dir, ["--base", "no-such-ref"]));
  });
});

describe("spec:coverage under a git hook", () => {
  // A hook exports GIT_DIR, which outranks a child's working directory: a test's
  // `git init`/`commit`/`tag` in its temporary folder then wrote to the pushing
  // repository (core.bare=true, commits by "t", a `base` tag). The hook's
  // repository here is a throwaway one, so a regression damages nothing.
  it("leaves the repository of GIT_DIR untouched", async () => {
    const outer = path.join(await root, "hook-outer");
    await fs.mkdir(outer, { recursive: true });
    const outerGit = async (...args) =>
      (
        await promisify(execFile)("git", ["-C", outer, ...args], {
          env: gitEnv(),
        })
      ).stdout.trim();
    await outerGit("init", "--quiet");
    await outerGit(
      "-c",
      "user.name=o",
      "-c",
      "user.email=o@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "outer"
    );
    const state = async () => ({
      head: await outerGit("rev-parse", "HEAD"),
      count: await outerGit("rev-list", "--count", "--all"),
      tags: await outerGit("tag", "--list"),
      bare: await outerGit("config", "--get", "core.bare"),
      index: await outerGit("ls-files", "--stage"),
    });
    const before = await state();

    // Mutates process.env across awaits: safe because node:test runs this file's tests serially
    const hook = {
      GIT_DIR: path.join(outer, ".git"),
      GIT_WORK_TREE: outer,
      GIT_INDEX_FILE: path.join(outer, ".git", "index"),
    };
    const saved = Object.fromEntries(
      Object.keys(hook).map((name) => [name, process.env[name]])
    );
    Object.assign(process.env, hook);
    let result;
    try {
      const dir = await gitRepo("hooked", { titles: ["Tested"] });
      await layout(dir, { excluded: ["Open"], titles: ["Tested"] });
      result = await run(dir, ["--base", "base"]);
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }

    assert.equal(result.code, 1);
    assert.deepEqual(group(result.output, ADDED), ["fixture-capability: Open"]);
    assert.deepEqual(await state(), before);
  });

  it("strips every variable git lists as pinning a repository", async () => {
    const { stdout } = await promisify(execFile)(
      "git",
      ["rev-parse", "--local-env-vars"],
      { env: gitEnv() }
    );
    const names = stdout.split("\n").filter(Boolean);
    assert.ok(names.includes("GIT_DIR"));
    const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
    for (const name of names) process.env[name] = "set-by-a-hook";
    try {
      const left = Object.keys(gitEnv()).filter((n) => names.includes(n));
      assert.deepEqual(left, []);
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});
