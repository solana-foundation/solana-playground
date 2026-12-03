/** `yarn spec:coverage` and the scenario parsing `checks/scenario-coverage.mjs` reuses, by the `scenario-tests` spec. */
import { execFile } from "child_process";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { promisify } from "util";

import {
  addedLines as addedExcludedLines,
  duplicateLines,
  gitEnv,
  parseExcluded,
  readExcludedAt,
} from "../../quality-shared/scripts/exclude-list.mjs";

const SCENARIO = /^#### Scenario: (.+)$/;
const MANUAL = / \(manual\)$/i;
const REMOVED = /^## REMOVED\b/;
const SECTION = /^## /;
const HEADING = /^#{1,6} /;
// `.skip`, `.fixme`, and `.todo` never match: a quarantined scenario is still uncovered
const TEST_TITLE =
  /(?<![\w.$])(?:test\.describe|test|it|describe)(?:\.only)?\(\s*"([^"]*)"/g;
// The `include` globs of client-v2/vitest.config.ts; in-source blocks cite no scenario
const VITEST_FILE =
  /(?:\/__tests__\/.*|\.(?:spec|test))\.(?:js|jsx|ts|tsx|mts)$/;
const SKIPPED_DIRS = new Set(["node_modules", "build"]);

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

// A title built at run time cannot be read without running the tests, so only a literal title cites a scenario
export const extractTestSites = (source) =>
  Array.from(source.matchAll(TEST_TITLE), (m) => ({
    title: m[1],
    line: source.slice(0, m.index).split("\n").length,
  }));

export const extractTestTitles = (source) =>
  extractTestSites(source).map((s) => s.title);

// A `reported` scenario exists only in an active change; it owes a test once the archive moves it into openspec/specs/
export const gate = (scenarios, titles, excluded) => {
  const have = new Set(titles);
  const listed = new Set(excluded);
  const owed = scenarios.filter((s) => s.gated && !s.manual);
  const owedKeys = new Set(owed.map(keyOf));
  return {
    missing: owed.filter((s) => !have.has(keyOf(s)) && !listed.has(keyOf(s))),
    covered: [...listed].filter((k) => owedKeys.has(k) && have.has(k)),
    unknown: [...listed].filter((k) => !owedKeys.has(k)),
    duplicate: duplicateLines(excluded),
    reported: scenarios.filter(
      (s) => !s.gated && !s.manual && !have.has(keyOf(s))
    ),
  };
};

const walk = async (dir, pick, skip = () => false) => {
  const found = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (e.code === "ENOENT") return found;
    throw e;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name) && !skip(full)) {
        found.push(...(await walk(full, pick, skip)));
      }
    } else if (pick(full)) {
      found.push(full);
    }
  }
  return found;
};

export const keyOf = (s) => `${s.capability}: ${s.name}`;

// A scenario a delta modifies is also in `specs/`, and is owed one test, not two
export const readScenarios = async (openspecDir) =>
  firstPerKey(await readScenarioCopies(openspecDir));

export const firstPerKey = (copies) => {
  const seen = new Map();
  for (const s of copies) if (!seen.has(keyOf(s))) seen.set(keyOf(s), s);
  return Array.from(seen.values());
};

// A delta repeats a key of `specs/` to modify it, so a key counts twice only within `specs/` or within one delta file
export const duplicateScenarios = (copies) => {
  const byScope = new Map();
  for (const s of copies) {
    const scope = `${s.gated ? "specs" : s.file}\n${keyOf(s)}`;
    byScope.set(scope, [...(byScope.get(scope) ?? []), s]);
  }
  return [...byScope.values()]
    .filter((group) => group.length > 1)
    .map((group) => ({ key: keyOf(group[0]), copies: group }));
};

// A title whose prefix is no capability, such as a module name, claims no scenario
export const orphanSites = (copies, sites) => {
  const capabilities = new Set(copies.map((s) => s.capability));
  const keys = new Set(copies.map(keyOf));
  return sites.filter((t) => {
    const at = t.title.indexOf(": ");
    return (
      at !== -1 && capabilities.has(t.title.slice(0, at)) && !keys.has(t.title)
    );
  });
};

