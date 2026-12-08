import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { readConfig, rootAbove } from "../../quality-shared/scripts/config.mjs";
import { SEPARATOR } from "./exclude-list.mjs";

const WEIGHTS = ["0.2", "0.4", "0.6", "0.8", "1.0"];
// The README's scale: a keyed finding of a 0.2 or 0.4 gate is worth fixing, here or in a follow-up pull request, and never blocks the merge
export const FAILING_WEIGHT = 0.6;
const HEAVIEST = WEIGHTS.at(-1);
const JUDGEMENT = "judgement";

export const INDEX = "INDEX.md";
const README = "README.md";
const NOT_GATES = [README, INDEX];
const GATE_EXT = ".md";
const FENCE = "---";
const ENCODING = "utf8";
const LIST_SEPARATOR = ", ";
/** The script itself, for messages that name the command to run */
export const SCRIPT = fileURLToPath(import.meta.url);
const SELF = path.basename(SCRIPT);
export const FLAGS = { writeIndex: "--write-index" };

// gates-review skips a gate whose index line has SETTLED_BY and not LEFT_TO_REVIEW; gates-review.test.mjs pins both
export const SETTLED_BY = "settled by";
export const LEFT_TO_REVIEW = "left to gates-review";

const FORMAT = {
  indexHeader:
    `<!-- Generated from the gate files beside it by \`${SELF} ${FLAGS.writeIndex} <gates dir>\`; do not edit. ` +
    "It carries every gate to a reviewer that takes one file per rule source. -->",
  indexEntry: (id, fields, settled, body) =>
    `## ${id}\n\nweight: ${fields.weight} · test: ${fields.test} · ${settled}\n\n${body}`,
  entrySeparator: "\n\n",
  eslintTool: (rule) => `yarn lint (${rule})`,
  checkTool: (check) => `the ${check} check`,
  settled: (tool) => `${SETTLED_BY} ${tool}`,
  partly: (tool) => `partly ${SETTLED_BY} ${tool}`,
  notInTopic: (file) =>
    `${file}: a gate sits in a topic directory, as <topic>/<name>.md`,
  missing: "missing",
  badWeight: (id, weight) =>
    `${id}: weight is ${weight}, expected one of ${WEIGHTS.join(
      LIST_SEPARATOR
    )}`,
  noTest: (id) => `${id}: test is missing`,
  separatorInId: (id) =>
    `${id}: a gate id holds no "${SEPARATOR}", which splits an exclude list line`,
  heavyJudgement: (id) =>
    `${id}: a ${HEAVIEST} gate needs a test that settles it, not ${JUDGEMENT}`,
  staleIndex: `${INDEX} is stale or missing: run node ${SELF} ${FLAGS.writeIndex} <gates dir>`,
  usage: `usage: node ${SELF} [${FLAGS.writeIndex}] <gates dir>`,
};

export const isGate = (file) => !NOT_GATES.includes(file);
export const idOf = (file) => file.replace(/\.md$/, "");

