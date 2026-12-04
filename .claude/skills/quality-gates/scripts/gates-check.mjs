/** `yarn gates:check`: runs each check the bindings of `quality.config.json` name, by the `quality-gates` spec. */
import fs from "fs/promises";
import { createRequire } from "module";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

import {
  CONFIG_FILE,
  parseJson,
  readConfig,
  readConfigAt,
  rootAbove,
} from "../../quality-shared/scripts/config.mjs";
import { mergeBase, readAt } from "../../quality-shared/scripts/git.mjs";
import { walk } from "../../quality-shared/scripts/walk.mjs";
import { kindId, readBindings } from "./bindings.mjs";
import {
  duplicateLines,
  formatLine,
  parseExcluded,
  parseLine,
} from "./exclude-list.mjs";
import {
  FAILING_WEIGHT,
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

const EMPTY_MAP = "{}";
const ENCODING = "utf8";
const PACKAGE_JSON = "package.json";
const ESLINT = "eslint";
const CHECK_EXT = ".mjs";
const FLAGS = { base: "--base", updateExcluded: "--update-excluded" };
const CODE_FILE = /\.(?:ts|tsx|mts|js|jsx|mjs)$/;
const SEVERITY_ON = new Set([1, 2, "warn", "error"]);
const SELF = path.basename(fileURLToPath(import.meta.url));
const INDENT = "  ";
const LIST_SEPARATOR = ", ";
const ENTRY_SEPARATOR = "\n";

// The report's own text: each section heading names the fix of what it lists
export const REPORT = {
  listHeader: `# Findings the code has, one \`<gate id>: <key>\` per line; \`${SELF}\` prints each one's fix.
# The list only shrinks: a new finding is fixed in the PR that adds it, not listed here.
# Remove a line once its finding is fixed; \`${SELF} ${FLAGS.updateExcluded}\` rewrites the list.
`,
  baseNeedsRef: `gates:check: ${FLAGS.base} needs a ref`,
  unknownArgument: (arg) =>
    `gates:check: unknown argument ${arg}; usage: [${FLAGS.base} <ref>] [${FLAGS.updateExcluded}], where ${FLAGS.base} compares with the merge base of <ref> and HEAD`,
  wrote: (count, listPath) =>
    `gates:check: wrote ${count} lines to ${listPath}`,
  notWritten: (listPath) =>
    `gates:check: left ${listPath} unchanged; fix the errors above, then run ${FLAGS.updateExcluded} again`,
  badFinding: (check, found) =>
    `gates:check: the ${check} check returned ${JSON.stringify(
      found
    )}; a finding needs a string kind and a string key or where`,
  sharedLine: (line, kinds) =>
    `gates:check: two kinds (${kinds.join(
      LIST_SEPARATOR
    )}) report the line ${line}; a gate's keys must differ across its kinds`,
  notStrings: (file, ref) =>
    `${file} at ${
      ref ?? "working tree"
    }: a shrink-only list must be a JSON array of strings`,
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
      `Lines in ${listPath} that its copy at the merge base with ${base} lacks (the list only shrinks: fix the finding, do not list it):`,
    grown: (base) =>
      `Entries of the shrink-only lists of ${CONFIG_FILE} that their copy at the merge base with ${base} lacks, as <list>: <entry> (the list only shrinks: fix the code, do not list it):`,
    stale: (listPath) =>
      `Lines in ${listPath} that name no current finding (remove the line):`,
    duplicate: (listPath) =>
      `Lines in ${listPath} that appear more than once (remove the copies):`,
    malformedLines: (listPath) =>
      `Lines in ${listPath} that are no \`<gate id>: <key>\` (fix or remove the line):`,
    unbound: `Finding kinds a check exports or returns that no binding of ${CONFIG_FILE} names, as <check>: <kind> (bind each kind to one gate):`,
    unexported: `Finding kinds bindings of ${CONFIG_FILE} name that their check's KINDS lacks, as <check>: <kind> (correct the kind, or bind one the check exports):`,
    kindTwice: `Finding kinds two bindings of ${CONFIG_FILE} name (keep the kind in one gate's binding):`,
    malformedFiles: (gatesDir, lintGates) =>
      `Gate files the gates linter rejects (fix the file; for ${gatesDir}/${INDEX} run node ${lintGates} ${LINT_FLAGS.writeIndex} ${gatesDir}):`,
    noFix: `Gates a check settles whose file has no Fix: line (add one, naming no tool or path):`,
    noGate: `Bindings of ${CONFIG_FILE} that name no gate file (remove the binding, or restore the gate):`,
    twiceInFull: `Gates two bindings of ${CONFIG_FILE} settle in full (keep one, or mark the others "partly"):`,
    heavyUnbound: `Gates of weight 1.0 no binding of ${CONFIG_FILE} settles in full (bind a check or an ESLint rule that settles all of the gate):`,
    malformed: `Bindings of ${CONFIG_FILE} that lack a gate, a boolean "partly" when given, or exactly one of a check with distinct kinds and an ESLint rule id (fix the binding):`,
    rulesOff: `Bindings of ${CONFIG_FILE} whose ESLint rule no linted file turns on (fix the rule id, or turn the rule on):`,
  },
};