// Every copy, so a delta that marks a scenario of `specs/` (manual) is seen by the register checks
export const readScenarioCopies = async (openspecDir) => {
  const isSpec = (f) => f.endsWith("spec.md");
  const sources = [
    [await walk(path.join(openspecDir, "specs"), isSpec), true],
    [
      await walk(
        path.join(openspecDir, "changes"),
        isSpec,
        (d) => path.basename(d) === "archive"
      ),
      false,
    ],
  ];
  const copies = [];
  for (const [files, gated] of sources) {
    for (const file of files) {
      const capability = path.basename(path.dirname(file));
      const markdown = await fs.readFile(file, "utf8");
      const rel = path.relative(openspecDir, file);
      for (const s of extractScenarios(markdown, capability, rel)) {
        copies.push({ ...s, gated });
      }
    }
  }
  return copies;
};

const isNodeTest = (f) => f.endsWith(".test.mjs");

export const readTestSites = async (clientDir) => {
  const at = (rel) => path.join(clientDir, rel);
  const skills = path.join(clientDir, "..", ".claude", "skills");
  const files = [
    ...(await walk(at("e2e"), (f) => f.endsWith(".ts"))),
    ...(await walk(at("src"), (f) => VITEST_FILE.test(f) || isNodeTest(f))),
    ...(await walk(at("api"), isNodeTest)),
    ...(await walk(at("scripts"), isNodeTest)),
    ...(await walk(clientDir, isNodeTest, () => true)),
    ...(await walk(
      skills,
      (f) => isNodeTest(f) && path.basename(path.dirname(f)) === "scripts",
      (d) =>
        path.dirname(d) !== skills && path.dirname(path.dirname(d)) !== skills
    )),
  ];
  const sites = [];
  for (const file of files) {
    const source = await fs.readFile(file, "utf8");
    for (const s of extractTestSites(source)) sites.push({ ...s, file });
  }
  return sites;
};

export const readTestTitles = async (clientDir) =>
  (await readTestSites(clientDir)).map((s) => s.title);

// The gates' shared list; this script reads and writes only its scenario gate's lines
const EXCLUDED_PATH = ".claude/skills/quality-gates/excluded.txt";
// A base branch from before the shared list holds this one; read until it reaches master, then removed
const OLD_EXCLUDED_PATH = ".claude/skills/quality-spec-coverage/excluded.txt";
export const SCENARIO_GATE = "specs/scenario-has-test";
const PREFIX = `${SCENARIO_GATE}: `;
export const MANUAL_PATH = ".claude/skills/quality-spec-coverage/manual.txt";

const scenarioLines = (lines) =>
  lines.filter((l) => l.startsWith(PREFIX)).map((l) => l.slice(PREFIX.length));

