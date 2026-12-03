import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { run as runCheck } from "../../quality-gates/checks/scenario-coverage.mjs";
import { gitEnv, run } from "./spec-coverage.mjs";

const root = fs.mkdtemp(path.join(os.tmpdir(), "spec-coverage-"));
after(async () => fs.rm(await root, { recursive: true, force: true }));

const writeUnder = (dir) => async (rel, text) => {
  const full = path.join(dir, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, text);
};

const EXCLUDED = ".claude/skills/quality-gates/excluded.txt";
const GATED_SPEC =
  "#### Scenario: Open\n#### Scenario: Tested\n#### Scenario: By hand (manual)\n";
const MISSING = "Scenarios with no test";
const COVERED = "Lines in excluded.txt whose scenario now has a test";
const UNKNOWN = "Lines in excluded.txt that name no scenario";
const DUPLICATE = "Lines in excluded.txt that appear more than once";
const REPORTED = "Scenarios only an active change adds";
const ADDED = "Lines in excluded.txt that base's list lacks";
const STALE_REASON = "Lines in manual.txt that name no (manual) scenario";
const UNLINKED = "Lines in manual.txt whose last field is no accepted URL";
const DUPLICATE_REASON = "Keys in manual.txt listed more than once";
const NEW_MANUAL = "Scenarios marked (manual) that base does not mark";
const LINEAR_URL = "https://linear.app/acme/issue/ABC-12";

const layout = async (
  dir,
  {
    spec = GATED_SPEC,
    excluded = [],
    titles = [],
    proposed = false,
    change,
    reasons,
  }
) => {
  const write = writeUnder(dir);
  await write("openspec/specs/fixture-capability/spec.md", spec);
  if (proposed || change !== undefined) {
    await write(
      "openspec/changes/fixture-change/specs/fixture-capability/spec.md",
      change ?? "#### Scenario: Proposed\n"
    );
  }
  if (reasons) {
    await write(
      ".claude/skills/quality-spec-coverage/manual.txt",
      reasons.map((r) => `${r}\n`).join("")
    );
  }
  await write(
    "client-v2/scripts/fixture.test.mjs",
    titles.map((t) => `it("fixture-capability: ${t}", () => {});\n`).join("")
  );
  await write(
    EXCLUDED,
    excluded
      .map((k) => `specs/scenario-has-test: fixture-capability: ${k}\n`)
      .join("")
  );
};

const runIn = async (name, options, args = []) => {
  const dir = path.join(await root, name);
  await layout(dir, options);
  return run(dir, args);
};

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

describe("scenario-tests: A reason for a scenario that is not manual", () => {
  describe("WHEN `yarn spec:coverage` runs over a line of `manual.txt` whose key is no `(manual)` scenario", () => {
    let result;
    before(async () => {
      result = await runIn("reason-stale", {
        excluded: ["Open"],
        titles: ["Tested"],
        reasons: [`fixture-capability: Tested ${LINEAR_URL}`],
      });
    });
    it("THEN exits with an error, naming the line to remove", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(group(result.output, STALE_REASON), [
        "fixture-capability: Tested",
      ]);
    });
  });
});

describe("scenario-tests: A reason without an accepted link", () => {
  describe("WHEN `yarn spec:coverage` runs over a line of `manual.txt` whose last field is no accepted URL", () => {
    let result;
    before(async () => {
      result = await runIn("reason-unlinked", {
        excluded: ["Open"],
        titles: ["Tested"],
        reasons: ["fixture-capability: By hand https://example.com/why"],
      });
    });
    it("THEN exits with an error, naming the line", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(group(result.output, UNLINKED), [
        "fixture-capability: By hand https://example.com/why",
      ]);
    });
  });
});

describe("scenario-tests: A duplicate reason", () => {
  describe("WHEN `yarn spec:coverage` runs over `manual.txt` holding two lines with one key", () => {
    let result;
    before(async () => {
      result = await runIn("reason-duplicate", {
        excluded: ["Open"],
        titles: ["Tested"],
        reasons: [
          `fixture-capability: By hand ${LINEAR_URL}`,
          "fixture-capability: By hand https://github.com/hoodieshq/solana-playground/pull/7",
        ],
      });
    });
    it("THEN exits with an error, naming the key", () => {
      assert.equal(result.code, 1);
      assert.deepEqual(group(result.output, DUPLICATE_REASON), [
        "fixture-capability: By hand",
      ]);
    });
  });
});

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
        spec: "#### Scenario: Open (manual)\n#### Scenario: Tested\n#### Scenario: By hand (manual)\n",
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
      await layout(dir, {
        spec: "#### Scenario: Open\n#### Scenario: Tested\n",
        excluded: ["Open"],
        titles: ["Tested"],
      });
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