/** `{ base, update }` from the command line, or `{ error }` with the usage error */
const parseArgs = (args) => {
  const parsed = { base: undefined, update: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === FLAGS.updateExcluded) {
      parsed.update = true;
    } else if (args[i] === FLAGS.base) {
      parsed.base = args[++i];
      if (!parsed.base) return { error: REPORT.baseNeedsRef };
    } else {
      return { error: REPORT.unknownArgument(args[i]) };
    }
  }
  return parsed;
};

const entryOf = (id, key) => `${id}${ENTRY_SEPARATOR}${key}`;

/** The kinds the merge base compares, and its listed findings as kind and key entries */
const baseView = async (root, base, layout, bindings) => {
  const config = await readConfigAt(root, base);
  let compared;
  let kindIdsOf;
  if (config) {
    const atBase = readBindings(config, new Map());
    compared = atBase.kindIds();
    kindIdsOf = atBase.kindIdsOf;
  } else {
    // The map names gates only, so the head's bindings supply their kinds
    const mapPath = layout.legacy?.map;
    const text = mapPath && (await readAt(root, base, mapPath));
    const map = parseJson(text ?? EMPTY_MAP, mapPath, base);
    const mapped = new Set(
      Object.entries(map)
        .filter(([, entry]) => entry.check)
        .map(([gate]) => gate)
    );
    kindIdsOf = (gate) => (mapped.has(gate) ? bindings.kindIdsOf(gate) : []);
    compared = new Set([...mapped].flatMap(kindIdsOf));
  }
  const entries = new Set();
  for (const line of (await readListAt(root, base, layout.excludeList)) ?? []) {
    const parsed = parseLine(line);
    if (!parsed) continue;
    for (const id of kindIdsOf(parsed.gate)) {
      entries.add(entryOf(id, parsed.key));
    }
  }
  for (const old of layout.legacy?.lists ?? []) {
    const keys = await readListAt(root, base, old.path);
    if (keys === undefined) continue;
    const id = kindId(old.check, old.kind);
    compared.add(id);
    for (const key of keys) entries.add(entryOf(id, key));
  }
  return { compared, entries };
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
  const pkgPath = path.join(clientDir, PACKAGE_JSON);
  const pkg = parseJson(await fs.readFile(pkgPath, ENCODING), pkgPath);
  const { ESLint } = createRequire(pkgPath)(ESLINT);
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

const asStrings = (value, file, ref) => {
  if (!Array.isArray(value) || !value.every((e) => typeof e === "string")) {
    throw new Error(REPORT.notStrings(file, ref));
  }
  return value;
};

const readJsonList = async (root, file) => {
  let text;
  try {
    text = await fs.readFile(path.join(root, file), ENCODING);
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  return asStrings(parseJson(text, file), file);
};

// The base's declarations count too, so a PR cannot drop a list from the configuration to grow it
const grownEntries = async (root, base, layout) => {
  const baseLayout = (await readConfigAt(root, base))?.layout;
  const lists = new Set([
    ...layout.shrinkOnly,
    ...(baseLayout?.shrinkOnly ?? []),
  ]);
  const grown = [];
  for (const list of [...lists].sort()) {
    const baseText = await readAt(root, base, list);
    if (baseText === undefined) continue;
    const had = new Set(asStrings(parseJson(baseText, list, base), list, base));
    for (const entry of await readJsonList(root, list)) {
      if (!had.has(entry)) grown.push(REPORT.listEntry(list, entry));
    }
  }
  return grown;
};

const isFinding = (found) =>
  typeof found?.kind === "string" &&
  (typeof found.key === "string" || typeof found.where === "string") &&
  (found.key === undefined || typeof found.key === "string");

// A check reports kinds, so the engine alone knows which gate a finding breaks
const runChecks = async (root, config, bindings, base) => {
  const findings = [];
  const unbound = new Set();
  const unexported = [];
  const allowed = new Set();
  for (const name of bindings.checks) {
    const check = await import(
      pathToFileURL(path.join(root, config.layout.checks, name + CHECK_EXT))
        .href
    );
    const exported = new Set(Object.values(check.KINDS ?? {}));
    for (const kind of bindings.kindsOf(name)) {
      if (!exported.has(kind)) unexported.push(kindId(name, kind));
    }
    for (const kind of exported) {
      if (bindings.gateOf(name, kind) === undefined) {
        unbound.add(kindId(name, kind));
      }
    }
    const gated = (found) => {
      if (!isFinding(found)) throw new Error(REPORT.badFinding(name, found));
      const gate = bindings.gateOf(name, found.kind);
      if (gate === undefined) unbound.add(kindId(name, found.kind));
      return { ...found, key: found.key?.trim(), check: name, gate };
    };
    findings.push(...(await check.run({ root, base, config })).map(gated));
    if (base && check.allowAdded) {
      for (const pair of await check.allowAdded({ root, base, config })) {
        const { gate, key } = gated(pair);
        if (gate !== undefined) allowed.add(formatLine({ gate, key }));
      }
    }
  }
  const kindsByLine = new Map();
  for (const f of findings) {
    if (f.gate === undefined || f.key === undefined) continue;
    const line = formatLine(f);
    const kinds = kindsByLine.get(line) ?? new Set();
    kinds.add(kindId(f.check, f.kind));
    kindsByLine.set(line, kinds);
    if (kinds.size > 1) throw new Error(REPORT.sharedLine(line, [...kinds]));
  }
  return {
    findings: findings.filter((f) => f.gate !== undefined),
    unbound: [...unbound].sort(),
    unexported: unexported.sort(),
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
  const parsed = parseArgs(args);
  if (parsed.error) return { code: 2, output: parsed.error };
  const config = await readConfig(root);
  const { layout } = config;
  const gatesDir = layout.gates;
  const listPath = layout.excludeList;
  const gateFiles = await readGateFiles(path.join(root, gatesDir));
  const gates = weightsOf(gateFiles);
  const bindings = readBindings(config, gates);
  // A base branch that moved on after HEAD branched would otherwise count its own edits as this branch's
  const base =
    parsed.base === undefined ? undefined : await mergeBase(root, parsed.base);
  const { findings, unbound, unexported, allowed } = await runChecks(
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
    unexported: [sections.unexported, unexported],
    kindTwice: [sections.kindTwice, errors.kindTwice],
    noGate: [sections.noGate, errors.noGate],
    twiceInFull: [sections.twiceInFull, errors.twiceInFull],
    heavyUnbound: [sections.heavyUnbound, errors.heavyUnbound],
    malformed: [sections.malformed, errors.malformed],
  };

  if (parsed.update) {
    // A binding error may leave a finding without its gate, so the list is written only from clean bindings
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
  const malformedLines = listed.filter((l) => parseLine(l) === undefined);
  const listedSet = new Set(listed);
  const byLine = new Map(keyed.map((f) => [formatLine(f), f]));
  const unlisted = findings.filter(
    (f) => f.key === undefined || !listedSet.has(formatLine(f))
  );
  const stale = [...listedSet].filter(
    (l) => !byLine.has(l) && parseLine(l) !== undefined
  );
  const duplicate = duplicateLines(listed);
  let added = [];
  let grown = [];
  if (base) {
    grown = await grownEntries(root, base, layout);
    const { compared, entries } = await baseView(root, base, layout, bindings);
    // A line naming no finding is stale, which its own section reports
    added = [...listedSet].filter((l) => {
      const f = byLine.get(l);
      if (!f || allowed.has(l)) return false;
      const id = kindId(f.check, f.kind);
      return compared.has(id) && !entries.has(entryOf(id, f.key));
    });
  }

  // A weight the scale lacks reads as NaN, which would turn a failing gate's findings into warnings
  const malformedFiles = lintGates(config.bindings, gateFiles);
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
    [sections.added(listPath, parsed.base), added],
    [sections.grown(parsed.base), grown],
    [sections.stale(listPath), stale],
    [sections.duplicate(listPath), duplicate],
    [sections.malformedLines(listPath), malformedLines],
    bindingSections.unbound,
    bindingSections.unexported,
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
  (code === 2 ? console.error : console.log)(output);
  process.exitCode = code;
}