const REASON_URLS = [
  /^https:\/\/linear\.app\/[^/\s]+\/issue\/[A-Z][A-Z0-9]*-\d+(?:\/\S*)?$/,
  /^https:\/\/github\.com\/(?:solana-foundation|hoodieshq)\/solana-playground\/pull\/\d+(?:[/#?]\S*)?$/,
];

export const isReasonUrl = (url) =>
  url !== undefined && REASON_URLS.some((re) => re.test(url));

// Keys hold spaces, so only a last field that looks like a URL is split off; otherwise the line has no URL
export const parseReasons = (text) =>
  parseExcluded(text).map((line) => {
    const m = /^(.*\S)\s+(\S*:\/\/\S*)$/.exec(line);
    return m ? { key: m[1], url: m[2] } : { key: line, url: undefined };
  });

const reasonLine = (r) => (r.url ? `${r.key} ${r.url}` : r.key);

export const checkReasons = (scenarios, reasons) => {
  const manual = new Set(scenarios.filter((s) => s.manual).map(keyOf));
  return {
    stale: reasons.filter((r) => !manual.has(r.key)).map((r) => r.key),
    unlinked: reasons.filter((r) => !isReasonUrl(r.url)).map(reasonLine),
    duplicate: duplicateLines(reasons.map((r) => r.key)),
  };
};

export const newManual = (scenarios, baseManualKeys, reasons) => {
  const linked = new Set(
    reasons.filter((r) => isReasonUrl(r.url)).map((r) => r.key)
  );
  return firstPerKey(
    scenarios.filter(
      (s) => s.manual && !baseManualKeys.has(keyOf(s)) && !linked.has(keyOf(s))
    )
  );
};

export const readList = async (file, parse) => {
  try {
    return parse(await fs.readFile(file, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    return [];
  }
};

// A key `(manual)` on the base branch may be added: the PR that drops a wrong mark must be able to list the gap
export const addedLines = (manualOnBase) => (base, head) =>
  addedExcludedLines(base, head, manualOnBase);

export { gitEnv };

const gitAt =
  (repoDir) =>
  (...args) =>
    promisify(execFile)("git", args, {
      cwd: repoDir,
      env: gitEnv(),
      maxBuffer: 16 << 20,
    });

const readBaseScenarios = async (repoDir, ref, roots) => {
  const git = gitAt(repoDir);
  const { stdout } = await git(
    "ls-tree",
    "-r",
    "--full-tree",
    "--name-only",
    ref,
    "--",
    ...roots
  );
  const specs = stdout
    .split("\n")
    .filter(
      (f) =>
        f.endsWith("/spec.md") && !f.startsWith("openspec/changes/archive/")
    );
  const scenarios = [];
  for (const file of specs) {
    const { stdout: markdown } = await git("show", `${ref}:${file}`);
    const capability = path.posix.basename(path.posix.dirname(file));
    scenarios.push(...extractScenarios(markdown, capability));
  }
  return scenarios;
};

export const readBaseManualKeys = async (
  repoDir,
  ref,
  roots = ["openspec/specs"]
) =>
  new Set(
    (await readBaseScenarios(repoDir, ref, roots))
      .filter((s) => s.manual)
      .map(keyOf)
  );

const OPENSPEC_ROOTS = ["openspec/specs", "openspec/changes"];

// Every copy's block counts, so a delta that rewrites a scenario of `specs/` marks it changed
const blocksByKey = (scenarios) => {
  const byKey = new Map();
  for (const s of scenarios) {
    byKey.set(keyOf(s), [...(byKey.get(keyOf(s)) ?? []), s.block]);
  }
  return new Map(
    [...byKey].map(([k, blocks]) => [k, JSON.stringify(blocks.sort())])
  );
};

const changedFiles = async (repoDir, ref) => {
  const git = gitAt(repoDir);
  const tracked = await git("diff", "--name-only", "--no-renames", ref, "--");
  const untracked = await git("ls-files", "--others", "--exclude-standard");
  return new Set(
    `${tracked.stdout}\n${untracked.stdout}`.split("\n").filter(Boolean)
  );
};

export const pairs = async (root, copies, sites, base) => {
  const scenarios = firstPerKey(copies).filter((s) => !s.manual);
  const rows = [];
  for (const s of scenarios) {
    for (const t of sites.filter((t) => t.title === keyOf(s))) {
      rows.push({
        key: keyOf(s),
        spec: `openspec/${s.file}:${s.line}`,
        test: path.relative(root, t.file),
        testLine: t.line,
      });
    }
  }
  let kept = rows;
  if (base) {
    const head = blocksByKey(copies);
    const before = blocksByKey(
      await readBaseScenarios(root, base, OPENSPEC_ROOTS)
    );
    const files = await changedFiles(root, base);
    kept = rows.filter(
      (r) => head.get(r.key) !== before.get(r.key) || files.has(r.test)
    );
  }
  return kept
    .sort(
      (a, b) =>
        a.key.localeCompare(b.key) ||
        a.test.localeCompare(b.test) ||
        a.testLine - b.testLine
    )
    .map((r) => `${r.key}\t${r.spec}\t${r.test}:${r.testLine}`);
};

const readBaseExcluded = async (repoDir, ref) => {
  const shared = await readExcludedAt(repoDir, ref, EXCLUDED_PATH);
  if (shared !== undefined) return scenarioLines(shared);
  return readExcludedAt(repoDir, ref, OLD_EXCLUDED_PATH);
};

// Rewrites this gate's lines and keeps the comment lines and every other gate's lines as they are
const writeScenarioLines = async (file, keys) => {
  let text = "";
  try {
    text = await fs.readFile(file, "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const comments = text.split("\n").filter((l) => l.startsWith("#"));
  const others = parseExcluded(text).filter((l) => !l.startsWith(PREFIX));
  const lines = [...others, ...keys.map((k) => `${PREFIX}${k}`)].sort();
  await fs.writeFile(
    file,
    [...comments, ...lines].map((l) => `${l}\n`).join("")
  );
};

const located = (s) => `${keyOf(s)}    (${s.file}:${s.line})`;

const section = (heading, lines) =>
  lines.length ? [heading, ...lines.map((l) => `  ${l}`), ""] : [];

const summary = (scenarios, titles, excluded) => {
  const have = new Set(titles);
  const manual = scenarios.filter((s) => s.manual).length;
  const tested = scenarios.filter((s) => !s.manual && have.has(keyOf(s)));
  return `${scenarios.length} scenarios: ${tested.length} tested, ${manual} manual, ${excluded.length} on the exclude list`;
};

// Code 2 is a usage error, and its `output` belongs on stderr
export const run = async (root, args) => {
  const excludedFile = path.join(root, EXCLUDED_PATH);
  const openspecDir = path.join(root, "openspec");
  try {
    await fs.access(openspecDir);
  } catch {
    return { code: 2, output: `spec:coverage: no ${openspecDir}` };
  }
  const copies = await readScenarioCopies(openspecDir);
  const scenarios = firstPerKey(copies);
  const sites = await readTestSites(path.join(root, "client-v2"));
  const titles = sites.map((s) => s.title);
  const baseAt = args.indexOf("--base");
  const base = baseAt === -1 ? undefined : args[baseAt + 1];
  if (baseAt !== -1 && !base) {
    return { code: 2, output: "spec:coverage: --base needs a ref" };
  }

  if (args.includes("--pairs")) {
    const rows = await pairs(root, copies, sites, base);
    return { code: 0, output: rows.join("\n") };
  }

  if (args.includes("--update-excluded")) {
    const unmet = gate(scenarios, titles, []).missing.map(keyOf);
    await writeScenarioLines(excludedFile, unmet);
    return {
      code: 0,
      output: `spec:coverage: wrote ${unmet.length} lines to ${EXCLUDED_PATH}`,
    };
  }

  const strict = args.includes("--strict");
  const excluded = strict
    ? []
    : await readList(excludedFile, (text) =>
        scenarioLines(parseExcluded(text))
      );
  const reasons = await readList(path.join(root, MANUAL_PATH), parseReasons);
  const { missing, covered, unknown, duplicate, reported } = gate(
    scenarios,
    titles,
    excluded
  );
  const added =
    base && !strict
      ? addedLines(await readBaseManualKeys(root, base))(
          await readBaseExcluded(root, base),
          excluded
        )
      : [];
  const reasonGroups = checkReasons(copies, reasons);
  // Active changes count on the base side too, so an archive that moves a mark into openspec/specs/ adds none
  const unreasoned = base
    ? newManual(
        copies,
        await readBaseManualKeys(root, base, [
          "openspec/specs",
          "openspec/changes",
        ]),
        reasons
      )
    : [];
  const lines = [
    ...section(
      `Scenarios marked (manual) that ${base} does not mark, with no line in manual.txt (add a test, or a line to manual.txt linking the Linear issue or pull request that says why no test can check it):`,
      unreasoned.map(located)
    ),
    ...section(
      "Lines in manual.txt that name no (manual) scenario (remove the line):",
      reasonGroups.stale
    ),
    ...section(
      "Lines in manual.txt whose last field is no accepted URL (link a Linear issue or a pull request of the fork):",
      reasonGroups.unlinked
    ),
    ...section(
      "Keys in manual.txt listed more than once (keep one line):",
      reasonGroups.duplicate
    ),
    ...section(
      `Lines in excluded.txt that ${base}'s list lacks, for scenarios not (manual) there (a new gap needs a test or the (manual) mark, not a line here):`,
      added
    ),
    ...section(
      "Scenarios with no test, no (manual) mark, and no line in excluded.txt (add a test titled with the key, or the (manual) mark):",
      missing.map(located)
    ),
    ...section(
      "Lines in excluded.txt whose scenario now has a test (remove the line):",
      covered
    ),
    ...section(
      "Lines in excluded.txt that name no scenario of openspec/specs/, or a (manual) one (remove the line):",
      unknown
    ),
    ...section(
      "Lines in excluded.txt that appear more than once (remove the copies):",
      duplicate
    ),
    ...section(
      `Scenarios only an active change adds, with no test (${
        strict ? "failing under --strict" : "reported, not gated"
      }):`,
      reported.map(located)
    ),
    summary(scenarios, titles, excluded),
  ];
  const failed =
    missing.length +
      covered.length +
      unknown.length +
      duplicate.length +
      added.length +
      unreasoned.length +
      reasonGroups.stale.length +
      reasonGroups.unlinked.length +
      reasonGroups.duplicate.length >
      0 ||
    (strict && reported.length > 0);
  return { code: failed ? 1 : 0, output: lines.join("\n") };
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  // <root>/.claude/skills/quality-spec-coverage/scripts
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../.."
  );
  const { code, output } = await run(root, process.argv.slice(2));
  (code === 2 ? console.error : console.log)(output);
  process.exitCode = code;
}
