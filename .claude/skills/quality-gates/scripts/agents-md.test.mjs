import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { readConfig, rootAbove } from "../../quality-shared/scripts/config.mjs";
import { actedBy } from "../../quality-shared/scripts/fixture.mjs";

const AGENTS_MD = "AGENTS.md";
const ENCODING = "utf8";
const HEADINGS = { blastRadius: "## Blast radius", review: "## Review" };
const PREFIX = { modules: "Modules: ", spread: "Spread: " };
const TIERS = ["XS", "S", "M", "L", "XL"];
const GLOB_SEPARATOR = ", ";
const EVERY_FOLDER = "/*";
// The scenario's pull request changes this many modules and expects at least this tier
const CHANGED_MODULES = 4;
const LEAST_TIER = "M";
const GIT = "git";
const LS_FILES = ["ls-files", "-z"];
// A gates-review finding quotes the blocking sentence of the root AGENTS.md in its `blocks:` field
const BLOCKING_SENTENCE =
  "A violation of a gate of weight 1.0 blocks the merge.";
const QUOTED_BLOCKS = /blocks: "([^"]+)" \(AGENTS\.md\)/;
const MESSAGES = {
  noHeading: (heading) => `${AGENTS_MD} has no ${heading}`,
  oneLine: (prefix) => `one ${prefix}line`,
  modulesShape: (line) =>
    `${PREFIX.modules}line is a list of backticked globs: ${line}`,
  noFolder: (glob) => `${PREFIX.modules}${glob} names no folder`,
  spreadShape: (line) =>
    `${PREFIX.spread}line has the form "more than <n> modules is at least <tier>.": ${line}`,
  fewModules: (line) =>
    `fewer than ${CHANGED_MODULES} modules of "${line}" hold a tracked file`,
  overThreshold: (over) =>
    `${CHANGED_MODULES} modules exceed the ${PREFIX.spread}threshold ${over}`,
  tier: (tier) => `tier ${tier}`,
  noQuote: (file) =>
    `${file} does not quote the blocking sentence of ${AGENTS_MD} in blocks:`,
};

const root = await rootAbove(path.dirname(fileURLToPath(import.meta.url)));
const { layout } = await readConfig(root);
const agentsMd = fs.readFileSync(path.join(root, AGENTS_MD), ENCODING);

const isFile = (rel) =>
  fs.statSync(path.join(root, rel), { throwIfNoEntry: false })?.isFile();

let tracked;
const trackedFiles = () =>
  (tracked ??= execFileSync(GIT, LS_FILES, {
    cwd: root,
    encoding: ENCODING,
    maxBuffer: 64 << 20,
  })
    .split("\0")
    .filter((f) => f && isFile(f)));

const sectionOf = (markdown, heading) => {
  const lines = markdown.split("\n");
  const at = lines.indexOf(heading);
  assert.notEqual(at, -1, MESSAGES.noHeading(heading));
  const end = lines.findIndex((l, i) => i > at && /^## /.test(l));
  return lines.slice(at + 1, end === -1 ? undefined : end);
};

// `a/{b,c}/*` names every folder inside a/b and a/c; a glob without `*` names one folder
const expandModules = (glob) => {
  const braces = /\{([^}]+)\}/.exec(glob);
  const globs = braces
    ? braces[1].split(",").map((part) => glob.replace(braces[0], part))
    : [glob];
  return globs.flatMap((g) => {
    const parent = g.endsWith(EVERY_FOLDER)
      ? g.slice(0, -EVERY_FOLDER.length)
      : undefined;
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
    assert.ok(found.length > 0, MESSAGES.noFolder(g));
    return found;
  });
};

const blastRadius = sectionOf(agentsMd, HEADINGS.blastRadius);

const lineOf = (prefix) => {
  const lines = blastRadius.filter((l) => l.startsWith(prefix));
  assert.equal(lines.length, 1, MESSAGES.oneLine(prefix));
  return lines[0];
};

