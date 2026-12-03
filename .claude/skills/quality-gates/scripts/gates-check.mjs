/** `yarn gates:check`: runs each check the bindings of `quality.config.json` name, by the `quality-gates` spec. */
import fs from "fs/promises";
import { createRequire } from "module";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

import { readAt } from "../../quality-shared/scripts/git.mjs";
import {
  CONFIG_FILE,
  readBindings,
  readConfig,
  readConfigAt,
} from "./config.mjs";
import {
  addedLines,
  duplicateLines,
  formatLine,
  parseExcluded,
  parseLine,
} from "./exclude-list.mjs";
import {
  idOf,
  isGate,
  lintGates,
  readGates as readGateFiles,
  readRule,
  settledBy,
  splitGate,
} from "./lint-gates.mjs";

export { CONFIG_FILE };
const LINT_GATES = fileURLToPath(new URL("./lint-gates.mjs", import.meta.url));
// The README's scale: a lighter gate's break is "acceptable, noted" or a suggestion
const FAILING_WEIGHT = 0.6;
// A base branch from before the shared list still holds these; read until it reaches master, then removed
const OLD_LISTS = [
  {
    check: "scenario-coverage",
    kind: "untested-scenario",
    path: ".claude/skills/quality-spec-coverage/excluded.txt",
  },
];
// A base branch from before the configuration names its checked gates here; read until master has the configuration
const OLD_MAP_PATH = ".claude/skills/quality-gates/settled-by.json";

const checkedGatesAt = async (root, ref) => {
  const config = await readConfigAt(root, ref);
  if (config) return readBindings(config, new Map()).checkedGates();
  const map = JSON.parse((await readAt(root, ref, OLD_MAP_PATH)) ?? "{}");
  return new Set(
    Object.entries(map)
      .filter(([, entry]) => entry.check)
      .map(([gate]) => gate)
  );
};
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

const SEVERITY_ON = new Set([1, 2, "warn", "error"]);

