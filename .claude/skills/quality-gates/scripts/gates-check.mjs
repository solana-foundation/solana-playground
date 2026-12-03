/**
 * Runs the deterministic test of every gate under `.agents/gates/`, as `settled-by.json` maps it; the rules are the
 * `quality-gates` spec (openspec/specs/quality-gates/spec.md and the `gates-engine` change).
 *
 *   yarn gates:check                     # exit 1 on a failing gate, a map error, or a stale or duplicate line
 *   yarn gates:check --base <ref>        # also exit 1 on a line <ref>'s list lacks, for a gate <ref> compares
 *   yarn gates:check --update-excluded   # rewrite excluded.txt from the current findings
 */
import { execFile } from "child_process";
import fs from "fs/promises";
import { createRequire } from "module";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { promisify } from "util";

import {
  addedLines,
  duplicateLines,
  gitEnv,
  parseExcluded,
  readExcludedAt,
} from "../../quality-shared/scripts/exclude-list.mjs";
import { lintGates, readGates as readGateFiles } from "./lint-gates.mjs";

export const MAP_PATH = ".claude/skills/quality-gates/settled-by.json";
export const LIST_PATH = ".claude/skills/quality-gates/excluded.txt";
const CHECKS_DIR = ".claude/skills/quality-gates/checks";
// The README's scale: a lighter gate's break is "acceptable, noted" or a suggestion
const FAILING_WEIGHT = 0.6;
// A base branch from before the shared list still holds these; read until it reaches master, then removed
const OLD_LISTS = {
  "specs/scenario-has-test":
    ".claude/skills/quality-spec-coverage/excluded.txt",
};
const GATES_DIR = ".agents/gates";
const NOT_GATES = new Set(["README.md", "INDEX.md"]);
const CODE_FILE = /\.(?:ts|tsx|mts|js|jsx|mjs)$/;
const SKIPPED_DIRS = new Set(["node_modules", "build"]);

const walk = async (dir, pick) => {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  const found = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name))
        found.push(...(await walk(full, pick)));
    } else if (pick(full)) {
      found.push(full);
    }
  }
  return found;
};

const weightOf = (text) =>
  Number(/^weight:\s*"?([\d.]+)"?\s*$/m.exec(text)?.[1]);

const readGates = async (root) => {
  const dir = path.join(root, GATES_DIR);
  const files = await walk(
    dir,
    (f) => f.endsWith(".md") && !NOT_GATES.has(path.relative(dir, f))
  );
  const gates = new Map();
  for (const file of files) {
    const id = path.relative(dir, file).split(path.sep).join("/").slice(0, -3);
    gates.set(id, weightOf(await fs.readFile(file, "utf8")));
  }
  return gates;
};

const SEVERITY_ON = new Set([1, 2, "warn", "error"]);

/** Whether `yarn lint`'s configuration turns `ruleId` on for any file it lints; the folders come from the lint script */
export const eslintRuleIsOn = async (root, ruleId) => {
  const clientDir = path.join(root, "client-v2");
  const pkg = JSON.parse(
    await fs.readFile(path.join(clientDir, "package.json"), "utf8")
  );
  const { ESLint } = createRequire(path.join(clientDir, "package.json"))(
    "eslint"
  );
  const eslint = new ESLint({ cwd: clientDir });
  const dirs = [];
  for (const token of pkg.scripts.lint.split(/\s+/)) {
    const stat = await fs
      .stat(path.join(clientDir, token))
      .catch(() => undefined);
    if (stat?.isDirectory()) dirs.push(path.join(clientDir, token));
  }
  for (const dir of dirs) {
    for (const file of await walk(dir, (f) => CODE_FILE.test(f))) {
      if (await eslint.isPathIgnored(file)) continue;
      const setting = (await eslint.calculateConfigForFile(file))?.rules?.[
        ruleId
      ];
      const severity = Array.isArray(setting) ? setting[0] : setting;
      if (SEVERITY_ON.has(severity)) return true;
    }
  }
  return false;
};

const KINDS = ["check", "eslint", "judgement"];
const kindOf = (entry) => KINDS.filter((k) => entry?.[k] !== undefined);

