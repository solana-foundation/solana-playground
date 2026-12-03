/** `quality.config.json`: where it is, how to read it, and the shape every reader relies on. */
import fs from "fs/promises";
import path from "path";

import { readAt } from "./git.mjs";

export const CONFIG_FILE = "quality.config.json";
const ENCODING = "utf8";
const WORKING_TREE = "working tree";
const KEY_SEPARATOR = ".";
const ANCHOR = { start: "^", end: "$" };
const FORMAT = {
  noConfig: (dir) => `no ${CONFIG_FILE} at or above ${dir}`,
  parse: (file, ref, message) =>
    `${file} at ${ref ?? WORKING_TREE}: ${message}`,
  invalid: (key, expected) => `${CONFIG_FILE}: ${key} must be ${expected}`,
};

const isText = (v) => typeof v === "string" && v !== "";
const isTexts = (v) => Array.isArray(v) && v.every(isText);
const compiles = (source) => {
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
};
const EXPECTED = {
  text: [isText, "a non-empty string"],
  texts: [isTexts, "an array of non-empty strings"],
  array: [Array.isArray, "an array"],
  positiveInteger: [(v) => Number.isInteger(v) && v > 0, "a positive integer"],
  anchoredPatterns: [
    (v) =>
      isTexts(v) &&
      v.every(
        (p) =>
          p.startsWith(ANCHOR.start) && p.endsWith(ANCHOR.end) && compiles(p)
      ),
    `an array of regular expressions that start with ${ANCHOR.start} and end with ${ANCHOR.end}`,
  ],
  testGroups: [
    (v) =>
      Array.isArray(v) && v.every((g) => isText(g?.dir) && isTexts(g?.include)),
    "an array of { dir, include } with include an array of globs",
  ],
  // Read only while a base branch predates the configuration
  legacy: [
    (v) =>
      v === undefined ||
      (isText(v.map) &&
        Array.isArray(v.lists) &&
        v.lists.every(
          (l) => isText(l?.check) && isText(l?.kind) && isText(l?.path)
        )),
    "absent, or { map, lists } with each list { check, kind, path }",
  ],
};

// Every key a reader of the configuration takes without a fallback
const SHAPE = {
  "layout.client": EXPECTED.text,
  "layout.gates": EXPECTED.text,
  "layout.checks": EXPECTED.text,
  "layout.excludeList": EXPECTED.text,
  "layout.reviewer": EXPECTED.text,
  "layout.shrinkOnly": EXPECTED.texts,
  "layout.manualRegister.path": EXPECTED.text,
  "layout.manualRegister.urlPatterns": EXPECTED.anchoredPatterns,
  "layout.specs.main": EXPECTED.text,
  "layout.specs.changes": EXPECTED.text,
  "layout.specs.archive": EXPECTED.text,
  "layout.tests": EXPECTED.testGroups,
  "layout.importGraph.roots": EXPECTED.texts,
  "layout.importGraph.layered": EXPECTED.text,
  "layout.legacy": EXPECTED.legacy,
  "limits.coupling": EXPECTED.positiveInteger,
  bindings: EXPECTED.array,
};

const valueAt = (config, key) =>
  key.split(KEY_SEPARATOR).reduce((v, part) => v?.[part], config);

/** `JSON.parse` whose error names the file and the ref it was read at */
export const parseJson = (text, file, ref) => {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new Error(FORMAT.parse(file, ref, cause.message), { cause });
  }
};

/** The nearest folder at or above `dir` that holds the configuration; throws when none does */
export const rootAbove = async (dir) => {
  let at = path.resolve(dir);
  for (;;) {
    const found = await fs.access(path.join(at, CONFIG_FILE)).then(
      () => true,
      () => false
    );
    if (found) return at;
    if (path.dirname(at) === at) {
      throw new Error(FORMAT.noConfig(dir));
    }
    at = path.dirname(at);
  }
};

/** The working tree's configuration; throws naming each key whose value breaks {@link SHAPE} */
export const readConfig = async (root) => {
  const config = parseJson(
    await fs.readFile(path.join(root, CONFIG_FILE), ENCODING),
    CONFIG_FILE
  );
  const errors = Object.entries(SHAPE)
    .filter(([key, [isValid]]) => !isValid(valueAt(config, key)))
    .map(([key, [, expected]]) => FORMAT.invalid(key, expected));
  if (errors.length) throw new Error(errors.join("\n"));
  return config;
};

/** The configuration at `ref`, or `undefined` when `ref` has none; unchecked, as a base branch may predate a key */
export const readConfigAt = async (root, ref) => {
  const text = await readAt(root, ref, CONFIG_FILE);
  return text === undefined ? undefined : parseJson(text, CONFIG_FILE, ref);
};
