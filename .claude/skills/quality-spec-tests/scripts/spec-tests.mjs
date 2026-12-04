/** The scenario, test-title, and manual register readers of the scenario check, and `yarn spec:coverage --pairs`, by the `scenario-tests` spec. */
import fs from "fs/promises";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

import { readConfig, rootAbove } from "../../quality-shared/scripts/config.mjs";
import { git, GIT_ARGS, mergeBase } from "../../quality-shared/scripts/git.mjs";
import { parseExcluded } from "../../quality-shared/scripts/line-list.mjs";
import { typescriptIn } from "../../quality-shared/scripts/typescript.mjs";
import { walk } from "../../quality-shared/scripts/walk.mjs";

const ENCODING = "utf8";
const SPEC_FILE = "spec.md";
const GLOBSTAR = "**";
const KEY_SEPARATOR = ": ";
const FLAGS = { pairs: "--pairs", base: "--base" };
const GIT_DIFF_NAMES = (ref) => [
  "diff",
  "--name-only",
  "--no-renames",
  ref,
  "--",
];
const FORMAT = {
  place: (file, line) => `${file}:${line}`,
  pairRow: (r) => `${r.key}\t${r.spec}\t${r.test}:${r.testLine}`,
  pairsOnly: `spec:coverage: only ${FLAGS.pairs} is left; \`yarn gates:check\` runs the scenario check`,
  baseNeedsRef: `spec:coverage: ${FLAGS.base} needs a ref`,
  unknownArgument: (arg) =>
    `spec:coverage: unknown argument ${arg}; usage: ${FLAGS.pairs} [${FLAGS.base} <ref>], which compares with the merge base of <ref> and HEAD`,
};
const SCENARIO = /^#### Scenario: (.+)$/;
const MANUAL = / \(manual\)$/i;
const REMOVED = /^## REMOVED\b/;
const SECTION = /^## /;
const HEADING = /^#{1,6} /;
const TITLED_CALLS = new Set(["test", "it", "describe", "test.describe"]);
const ONLY = "only";
// A quarantined scenario is still uncovered, so these calls and everything inside them hold no title
const SKIPPING = new Set(["skip", "fixme", "todo"]);
// Vitest's conditional forms, `it.skipIf(cond)("title", ...)`, which still run somewhere
const CONDITIONAL = new Set(["skipIf", "runIf"]);
const NAME_SEPARATOR = ".";

const isSpecFile = (file) => path.basename(file) === SPEC_FILE;

const blockAt = (lines, at) => {
  const end = lines.findIndex((l, i) => i > at && HEADING.test(l));
  return lines
    .slice(at, end === -1 ? undefined : end)
    .join("\n")
    .trimEnd();
};

export const extractScenarios = (markdown, capability, file = "") => {
  const out = [];
  let removed = false;
  const lines = markdown.split("\n");
  lines.forEach((line, i) => {
    if (SECTION.test(line)) removed = REMOVED.test(line);
    const m = SCENARIO.exec(line.trimEnd());
    if (!m || removed) return;
    const name = m[1].trim();
    out.push({
      capability,
      name: name.replace(MANUAL, ""),
      manual: MANUAL.test(name),
      file,
      line: i + 1,
      block: blockAt(lines, i),
    });
  });
  return out;
};

/** The dotted name of a callee such as `test.describe.only`, or `undefined` for any other expression */
const calleeName = (ts, node) => {
  if (ts.isIdentifier(node)) return node.text;
  if (!ts.isPropertyAccessExpression(node)) return undefined;
  const left = calleeName(ts, node.expression);
  return left && `${left}${NAME_SEPARATOR}${node.name.text}`;
};

/** The name of the call that takes the title: a conditional form's inner callee, or the callee itself */
const titledName = (ts, callee) => {
  if (ts.isCallExpression(callee)) {
    const parts = calleeName(ts, callee.expression)?.split(NAME_SEPARATOR);
    return parts && CONDITIONAL.has(parts.at(-1))
      ? parts.slice(0, -1).join(NAME_SEPARATOR)
      : undefined;
  }
  return calleeName(ts, callee);
};

const literalText = (ts, node) =>
  node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : undefined;