const readModules = () => {
  const line = lineOf(PREFIX.modules);
  const m = /^Modules: (`[^`]+`(?:, `[^`]+`)*)\.$/.exec(line);
  assert.ok(m, MESSAGES.modulesShape(line));
  return m[1]
    .split(GLOB_SEPARATOR)
    .flatMap((g) => expandModules(g.slice(1, -1)));
};

const readSpread = () => {
  const line = lineOf(PREFIX.spread);
  const m = /^Spread: more than (\d+) modules is at least ([A-Z]+)\.$/.exec(
    line
  );
  assert.ok(m, MESSAGES.spreadShape(line));
  return { over: Number(m[1]), tier: m[2] };
};

const moduleOf = (modules, file) =>
  modules
    .filter((m) => file.startsWith(m + "/"))
    .sort((a, b) => b.length - a.length)[0];

/** One tracked file from each of the first `count` modules that hold one */
const filesOfModules = (modules, count) => {
  const firstFile = new Map();
  for (const file of trackedFiles()) {
    const module = moduleOf(modules, file);
    if (module && !firstFile.has(module)) firstFile.set(module, file);
    if (firstFile.size === count) break;
  }
  return [...firstFile.values()];
};

describe("quality-gates: A pull request across modules", () => {
  describe("WHEN the `Spread:` line of the root `AGENTS.md` rates a pull request that changes four modules of its `Modules:` line, each module an existing folder", () => {
    const changed = actedBy(() =>
      filesOfModules(readModules(), CHANGED_MODULES)
    );

    it("THEN parses its `Modules:` and `Spread:` lines, finds every module an existing folder, and finds four modules over the `Spread:` threshold at a tier of M or higher", () => {
      assert.equal(
        changed().length,
        CHANGED_MODULES,
        MESSAGES.fewModules(lineOf(PREFIX.modules))
      );
      const { over, tier } = readSpread();
      assert.ok(CHANGED_MODULES > over, MESSAGES.overThreshold(over));
      assert.ok(
        TIERS.indexOf(tier) >= TIERS.indexOf(LEAST_TIER),
        MESSAGES.tier(tier)
      );
    });
  });
});

// A base branch that predates the shared list holds an old list at its path, so the readers and their tests keep naming it
const FOLDED = (layout.legacy?.lists ?? []).map((old) => ({
  path: old.path,
  skill: path.posix.basename(path.posix.dirname(old.path)),
}));

describe("The folded skill name", () => {
  it("names a folded skill in no tracked file outside the archive, except as its old list path", () => {
    const self = path.relative(root, fileURLToPath(import.meta.url));
    const archived = path.posix.join(layout.specs.archive, "/");
    const files = trackedFiles().filter(
      (f) => f !== self && !f.startsWith(archived)
    );
    const naming = FOLDED.flatMap((folded) =>
      files.filter((f) =>
        fs
          .readFileSync(path.join(root, f), ENCODING)
          .replaceAll(folded.path, "")
          .includes(folded.skill)
      )
    );
    assert.deepEqual(naming, []);
  });
});

describe("quality-gates: A 1.0 violation in a review tool", () => {
  describe("WHEN a review tool looks in the `## Review` section of the root `AGENTS.md` for the sentence a `gates-review` finding quotes in its `blocks:` field", () => {
    const reviewer = actedBy(() =>
      fs.readFileSync(path.join(root, layout.reviewer), ENCODING)
    );

    it("THEN finds `A violation of a gate of weight 1.0 blocks the merge.`", () => {
      const quoted = QUOTED_BLOCKS.exec(reviewer())?.[1];
      assert.equal(
        quoted,
        BLOCKING_SENTENCE,
        MESSAGES.noQuote(layout.reviewer)
      );
      assert.ok(
        sectionOf(agentsMd, HEADINGS.review).includes(BLOCKING_SENTENCE)
      );
    });
  });
});