/** Whether `yarn lint`'s configuration turns `ruleId` on for any file it lints; the folders come from the lint script */
export const eslintRuleIsOn = async (clientDir, ruleId) => {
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

const section = (heading, lines) =>
  lines.length ? [heading, ...lines.map((l) => `  ${l}`), ""] : [];

const readListAt = async (root, ref, listPath) => {
  const text = await readAt(root, ref, listPath);
  return text === undefined ? undefined : parseExcluded(text);
};

// A check reports kinds, so the engine alone knows which gate a finding breaks
const runChecks = async (root, config, bindings, base) => {
  const findings = [];
  const unbound = new Set();
  const allowed = new Set();
  for (const name of bindings.checks) {
    const check = await import(
      pathToFileURL(path.join(root, config.layout.checks, `${name}.mjs`)).href
    );
    const gated = (found) => {
      const gate = bindings.gateOf(name, found.kind);
      if (gate === undefined) unbound.add(`${name}: ${found.kind}`);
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

const LIST_HEADER = `# Findings the code has, one \`<gate id>: <key>\` per line; \`yarn gates:check\` prints each one's fix.
# The list only shrinks: a new finding is fixed in the PR that adds it, not listed here.
# Remove a line once its finding is fixed; \`make quality-gates-update\` rewrites the list.
`;

const findingLine = (finding, warn) => {
  const label = finding.key ?? finding.where;
  const place = finding.key && finding.where ? `    (${finding.where})` : "";
  return `  ${warn ? "warning: " : ""}${label}${place}`;
};

// The gate file owns the why and the fix, so a check reports only where a finding is
const blockOf = (heading, { rule, fix }, lines) =>
  lines.length
    ? [heading, `  Rule: ${rule}`, ...(fix ? [`  Fix: ${fix}`] : []), ...lines]
    : [heading];

export const runWith = (ruleIsOn) => async (root, args) => {
  const config = await readConfig(root);
  const { layout } = config;
  const gatesDir = layout.gates;
  const listPath = layout.excludeList;
  const gateFiles = await readGateFiles(path.join(root, gatesDir));
  const gates = weightsOf(gateFiles);
  const bindings = readBindings(config, gates);
  const baseAt = args.indexOf("--base");
  const base = baseAt === -1 ? undefined : args[baseAt + 1];
  if (baseAt !== -1 && !base) {
    return { code: 2, output: "gates:check: --base needs a ref" };
  }
  const { findings, unbound, allowed } = await runChecks(
    root,
    config,
    bindings,
    base
  );
  const keyed = findings.filter((f) => f.key !== undefined);

  if (args.includes("--update-excluded")) {
    const lines = [...new Set(keyed.map(formatLine))].sort();
    await fs.writeFile(
      path.join(root, listPath),
      `${LIST_HEADER}${lines.map((l) => `${l}\n`).join("")}`
    );
    return {
      code: 0,
      output: `gates:check: wrote ${lines.length} lines to ${listPath}`,
    };
  }

  let listed = [];
  try {
    listed = parseExcluded(
      await fs.readFile(path.join(root, listPath), "utf8")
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
  if (base) {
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
  const { errors } = bindings;
  const rulesOff = [];
  for (const b of bindings.eslint) {
    if (
      gates.has(b.gate) &&
      !(await ruleIsOn(path.join(root, layout.client), b.eslint))
    ) {
      rulesOff.push(`${b.gate}: ${b.eslint}`);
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

  const failing = (id) => gates.get(id) >= FAILING_WEIGHT;
  const blocks = [...gates.entries()]
    .sort(([a, wa], [b, wb]) => wb - wa || a.localeCompare(b))
    .flatMap(([id, weight]) =>
      blockOf(
        `${id} (weight ${weight}) ${settledBy(bindings.of(id))}`,
        rules.get(id),
        unlisted
          .filter((f) => f.gate === id)
          .map((f) => findingLine(f, !failing(id)))
      )
    );
  const counts = [...gates.keys()]
    .map((id) => [id, findings.filter((f) => f.gate === id).length])
    .filter(([, n]) => n > 0)
    .map(([id, n]) => `${n} ${id}`);

  const errorSections = [
    [
      `Lines in ${listPath} that ${base}'s list lacks (the list only shrinks: fix the finding, do not list it):`,
      added,
    ],
    [
      `Lines in ${listPath} that name no current finding (remove the line):`,
      stale,
    ],
    [
      `Lines in ${listPath} that appear more than once (remove the copies):`,
      duplicate,
    ],
    [
      `Finding kinds no binding of ${CONFIG_FILE} names, as <check>: <kind> (bind each kind to one gate):`,
      unbound,
    ],
    [
      `Finding kinds two bindings of ${CONFIG_FILE} name (keep the kind in one gate's binding):`,
      errors.kindTwice,
    ],
    [
      `Gate files the gates linter rejects (fix the file; for ${gatesDir}/INDEX.md run node ${path.relative(
        root,
        LINT_GATES
      )} --write-index ${gatesDir}):`,
      malformedFiles,
    ],
    [
      `Gates a check settles whose file has no Fix: line (add one, naming no tool or path):`,
      noFix,
    ],
    [
      `Bindings of ${CONFIG_FILE} that name no gate file (remove the binding, or restore the gate):`,
      errors.noGate,
    ],
    [
      `Gates two bindings of ${CONFIG_FILE} settle in full (keep one, or mark the others "partly"):`,
      errors.twiceInFull,
    ],
    [
      `Gates of weight 1.0 no binding of ${CONFIG_FILE} settles in full (bind a check or an ESLint rule that settles all of the gate):`,
      errors.heavyUnbound,
    ],
    [
      `Bindings of ${CONFIG_FILE} without a gate and exactly one of check, with its kinds, or eslint (fix the binding):`,
      errors.malformed,
    ],
    [
      `Bindings of ${CONFIG_FILE} whose ESLint rule no linted file turns on (fix the rule id, or turn the rule on):`,
      rulesOff,
    ],
  ];
  const lines = [
    ...blocks,
    "",
    ...errorSections.flatMap(([heading, items]) => section(heading, items)),
    `${findings.length} findings (${counts.join(", ") || "none"}), ${
      listed.length
    } lines on the exclude list`,
  ];
  const failed =
    errorSections.some(([, items]) => items.length > 0) ||
    unlisted.some((f) => failing(f.gate));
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
