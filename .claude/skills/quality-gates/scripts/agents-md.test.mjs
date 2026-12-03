import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

// <root>/.claude/skills/quality-gates/scripts
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.."
);
const agentsMd = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");

const sectionOf = (markdown, heading) => {
  const lines = markdown.split("\n");
  const at = lines.indexOf(heading);
  assert.notEqual(at, -1, `AGENTS.md has no ${heading}`);
  const end = lines.findIndex((l, i) => i > at && /^## /.test(l));
  return lines.slice(at + 1, end === -1 ? undefined : end);
};

const TIERS = ["XS", "S", "M", "L", "XL"];

// `a/{b,c}/*` names every folder inside a/b and a/c; a glob without `*` names one folder
const expandModules = (glob) => {
  const braces = /\{([^}]+)\}/.exec(glob);
  const globs = braces
    ? braces[1].split(",").map((part) => glob.replace(braces[0], part))
    : [glob];
  return globs.flatMap((g) => {
    const parent = g.endsWith("/*") ? g.slice(0, -2) : undefined;
    const found = parent
      ? fs
          .readdirSync(path.join(root, parent), { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => `${parent}/${e.name}`)
      : fs
          .statSync(path.join(root, g), { throwIfNoEntry: false })
          ?.isDirectory()
      ? [g]
      : [];
    assert.ok(found.length > 0, `Modules: ${g} names no folder`);
    return found;
  });
};

const blastRadius = sectionOf(agentsMd, "## Blast radius");

const readModules = () => {
  const lines = blastRadius.filter((l) => l.startsWith("Modules: "));
  assert.equal(lines.length, 1, "one Modules: line");
  const m = /^Modules: (`[^`]+`(?:, `[^`]+`)*)\.$/.exec(lines[0]);
  assert.ok(m, `Modules: line is a list of backticked globs: ${lines[0]}`);
  return m[1].split(", ").flatMap((g) => expandModules(g.slice(1, -1)));
};

const readSpread = () => {
  const lines = blastRadius.filter((l) => l.startsWith("Spread: "));
  assert.equal(lines.length, 1, "one Spread: line");
  const m = /^Spread: more than (\d+) modules is at least ([A-Z]+)\.$/.exec(
    lines[0]
  );
  assert.ok(
    m,
    `Spread: line has the form "more than <n> modules is at least <tier>.": ${lines[0]}`
  );
  return { over: Number(m[1]), tier: m[2] };
};

const moduleOf = (modules, file) =>
  modules
    .filter((m) => file.startsWith(`${m}/`))
    .sort((a, b) => b.length - a.length)[0];

describe("quality-gates: A pull request across modules", () => {
  describe("WHEN the `Spread:` line of the root `AGENTS.md` rates a pull request that changes four modules of its `Modules:` line, each module an existing folder", () => {
    it("THEN rates the pull request M or higher", () => {
      const modules = readModules();
      const changed = [
        "client-v2/src/features/persistence/index.ts",
        "client-v2/api/build-server.mjs",
        "server/src/main.rs",
        "wasm/Cargo.toml",
      ].map((file) => moduleOf(modules, file));
      assert.ok(
        changed.every(Boolean),
        `every path is in a module: ${changed}`
      );
      assert.equal(new Set(changed).size, 4);
      const { over, tier } = readSpread();
      assert.ok(4 > over, `four modules exceed the Spread: threshold ${over}`);
      assert.ok(TIERS.indexOf(tier) >= TIERS.indexOf("M"), `tier ${tier}`);
    });
  });
});

const FOLDED_SKILL = "quality-spec-coverage";
// Base branches still hold the scenario list at this path, so its readers and their tests keep naming it
const OLD_LIST_PATH = `.claude/skills/${FOLDED_SKILL}/excluded.txt`;

describe("The folded skill name", () => {
  it(`names ${FOLDED_SKILL} in no tracked file outside openspec/changes/archive/, except as the old list path`, () => {
    const self = path.relative(root, fileURLToPath(import.meta.url));
    const files = execFileSync("git", ["ls-files", "-z"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 << 20,
    })
      .split("\0")
      .filter(
        (f) =>
          f &&
          f !== self &&
          !f.startsWith("openspec/changes/archive/") &&
          fs.statSync(path.join(root, f), { throwIfNoEntry: false })?.isFile()
      );
    const naming = files.filter((f) =>
      fs
        .readFileSync(path.join(root, f), "utf8")
        .replaceAll(OLD_LIST_PATH, "")
        .includes(FOLDED_SKILL)
    );
    assert.deepEqual(naming, []);
  });
});

describe("quality-gates: A 1.0 violation in a review tool", () => {
  describe("WHEN a review tool looks in the `## Review` section of the root `AGENTS.md` for the sentence a `gates-review` finding quotes in its `blocks:` field", () => {
    it("THEN finds `A violation of a gate of weight 1.0 blocks the merge.`", () => {
      assert.ok(
        sectionOf(agentsMd, "## Review").includes(
          "A violation of a gate of weight 1.0 blocks the merge."
        )
      );
    });
  });
});
