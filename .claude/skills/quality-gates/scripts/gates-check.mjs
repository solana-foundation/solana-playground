/** `yarn gates:check`: runs each check the bindings of `quality.config.json` name, by the `quality-gates` spec. */
import fs from "fs/promises";
import { createRequire } from "module";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

import {
  CONFIG_FILE,
  readConfig,
  readConfigAt,
  rootAbove,
} from "../../quality-shared/scripts/config.mjs";
import { readAt } from "../../quality-shared/scripts/git.mjs";
import { kindId, readBindings } from "./bindings.mjs";
import {
  addedLines,
  duplicateLines,
  formatLine,
  parseExcluded,
  parseLine,
} from "./exclude-list.mjs";
import {
  FLAGS as LINT_FLAGS,
  idOf,
  INDEX,
  isGate,
  lintGates,
  readGates as readGateFiles,
  readRule,
  SCRIPT as LINT_GATES,
  settledBy,
  splitGate,
} from "./lint-gates.mjs";

// The README's scale: a 0.2 or 0.4 break is worth fixing, here or in a follow-up pull request, and never blocks the merge
const FAILING_WEIGHT = 0.6;
// Base branches from before quality.config.json hold these paths; gates-engine task 4.1 removes them
export const OLD_LISTS = [
  {
    check: "scenario-coverage",
    kind: "untested-scenario",
    path: ".claude/skills/quality-spec-coverage/excluded.txt",
  },
];
export const OLD_MAP_PATH = ".claude/skills/quality-gates/settled-by.json";
const EMPTY_MAP = "{}";

const ENCODING = "utf8";
const PACKAGE_JSON = "package.json";
const ESLINT = "eslint";
const CHECK_EXT = ".mjs";
const FLAGS = { base: "--base", updateExcluded: "--update-excluded" };
const CODE_FILE = /\.(?:ts|tsx|mts|js|jsx|mjs)$/;
const SKIPPED_DIRS = new Set(["node_modules", "build"]);
const SEVERITY_ON = new Set([1, 2, "warn", "error"]);
const SELF = path.basename(fileURLToPath(import.meta.url));
const INDENT = "  ";
const LIST_SEPARATOR = ", ";

// The report's own text: each section heading names the fix of what it lists
export const REPORT = {
  listHeader: `# Findings the code has, one \`<gate id>: <key>\` per line; \`${SELF}\` prints each one's fix.
# The list only shrinks: a new finding is fixed in the PR that adds it, not listed here.
# Remove a line once its finding is fixed; \`${SELF} ${FLAGS.updateExcluded}\` rewrites the list.
`,
  baseNeedsRef: `gates:check: ${FLAGS.base} needs a ref`,
  wrote: (count, listPath) =>
    `gates:check: wrote ${count} lines to ${listPath}`,
  notWritten: (listPath) =>
    `gates:check: left ${listPath} unchanged; fix the errors above, then run ${FLAGS.updateExcluded} again`,
  gateHeading: (id, weight, settled) => `${id} (weight ${weight}) ${settled}`,
  rule: (rule) => `${INDENT}Rule: ${rule}`,
  fix: (fix) => `${INDENT}Fix: ${fix}`,
  finding: (warn, label, place) =>
    `${INDENT}${warn ? "warning: " : ""}${label}${
      place ? `    (${place})` : ""
    }`,
  ruleOff: (gate, rule) => `${gate}: ${rule}`,
  listEntry: (list, entry) => `${list}: ${entry}`,
  count: (n, id) => `${n} ${id}`,
  summary: (findings, counts, listed) =>
    `${findings} findings (${
      counts.join(LIST_SEPARATOR) || "none"
    }), ${listed} lines on the exclude list`,
  sections: {
    added: (listPath, base) =>
      `Lines in ${listPath} that ${base}'s list lacks (the list only shrinks: fix the finding, do not list it):`,
    grown: (base) =>
      `Entries of the shrink-only lists of ${CONFIG_FILE} that ${base}'s copy lacks, as <list>: <entry> (the list only shrinks: fix the code, do not list it):`,
    stale: (listPath) =>
      `Lines in ${listPath} that name no current finding (remove the line):`,
    duplicate: (listPath) =>
      `Lines in ${listPath} that appear more than once (remove the copies):`,
    unbound: `Finding kinds no binding of ${CONFIG_FILE} names, as <check>: <kind> (bind each kind to one gate):`,
    kindTwice: `Finding kinds two bindings of ${CONFIG_FILE} name (keep the kind in one gate's binding):`,
    malformedFiles: (gatesDir, lintGates) =>
      `Gate files the gates linter rejects (fix the file; for ${gatesDir}/${INDEX} run node ${lintGates} ${LINT_FLAGS.writeIndex} ${gatesDir}):`,
    noFix: `Gates a check settles whose file has no Fix: line (add one, naming no tool or path):`,
    noGate: `Bindings of ${CONFIG_FILE} that name no gate file (remove the binding, or restore the gate):`,
    twiceInFull: `Gates two bindings of ${CONFIG_FILE} settle in full (keep one, or mark the others "partly"):`,
    heavyUnbound: `Gates of weight 1.0 no binding of ${CONFIG_FILE} settles in full (bind a check or an ESLint rule that settles all of the gate):`,
    malformed: `Bindings of ${CONFIG_FILE} without a gate and exactly one of check, with its kinds, or eslint (fix the binding):`,
    rulesOff: `Bindings of ${CONFIG_FILE} whose ESLint rule no linted file turns on (fix the rule id, or turn the rule on):`,
  },
};