const settledBy = (entry) => {
  if (entry.eslint) return `settled by yarn lint (${entry.eslint})`;
  if (entry.check) return `settled by the ${entry.check} check`;
  const partly = entry.partly
    ? `, partly settled by yarn lint (${entry.partly})`
    : "";
  return `left to gates-review${partly}`;
};

const section = (heading, lines) =>
  lines.length ? [heading, ...lines.map((l) => `  ${l}`), ""] : [];

const lineOf = (f) => `${f.gate}: ${f.key}`;
const gateOfLine = (line) => line.slice(0, line.indexOf(": "));

const git = (root, ...args) =>
  promisify(execFile)("git", args, {
    cwd: root,
    env: gitEnv(),
    maxBuffer: 16 << 20,
  });

// `ls-tree` prints nothing for a missing path and fails on a bad ref, so a typo in the ref is not read as "no map"
const readMapAt = async (root, ref) => {
  const { stdout } = await git(
    root,
    "ls-tree",
    "--full-tree",
    "--name-only",
    ref,
    "--",
    MAP_PATH
  );
  if (!stdout.trim()) return {};
  return JSON.parse((await git(root, "show", `${ref}:${MAP_PATH}`)).stdout);
};

const runChecks = async (root, map, base) => {
  const names = [
    ...new Set(Object.values(map).flatMap((e) => (e.check ? [e.check] : []))),
  ];
  const findings = [];
  const allowed = new Set();
  for (const name of names) {
    const check = await import(
      pathToFileURL(path.join(root, CHECKS_DIR, `${name}.mjs`)).href
    );
    findings.push(...(await check.run({ root, base })));
    if (base && check.allowAdded) {
      for (const line of await check.allowAdded({ root, base })) {
        allowed.add(line);
      }
    }
  }
  return { findings, allowed };
};

const LIST_HEADER = `# Findings the code has, one \`<gate id>: <key>\` per line; \`yarn gates:check\` prints each one's fix.
# The list only shrinks: a new finding is fixed in the PR that adds it, not listed here.
# Remove a line once its finding is fixed; \`make quality-gates-update\` rewrites the list.
`;

const findingLines = (finding, warn) => {
  const label = finding.key ?? finding.where;
  const place = finding.key && finding.where ? `    (${finding.where})` : "";
  return [
    `  ${warn ? "warning: " : ""}${label}${place}`,
    `    ${finding.message}`,
  ];
};