// A title built at run time cannot be read without running the tests, so only a literal title cites a scenario
export const extractTestSites = (ts, file, source) => {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const sites = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const parts = titledName(ts, node.expression)?.split(NAME_SEPARATOR);
      const title = literalText(ts, node.arguments[0]);
      // An in-body `test.skip(cond, why)` takes no title, so the test around it still counts
      if (parts && SKIPPING.has(parts.at(-1)) && title !== undefined) return;
      const base = parts?.at(-1) === ONLY ? parts.slice(0, -1) : parts;
      if (
        base &&
        TITLED_CALLS.has(base.join(NAME_SEPARATOR)) &&
        title !== undefined
      ) {
        sites.push({
          title,
          line:
            sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
              .line + 1,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return sites;
};

export const keyOf = (s) => `${s.capability}${KEY_SEPARATOR}${s.name}`;

/** The `{ capability, name }` of a scenario key or test title, or `undefined` when it holds no separator */
export const splitKey = (key) => {
  const at = key.indexOf(KEY_SEPARATOR);
  return at === -1
    ? undefined
    : {
        capability: key.slice(0, at),
        name: key.slice(at + KEY_SEPARATOR.length),
      };
};

export const placeOf = (s) => FORMAT.place(s.file, s.line);

// A scenario a delta modifies is also in `specs/`, and is owed one test, not two
export const firstPerKey = (copies) => {
  const seen = new Map();
  for (const s of copies) if (!seen.has(keyOf(s))) seen.set(keyOf(s), s);
  return Array.from(seen.values());
};

// Every copy, so a delta that marks a scenario of `specs/` (manual) is seen by the register checks
export const readScenarioCopies = async (root, { main, changes, archive }) => {
  const archiveDir = path.join(root, archive);
  const sources = [
    [await walk(path.join(root, main), isSpecFile), true],
    [
      await walk(path.join(root, changes), isSpecFile, (d) => d === archiveDir),
      false,
    ],
  ];
  const copies = [];
  for (const [files, gated] of sources) {
    for (const file of files) {
      const capability = path.basename(path.dirname(file));
      const markdown = await fs.readFile(file, ENCODING);
      const rel = toPosix(path.relative(root, file));
      for (const s of extractScenarios(markdown, capability, rel)) {
        copies.push({ ...s, gated });
      }
    }
  }
  return copies;
};

const toPosix = (rel) => rel.split(path.sep).join("/");

/** The leading segments of `glob` that hold no glob character: the folder a walk for it starts in */
export const globBase = (glob) => {
  const parts = glob.split("/");
  return parts
    .slice(
      0,
      parts.findIndex((p) => /[*?{[]/.test(p))
    )
    .join("/");
};

// A glob without `**` matches files at one depth only, so the walk stops there
const globFiles = async (dir, glob) => {
  const depth = glob.includes(GLOBSTAR) ? Infinity : glob.split("/").length;
  const rel = (full) => toPosix(path.relative(dir, full));
  return walk(
    path.join(dir, globBase(glob)),
    (f) => path.matchesGlob(rel(f), glob),
    (d) => rel(d).split("/").length >= depth
  );
};

/** The test files of every group in `groups`, each `{ dir, include }` with `include` globs relative to `dir`, parsed with `ts` */
export const readTestSites = async (ts, root, groups) => {
  const files = new Set();
  for (const { dir, include } of groups) {
    for (const glob of include) {
      for (const f of await globFiles(path.join(root, dir), glob)) files.add(f);
    }
  }
  const sites = [];
  for (const file of files) {
    const source = await fs.readFile(file, ENCODING);
    for (const s of extractTestSites(ts, file, source)) {
      sites.push({ ...s, file });
    }
  }
  return sites;
};

const readBaseScenarios = async (repoDir, ref, roots, archive) => {
  const { stdout } = await git(repoDir, ...GIT_ARGS.listAllAt(ref, roots));
  const archived = path.posix.join(archive, "/");
  const specs = stdout
    .split("\n")
    .filter((f) => isSpecFile(f) && !f.startsWith(archived));
  const scenarios = [];
  for (const file of specs) {
    const { stdout: markdown } = await git(
      repoDir,
      ...GIT_ARGS.show(ref, file)
    );
    const capability = path.posix.basename(path.posix.dirname(file));
    scenarios.push(...extractScenarios(markdown, capability));
  }
  return scenarios;
};

/** The keys of the scenarios `(manual)` at `ref` under `roots`, the `archive` folder left out */
export const readBaseManualKeys = async (repoDir, ref, roots, archive) =>
  new Set(
    (await readBaseScenarios(repoDir, ref, roots, archive))
      .filter((s) => s.manual)
      .map(keyOf)
  );

/** Whether `url` matches one of `patterns`, regular expression sources */
export const isReasonUrl = (patterns, url) =>
  url !== undefined && patterns.some((p) => new RegExp(p).test(url));

// Keys hold spaces and a reason may quote a URL, so the first field holding `://` is the link
export const parseReasons = (text) =>
  parseExcluded(text).map((line) => {
    const m = /^(.*?\S)\s+(\S*:\/\/\S*)(?:\s+(.*))?$/.exec(line);
    return m
      ? { key: m[1], url: m[2], reason: m[3] }
      : { key: line, url: undefined, reason: undefined };
  });

/** The lines of the register at `file`, as `{ key, url, reason }`; throws when the file is missing */
export const readReasons = async (file) =>
  parseReasons(await fs.readFile(file, ENCODING));

const copiesByKey = (scenarios) => {
  const byKey = new Map();
  for (const s of scenarios) {
    byKey.set(keyOf(s), [...(byKey.get(keyOf(s)) ?? []), s]);
  }
  return byKey;
};

// Every copy's block counts, so a delta that rewrites a scenario of `specs/` marks it changed
const blocksByKey = (scenarios) =>
  new Map(
    [...copiesByKey(scenarios)].map(([k, copies]) => [
      k,
      copies.map((s) => s.block).sort(),
    ])
  );

const sameBlocks = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The copy a test must follow: a changed copy first, then an active change's over the main spec's
const followedCopies = (copies, isChanged) =>
  [...copiesByKey(copies).values()].map((group) => {
    const changed = group.filter(isChanged);
    const pool = changed.length ? changed : group;
    return pool.find((s) => !s.gated) ?? pool[0];
  });

const changedFiles = async (repoDir, ref) => {
  const tracked = await git(repoDir, ...GIT_DIFF_NAMES(ref));
  const untracked = await git(repoDir, ...GIT_ARGS.untracked);
  return new Set(
    [tracked.stdout, untracked.stdout].join("\n").split("\n").filter(Boolean)
  );
};

export const pairs = async (root, specs, copies, sites, base) => {
  const before = base
    ? blocksByKey(
        await readBaseScenarios(
          root,
          base,
          [specs.main, specs.changes],
          specs.archive
        )
      )
    : new Map();
  const isChanged = (s) =>
    base !== undefined && !(before.get(keyOf(s)) ?? []).includes(s.block);
  const scenarios = followedCopies(copies, isChanged).filter((s) => !s.manual);
  const rows = [];
  for (const s of scenarios) {
    for (const t of sites.filter((t) => t.title === keyOf(s))) {
      rows.push({
        key: keyOf(s),
        spec: placeOf(s),
        test: path.relative(root, t.file),
        testLine: t.line,
      });
    }
  }
  let kept = rows;
  if (base) {
    const head = blocksByKey(copies);
    const files = await changedFiles(root, base);
    kept = rows.filter(
      (r) =>
        !sameBlocks(head.get(r.key), before.get(r.key)) || files.has(r.test)
    );
  }
  return kept
    .sort(
      (a, b) =>
        a.key.localeCompare(b.key) ||
        a.test.localeCompare(b.test) ||
        a.testLine - b.testLine
    )
    .map(FORMAT.pairRow);
};

// Code 2 is a usage error, and its `output` belongs on stderr
export const run = async (root, args) => {
  let pairsAsked = false;
  let ref;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === FLAGS.pairs) {
      pairsAsked = true;
    } else if (args[i] === FLAGS.base) {
      ref = args[++i];
      if (!ref) return { code: 2, output: FORMAT.baseNeedsRef };
    } else {
      return { code: 2, output: FORMAT.unknownArgument(args[i]) };
    }
  }
  if (!pairsAsked) return { code: 2, output: FORMAT.pairsOnly };
  // A base branch that moved on after HEAD branched would otherwise count its own edits as this branch's
  const base = ref === undefined ? undefined : await mergeBase(root, ref);
  const { layout } = await readConfig(root);
  const copies = await readScenarioCopies(root, layout.specs);
  const ts = typescriptIn(path.join(root, layout.client));
  const sites = await readTestSites(ts, root, layout.tests);
  const rows = await pairs(root, layout.specs, copies, sites, base);
  return { code: 0, output: rows.join("\n") };
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const root = await rootAbove(path.dirname(fileURLToPath(import.meta.url)));
  const { code, output } = await run(root, process.argv.slice(2));
  (code === 2 ? console.error : console.log)(output);
  process.exitCode = code;
}