describe("scenario-tests: Every pair", () => {
  describe("WHEN `yarn spec:coverage --pairs` runs without `--base`", () => {
    let result;
    before(async () => {
      result = await runIn(
        "pairs-all",
        {
          spec: "#### Scenario: Open\n#### Scenario: Tested\n#### Scenario: Third\n",
          titles: ["Third", "Tested"],
        },
        ["--pairs"]
      );
    });
    it("THEN prints a row for every scenario that has a test", () => {
      assert.equal(result.code, 0);
      assert.deepEqual(result.output.split("\n"), [
        "fixture-capability: Tested\topenspec/specs/fixture-capability/spec.md:2\tclient-v2/scripts/fixture.test.mjs:2",
        "fixture-capability: Third\topenspec/specs/fixture-capability/spec.md:3\tclient-v2/scripts/fixture.test.mjs:1",
      ]);
    });
  });
});

describe("scenario-tests: The pairs of a branch", () => {
  describe("WHEN `yarn spec:coverage --pairs --base <ref>` runs on a branch that changes one scenario's text and the test file of one other scenario", () => {
    let result;
    before(async () => {
      const dir = path.join(await root, "pairs-branch");
      const write = writeUnder(dir);
      const spec = (clause) =>
        `#### Scenario: Reworded\n- **WHEN** ${clause}\n#### Scenario: Retested\n#### Scenario: Unchanged\n`;
      const test = (name, body = "") =>
        write(
          `client-v2/scripts/${name.toLowerCase()}.test.mjs`,
          `it("fixture-capability: ${name}", () => {${body}});\n`
        );
      await write("openspec/specs/fixture-capability/spec.md", spec("before"));
      await test("Reworded");
      await test("Retested");
      await test("Unchanged");
      await gitRepo("pairs-branch");
      await write("openspec/specs/fixture-capability/spec.md", spec("after"));
      await test("Retested", " assert.ok(true); ");
      result = await run(dir, ["--pairs", "--base", "base"]);
    });
    it("THEN prints a row for each of the two scenarios and no other row", () => {
      assert.equal(result.code, 0);
      assert.deepEqual(
        result.output.split("\n").map((row) => row.split("\t")[0]),
        ["fixture-capability: Retested", "fixture-capability: Reworded"]
      );
    });
  });
});

const OPEN_MANUAL_SPEC =
  "#### Scenario: Open (manual)\n#### Scenario: Tested\n#### Scenario: By hand (manual)\n";

describe("scenario-tests: A new manual scenario without a reason", () => {
  describe("GIVEN a base branch on which a scenario is not `(manual)`", () => {
    let dir;
    before(async () => {
      dir = await gitRepo("new-manual", { titles: ["Tested"] });
    });
    describe("WHEN `yarn spec:coverage --base <ref>` runs over the scenario marked `(manual)` with no line in `manual.txt`", () => {
      let result;
      before(async () => {
        await layout(dir, { spec: OPEN_MANUAL_SPEC, titles: ["Tested"] });
        result = await run(dir, ["--base", "base"]);
      });
      it("THEN exits with an error, naming the scenario with its spec file and line", () => {
        assert.equal(result.code, 1);
        assert.deepEqual(group(result.output, NEW_MANUAL), [
          "fixture-capability: Open",
        ]);
        assert.match(
          result.output,
          /fixture-capability: Open +\(specs\/fixture-capability\/spec\.md:1\)/
        );
      });
    });
  });
});

describe("scenario-tests: A new manual scenario with a reason", () => {
  describe("GIVEN a base branch on which a scenario is not `(manual)`", () => {
    let dir;
    before(async () => {
      dir = await gitRepo("new-manual-reason", { titles: ["Tested"] });
    });
    describe("WHEN `yarn spec:coverage --base <ref>` runs over the scenario marked `(manual)` with a line in `manual.txt` holding an accepted URL", () => {
      let result;
      before(async () => {
        await layout(dir, {
          spec: OPEN_MANUAL_SPEC,
          titles: ["Tested"],
          reasons: [`fixture-capability: Open ${LINEAR_URL}`],
        });
        result = await run(dir, ["--base", "base"]);
      });
      it("THEN passes the comparison", () => {
        assert.equal(result.code, 0);
      });
    });
  });
});

describe("scenario-tests: A manual scenario of the base branch", () => {
  describe("GIVEN a base branch on which a scenario is `(manual)`", () => {
    let dir;
    before(async () => {
      dir = await gitRepo("base-manual", {
        spec: OPEN_MANUAL_SPEC,
        titles: ["Tested"],
      });
    });
    describe("WHEN `yarn spec:coverage --base <ref>` runs over the scenario marked `(manual)` with no line in `manual.txt`", () => {
      let result;
      before(async () => {
        await layout(dir, { spec: OPEN_MANUAL_SPEC, titles: ["Tested"] });
        result = await run(dir, ["--base", "base"]);
      });
      it("THEN passes the comparison", () => {
        assert.equal(result.code, 0);
      });
    });
  });
});