export const runWith = (ruleIsOn) => async (root, args) => {
  const gates = await readGates(root);
  const map = JSON.parse(await fs.readFile(path.join(root, MAP_PATH), "utf8"));
  const baseAt = args.indexOf("--base");
  const base = baseAt === -1 ? undefined : args[baseAt + 1];
  if (baseAt !== -1 && !base) {
    return { code: 2, output: "gates:check: --base needs a ref" };
  }
  const { findings, allowed } = await runChecks(root, map, base);
  const keyed = findings.filter((f) => f.key !== undefined);

  if (args.includes("--update-excluded")) {
    const lines = [...new Set(keyed.map(lineOf))].sort();
    await fs.writeFile(
      path.join(root, LIST_PATH),
      `${LIST_HEADER}${lines.map((l) => `${l}\n`).join("")}`
    );
    return {
      code: 0,
      output: `gates:check: wrote ${lines.length} lines to ${LIST_PATH}`,
    };
  }

  let listed = [];
  try {
    listed = parseExcluded(
      await fs.readFile(path.join(root, LIST_PATH), "utf8")
    );
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const listedSet = new Set(listed);
  const found = new Set(keyed.map(lineOf));
  const unlisted = findings.filter(
    (f) => f.key === undefined || !listedSet.has(lineOf(f))
  );
  const stale = [...listedSet].filter((l) => !found.has(l));
  const duplicate = duplicateLines(listed);
  let added = [];
  if (base) {
    const compared = new Set(Object.keys(await readMapAt(root, base)));
    const baseList = (await readExcludedAt(root, base, LIST_PATH)) ?? [];
    for (const [gate, oldPath] of Object.entries(OLD_LISTS)) {
      const old = await readExcludedAt(root, base, oldPath);
      if (old === undefined) continue;
      compared.add(gate);
      baseList.push(...old.map((key) => `${gate}: ${key}`));
    }
    added = addedLines(baseList, listed, allowed).filter((l) =>
      compared.has(gateOfLine(l))
    );
  }
  const foreign = findings
    .filter((f) => !map[f.gate]?.check)
    .map((f) => `${f.gate}: ${f.key ?? f.where}`);

  // A weight the scale lacks reads as NaN, which would turn a failing gate's findings into warnings
  const malformedFiles = lintGates(
    await readGateFiles(path.join(root, GATES_DIR))
  );
  const unmapped = [...gates.keys()].filter((id) => !(id in map)).sort();
  const noGate = Object.keys(map)
    .filter((id) => !gates.has(id))
    .sort();
  const malformed = Object.entries(map)
    .filter(([, entry]) => kindOf(entry).length !== 1)
    .map(([id]) => id);
  const rulesOff = [];
  for (const [id, entry] of Object.entries(map)) {
    if (
      gates.has(id) &&
      entry.eslint &&
      !(await ruleIsOn(root, entry.eslint))
    ) {
      rulesOff.push(`${id}: ${entry.eslint}`);
    }
  }

  const failing = (id) => gates.get(id) >= FAILING_WEIGHT;
  const blocks = [...gates.entries()]
    .filter(([id]) => id in map && !malformed.includes(id))
    .sort(([a, wa], [b, wb]) => wb - wa || a.localeCompare(b))
    .flatMap(([id, weight]) => [
      `${id} (weight ${weight}) ${settledBy(map[id])}`,
      ...unlisted
        .filter((f) => f.gate === id)
        .flatMap((f) => findingLines(f, !failing(id))),
    ]);
  const counts = [...gates.keys()]
    .map((id) => [id, findings.filter((f) => f.gate === id).length])
    .filter(([, n]) => n > 0)
    .map(([id, n]) => `${n} ${id}`);

  const lines = [
    ...blocks,
    "",
    ...section(
      `Lines in excluded.txt that ${base}'s list lacks (the list only shrinks: fix the finding, do not list it):`,
      added
    ),
    ...section(
      "Lines in excluded.txt that name no current finding (remove the line):",
      stale
    ),
    ...section(
      "Lines in excluded.txt that appear more than once (remove the copies):",
      duplicate
    ),
    ...section(
      "Findings of a gate the map does not settle by their check (map the gate to the check, or stop returning the finding):",
      foreign
    ),
    ...section(
      `Gate files the gates linter rejects (fix the file; for ${GATES_DIR}/INDEX.md run node .claude/skills/quality-gates/scripts/lint-gates.mjs --write-index ${GATES_DIR}):`,
      malformedFiles
    ),
    ...section(
      "Gates the map does not name (add each to settled-by.json: a check, an ESLint rule, or judgement):",
      unmapped
    ),
    ...section(
      "Map entries that name no gate file (remove the entry, or restore the gate):",
      noGate
    ),
    ...section(
      "Map entries without exactly one of check, eslint, or judgement (keep one):",
      malformed
    ),
    ...section(
      "Map entries whose ESLint rule no linted file turns on (fix the rule id, or turn the rule on):",
      rulesOff
    ),
    `${findings.length} findings (${counts.join(", ") || "none"}), ${
      listed.length
    } lines on the exclude list`,
  ];
  const failed =
    malformedFiles.length +
      unmapped.length +
      noGate.length +
      malformed.length +
      rulesOff.length +
      stale.length +
      duplicate.length +
      added.length +
      foreign.length +
      unlisted.filter((f) => failing(f.gate)).length >
    0;
  return { code: failed ? 1 : 0, output: lines.join("\n").trimEnd() };
};

export const run = runWith(eslintRuleIsOn);

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  // <root>/.claude/skills/quality-gates/scripts
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../.."
  );
  const { code, output } = await run(root, process.argv.slice(2));
  console.log(output);
  process.exitCode = code;
}