const checkedGatesAt = async (root, ref) => {
  const config = await readConfigAt(root, ref);
  if (config) return readBindings(config, new Map()).checkedGates();
  const map = JSON.parse((await readAt(root, ref, OLD_MAP_PATH)) ?? EMPTY_MAP);
  return new Set(
    Object.entries(map)
      .filter(([, entry]) => entry.check)
      .map(([gate]) => gate)
  );
};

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

// The linter's parser, so a weight the linter accepts is the weight that decides failing
const weightsOf = (files) =>
  new Map(
    Object.entries(files)
      .filter(([file]) => isGate(file))
      .map(([file, text]) => [
        idOf(file),
        Number(splitGate(text).fields.weight),
      ])
  );

/** Whether `yarn lint`'s configuration turns `ruleId` on for any file it lints; the folders come from the lint script */
const eslintRuleIsOn = async (clientDir, ruleId) => {
  const pkg = JSON.parse(
    await fs.readFile(path.join(clientDir, PACKAGE_JSON), ENCODING)
  );
  const { ESLint } = createRequire(path.join(clientDir, PACKAGE_JSON))(ESLINT);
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

const section = (heading, lines) =>
  lines.length ? [heading, ...lines.map((l) => `${INDENT}${l}`), ""] : [];

const readListAt = async (root, ref, listPath) => {
  const text = await readAt(root, ref, listPath);
  return text === undefined ? undefined : parseExcluded(text);
};

const readJsonList = async (file) => {
  try {
    return JSON.parse(await fs.readFile(file, ENCODING));
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
};

// The base's declarations count too, so a PR cannot drop a list from the configuration to grow it
const grownEntries = async (root, base, layout) => {
  const baseLayout = (await readConfigAt(root, base))?.layout;
  const lists = new Set([
    ...(layout.shrinkOnly ?? []),
    ...(baseLayout?.shrinkOnly ?? []),
  ]);
  const grown = [];
  for (const list of [...lists].sort()) {
    const baseText = await readAt(root, base, list);
    if (baseText === undefined) continue;
    const had = new Set(JSON.parse(baseText));
    for (const entry of await readJsonList(path.join(root, list))) {
      if (!had.has(entry)) grown.push(REPORT.listEntry(list, entry));
    }
  }
  return grown;
};

// A check reports kinds, so the engine alone knows which gate a finding breaks
const runChecks = async (root, config, bindings, base) => {
  const findings = [];
  const unbound = new Set();
  const allowed = new Set();
  for (const name of bindings.checks) {
    const check = await import(
      pathToFileURL(path.join(root, config.layout.checks, name + CHECK_EXT))
        .href
    );
    const gated = (found) => {
      const gate = bindings.gateOf(name, found.kind);
      if (gate === undefined) unbound.add(kindId(name, found.kind));
      return { ...found, gate };
    };
    findings.push(...(await check.run({ root, base, config })).map(gated));
    if (base && check.allowAdded) {
      for (const pair of await check.allowAdded({ root, base, config })) {
        const { gate, key } = gated(pair);
        if (gate !== undefined) allowed.add(formatLine({ gate, key }));
      }
    }
  }
  return {
    findings: findings.filter((f) => f.gate !== undefined),
    unbound: [...unbound].sort(),
    allowed,
  };
};

const findingLine = (finding, warn) =>
  REPORT.finding(
    warn,
    finding.key ?? finding.where,
    finding.key && finding.where ? finding.where : undefined
  );

// The gate file owns the why and the fix, so a check reports only where a finding is
const blockOf = (heading, { rule, fix }, lines) =>
  lines.length
    ? [heading, REPORT.rule(rule), ...(fix ? [REPORT.fix(fix)] : []), ...lines]
    : [heading];

export const runWith = (ruleIsOn) => async (root, args) => {
  const config = await readConfig(root);
  const { layout } = config;
  const gatesDir = layout.gates;
  const listPath = layout.excludeList;
  const gateFiles = await readGateFiles(path.join(root, gatesDir));
  const gates = weightsOf(gateFiles);
  const bindings = readBindings(config, gates);
  const baseAt = args.indexOf(FLAGS.base);
  const base = baseAt === -1 ? undefined : args[baseAt + 1];
  if (baseAt !== -1 && !base) {
    return { code: 2, output: REPORT.baseNeedsRef };
  }
  const { findings, unbound, allowed } = await runChecks(
    root,
    config,
    bindings,
    base
  );
  const keyed = findings.filter((f) => f.key !== undefined);
  const { sections } = REPORT;
  const { errors } = bindings;
  const bindingSections = {
    unbound: [sections.unbound, unbound],
    kindTwice: [sections.kindTwice, errors.kindTwice],
    noGate: [sections.noGate, errors.noGate],
    twiceInFull: [sections.twiceInFull, errors.twiceInFull],
    heavyUnbound: [sections.heavyUnbound, errors.heavyUnbound],
    malformed: [sections.malformed, errors.malformed],
  };

  if (args.includes(FLAGS.updateExcluded)) {
    // A finding with no gate has no line yet, so writing now would drop its exclusion
    const refused = Object.values(bindingSections).flatMap(([heading, items]) =>
      section(heading, items)
    );
    if (refused.length) {
      return {
        code: 1,
        output: [...refused, REPORT.notWritten(listPath)].join("\n"),
      };
    }
    const lines = [...new Set(keyed.map(formatLine))].sort();
    await fs.writeFile(
      path.join(root, listPath),
      REPORT.listHeader + lines.map((l) => l + "\n").join("")
    );
    return { code: 0, output: REPORT.wrote(lines.length, listPath) };
  }

  let listed = [];
  try {
    listed = parseExcluded(
      await fs.readFile(path.join(root, listPath), ENCODING)
    );
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const listedSet = new Set(listed);
  const found = new Set(keyed.map(formatLine));
  const unlisted = findings.filter(
    (f) => f.key === undefined || !listedSet.has(formatLine(f))
  );
  const stale = [...listedSet].filter((l) => !found.has(l));
  const duplicate = duplicateLines(listed);
  let added = [];
  let grown = [];
  if (base) {
    grown = await grownEntries(root, base, layout);
    const compared = await checkedGatesAt(root, base);
    const baseList = (await readListAt(root, base, listPath)) ?? [];
    for (const old of OLD_LISTS) {
      const gate = bindings.gateOf(old.check, old.kind);
      const keys = await readListAt(root, base, old.path);
      if (gate === undefined || keys === undefined) continue;
      compared.add(gate);
      baseList.push(...keys.map((key) => formatLine({ gate, key })));
    }
    added = addedLines(baseList, listed, allowed).filter((l) =>
      compared.has(parseLine(l).gate)
    );
  }

  // A weight the scale lacks reads as NaN, which would turn a failing gate's findings into warnings
  const malformedFiles = lintGates(config.bindings ?? [], gateFiles);
  const rulesOff = [];
  for (const b of bindings.eslint) {
    if (
      gates.has(b.gate) &&
      !(await ruleIsOn(path.join(root, layout.client), b.eslint))
    ) {
      rulesOff.push(REPORT.ruleOff(b.gate, b.eslint));
    }
  }

  const rules = new Map(
    Object.entries(gateFiles)
      .filter(([file]) => isGate(file))
      .map(([file, text]) => [idOf(file), readRule(text)])
  );
  const noFix = [...bindings.checkedGates()]
    .filter((id) => gates.has(id) && !rules.get(id).fix)
    .sort();

  // A keyless finding is a list or register error no line can excuse, so its gate's weight does not soften it
  const blocking = (f) =>
    f.key === undefined || gates.get(f.gate) >= FAILING_WEIGHT;
  const blocks = [...gates.entries()]
    .sort(([a, wa], [b, wb]) => wb - wa || a.localeCompare(b))
    .flatMap(([id, weight]) =>
      blockOf(
        REPORT.gateHeading(id, weight, settledBy(bindings.of(id))),
        rules.get(id),
        unlisted
          .filter((f) => f.gate === id)
          .map((f) => findingLine(f, !blocking(f)))
      )
    );
  const counts = [...gates.keys()]
    .map((id) => [id, findings.filter((f) => f.gate === id).length])
    .filter(([, n]) => n > 0)
    .map(([id, n]) => REPORT.count(n, id));

  const errorSections = [
    [sections.added(listPath, base), added],
    [sections.grown(base), grown],
    [sections.stale(listPath), stale],
    [sections.duplicate(listPath), duplicate],
    bindingSections.unbound,
    bindingSections.kindTwice,
    [
      sections.malformedFiles(gatesDir, path.relative(root, LINT_GATES)),
      malformedFiles,
    ],
    [sections.noFix, noFix],
    bindingSections.noGate,
    bindingSections.twiceInFull,
    bindingSections.heavyUnbound,
    bindingSections.malformed,
    [sections.rulesOff, rulesOff],
  ];
  const lines = [
    ...blocks,
    "",
    ...errorSections.flatMap(([heading, items]) => section(heading, items)),
    REPORT.summary(findings.length, counts, listed.length),
  ];
  const failed =
    errorSections.some(([, items]) => items.length > 0) ||
    unlisted.some(blocking);
  return { code: failed ? 1 : 0, output: lines.join("\n").trimEnd() };
};

export const run = runWith(eslintRuleIsOn);

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const root = await rootAbove(path.dirname(fileURLToPath(import.meta.url)));
  const { code, output } = await run(root, process.argv.slice(2));
  console.log(output);
  process.exitCode = code;
}