// YAML quotes do not change a scalar's value, so `"1.0"` must compare as `1.0`
const QUOTED = /^(["'])(.*)\1$/;
const unquote = (value) => value.replace(QUOTED, (_, _quote, inner) => inner);

export const splitGate = (text) => {
  const lines = text.split("\n");
  const end = lines[0] === FENCE ? lines.indexOf(FENCE, 1) : -1;
  if (end === -1) return { fields: {}, body: text };
  const fields = Object.fromEntries(
    lines
      .slice(1, end)
      .map((line) => line.match(/^(\w+):\s*(.*)$/))
      .filter(Boolean)
      .map(([, key, value]) => [key, unquote(value.trim())])
  );
  return { fields, body: lines.slice(end + 1).join("\n") };
};

const LABELLED = /^(?:Fails|Passes|Fix):\s*/;
const FIX_LINE = /^Fix:/;

/** A gate's rule, the body before its first labelled line, and its `Fix:` line, each unwrapped to one line */
export const readRule = (text) => {
  const lines = splitGate(text).body.trim().split("\n");
  const labelled = lines.findIndex((l) => LABELLED.test(l));
  const unwrap = (part) =>
    part
      .map((l) => l.trim())
      .filter(Boolean)
      .join(" ");
  const at = lines.findIndex((l) => FIX_LINE.test(l));
  if (at === -1) {
    return {
      rule: unwrap(lines.slice(0, labelled === -1 ? undefined : labelled)),
    };
  }
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => !l.trim() || LABELLED.test(l));
  return {
    rule: unwrap(lines.slice(0, labelled)),
    fix: unwrap([
      lines[at].replace(LABELLED, ""),
      ...rest.slice(0, end === -1 ? undefined : end),
    ]),
  };
};

const lintGate = (file, text) => {
  const id = idOf(file);
  if (!file.includes("/")) return [FORMAT.notInTopic(file)];
  const { weight, test } = splitGate(text).fields;
  const errors = [];
  if (id.includes(SEPARATOR)) errors.push(FORMAT.separatorInId(id));
  if (!WEIGHTS.includes(weight)) {
    errors.push(FORMAT.badWeight(id, weight ?? FORMAT.missing));
  }
  if (!test) {
    errors.push(FORMAT.noTest(id));
  } else if (weight === HEAVIEST && test === JUDGEMENT) {
    errors.push(FORMAT.heavyJudgement(id));
  }
  return errors;
};

const toolOf = (binding) =>
  binding.eslint
    ? FORMAT.eslintTool(binding.eslint)
    : FORMAT.checkTool(binding.check);

/** How the bindings of one gate settle it; a gate no binding settles in full is left to review */
export const settledBy = (bindings) => {
  const full = bindings.find((b) => !b.partly);
  if (full) return FORMAT.settled(toolOf(full));
  return [
    LEFT_TO_REVIEW,
    ...bindings.map((b) => FORMAT.partly(toolOf(b))),
  ].join(LIST_SEPARATOR);
};

const bindingsOf = (bindings, id) => bindings.filter((b) => b.gate === id);

export const renderIndex = (bindings, files) =>
  [
    FORMAT.indexHeader,
    ...Object.entries(files)
      .filter(([file]) => isGate(file))
      .map(([file, text]) => [idOf(file), text])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([id, text]) => {
        const { fields, body } = splitGate(text);
        return FORMAT.indexEntry(
          id,
          fields,
          settledBy(bindingsOf(bindings, id)),
          body.trim()
        );
      }),
  ].join(FORMAT.entrySeparator) + "\n";

export const lintGates = (bindings, files) => {
  const errors = Object.entries(files)
    .filter(([file]) => isGate(file))
    .flatMap(([file, text]) => lintGate(file, text));
  if (files[INDEX] !== renderIndex(bindings, files)) {
    errors.push(FORMAT.staleIndex);
  }
  return errors;
};

export const readGates = async (dir) => {
  const files = (await readdir(dir, { recursive: true })).filter((file) =>
    file.endsWith(GATE_EXT)
  );
  return Object.fromEntries(
    await Promise.all(
      files.map(async (file) => [
        file.split(path.sep).join("/"),
        await readFile(path.join(dir, file), ENCODING),
      ])
    )
  );
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const write = process.argv[2] === FLAGS.writeIndex;
  const dir = process.argv[write ? 3 : 2];
  if (!dir) {
    console.error(FORMAT.usage);
    process.exit(2);
  }
  const files = await readGates(dir);
  const { bindings } = await readConfig(await rootAbove(dir));
  if (write) {
    await writeFile(path.join(dir, INDEX), renderIndex(bindings, files));
  } else {
    const errors = lintGates(bindings, files);
    if (errors.length > 0) {
      console.error(errors.join("\n"));
      process.exit(1);
    }
  }
}