describe("scenario-tests: A new manual scenario in an active change", () => {
  describe("GIVEN a base branch on which a scenario is not `(manual)`", () => {
    let dir;
    before(async () => {
      dir = await gitRepo("change-manual", {
        excluded: ["Open"],
        titles: ["Tested"],
      });
    });
    describe("WHEN `yarn spec:coverage --base <ref>` runs over the scenario marked `(manual)` only in an active change's delta, with no line in `manual.txt`", () => {
      let result;
      before(async () => {
        await layout(dir, {
          excluded: ["Open"],
          titles: ["Tested"],
          change: "#### Scenario: Proposed (manual)\n",
        });
        result = await run(dir, ["--base", "base"]);
      });
      it("THEN exits with an error, naming the scenario", () => {
        assert.equal(result.code, 1);
        assert.deepEqual(group(result.output, NEW_MANUAL), [
          "fixture-capability: Proposed",
        ]);
      });
    });
  });
});

describe("scenario-tests: A delta marks a specified scenario manual", () => {
  describe("GIVEN a base branch on which a scenario of `openspec/specs/` is not `(manual)`", () => {
    let dir;
    before(async () => {
      dir = await gitRepo("delta-manual", {
        excluded: ["Open"],
        titles: ["Tested"],
      });
    });
    describe("WHEN `yarn spec:coverage --base <ref>` runs over an active change's delta that marks the scenario `(manual)`, with no line in `manual.txt`", () => {
      let result;
      before(async () => {
        await layout(dir, {
          excluded: ["Open"],
          titles: ["Tested"],
          change: "#### Scenario: Open (manual)\n",
        });
        result = await run(dir, ["--base", "base"]);
      });
      it("THEN exits with an error, naming the scenario with the delta's file and line", () => {
        assert.equal(result.code, 1);
        assert.deepEqual(group(result.output, NEW_MANUAL), [
          "fixture-capability: Open",
        ]);
        assert.match(
          result.output,
          /fixture-capability: Open +\(changes\/fixture-change\/specs\/fixture-capability\/spec\.md:1\)/
        );
      });
    });
  });
});

describe("scenario-tests: A manual scenario the archive moves", () => {
  describe("GIVEN a base branch on which an active change marks a scenario `(manual)`", () => {
    let dir;
    before(async () => {
      dir = await gitRepo("archive-manual", {
        excluded: ["Open"],
        titles: ["Tested"],
        change: "#### Scenario: Moved (manual)\n",
      });
    });
    describe("WHEN `yarn spec:coverage --base <ref>` runs over the scenario marked `(manual)` in `openspec/specs/` and no longer in the change", () => {
      let result;
      before(async () => {
        await layout(dir, {
          spec: `${GATED_SPEC}#### Scenario: Moved (manual)\n`,
          excluded: ["Open"],
          titles: ["Tested"],
          change: "",
        });
        result = await run(dir, ["--base", "base"]);
      });
      it("THEN passes the comparison", () => {
        assert.equal(result.code, 0);
      });
    });
  });
});

const BINDING_GATE = "specs/test-names-one-scenario";

const checkIn = async (name, options) => {
  const dir = path.join(await root, name);
  await layout(dir, options);
  const findings = await runCheck({ root: dir });
  return findings.filter((f) => f.gate === BINDING_GATE);
};

describe("scenario-tests: Two scenarios with one key", () => {
  describe("WHEN two scenarios of `openspec/specs/` share one capability and name", () => {
    let findings;
    before(async () => {
      findings = await checkIn("binding-duplicate", {
        spec: `${GATED_SPEC}#### Scenario: Tested (manual)\n`,
        titles: ["Open", "Tested"],
      });
    });
    it("THEN reports a finding, naming the key and both spec files and lines", () => {
      assert.deepEqual(
        findings.map((f) => [f.key, f.where]),
        [
          [
            "fixture-capability: Tested",
            "openspec/specs/fixture-capability/spec.md:2, openspec/specs/fixture-capability/spec.md:4",
          ],
        ]
      );
    });
  });
});

describe("scenario-tests: A delta that modifies a scenario", () => {
  describe("WHEN an active change's delta repeats the key of a scenario of `openspec/specs/`", () => {
    let findings;
    before(async () => {
      findings = await checkIn("binding-modified", {
        titles: ["Open", "Tested"],
        change: "## MODIFIED Requirements\n#### Scenario: Tested\n",
      });
    });
    it("THEN reports no finding", () => {
      assert.deepEqual(findings, []);
    });
  });
});

describe("scenario-tests: A test that names no scenario", () => {
  describe("WHEN a test is titled with a known capability and a name no scenario has", () => {
    let findings;
    before(async () => {
      findings = await checkIn("binding-orphan", {
        titles: ["Open", "Tested", "Renamed"],
      });
    });
    it("THEN reports a finding, naming the title and its test file and line", () => {
      assert.deepEqual(
        findings.map((f) => [f.key, f.where]),
        [
          [
            "fixture-capability: Renamed",
            "client-v2/scripts/fixture.test.mjs:3",
          ],
        ]
      );
    });
  });
});
