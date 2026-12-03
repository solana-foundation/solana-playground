/** `quality.config.json`: its reader, and the bindings that tie a gate to the check kinds or ESLint rule settling it. */
import fs from "fs/promises";
import path from "path";

import { readAt } from "../../quality-shared/scripts/git.mjs";

export const CONFIG_FILE = "quality.config.json";
const ENCODING = "utf8";
const LIST_SEPARATOR = ", ";
const FORMAT = {
  noConfig: (dir) => `no ${CONFIG_FILE} at or above ${dir}`,
  kindTwice: (id, gates) => `${id} (${gates.join(LIST_SEPARATOR)})`,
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

export const readConfig = async (root) =>
  JSON.parse(await fs.readFile(path.join(root, CONFIG_FILE), ENCODING));

/** The configuration at `ref`, or `undefined` when `ref` has none */
export const readConfigAt = async (root, ref) => {
  const text = await readAt(root, ref, CONFIG_FILE);
  return text === undefined ? undefined : JSON.parse(text);
};

const TOOLS = ["check", "eslint"];

const isWellFormed = (b) =>
  typeof b.gate === "string" &&
  TOOLS.filter((t) => b[t] !== undefined).length === 1 &&
  (b.check === undefined ||
    (Array.isArray(b.kinds) && b.kinds.length > 0 && b.eslint === undefined));

/** How a report names a finding kind of a check */
export const kindId = (check, kind) => `${check}: ${kind}`;

const groupBy = (items, keyOf) => {
  const groups = new Map();
  for (const item of items) {
    groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  }
  return groups;
};

/** The bindings read once: lookups by gate and by check kind, and the errors that need only the gate weights */
export const readBindings = (config, weights) => {
  const all = config.bindings ?? [];
  const malformed = all.filter((b) => !isWellFormed(b));
  const bindings = all.filter(isWellFormed);
  const byGate = groupBy(bindings, (b) => b.gate);
  const byKind = groupBy(
    bindings.flatMap((b) =>
      (b.kinds ?? []).map((kind) => ({ id: kindId(b.check, kind), b }))
    ),
    (k) => k.id
  );
  const fullOf = (gate) => (byGate.get(gate) ?? []).filter((b) => !b.partly);
  return {
    of: (gate) => byGate.get(gate) ?? [],
    checks: [...new Set(bindings.flatMap((b) => (b.check ? [b.check] : [])))],
    eslint: bindings.filter((b) => b.eslint),
    checkedGates: () =>
      new Set(bindings.filter((b) => b.check).map((b) => b.gate)),
    /** The gate `check` reports `kind` under, or `undefined` unless exactly one binding names the kind */
    gateOf: (check, kind) => {
      const named = byKind.get(kindId(check, kind)) ?? [];
      return named.length === 1 ? named[0].b.gate : undefined;
    },
    errors: {
      malformed: malformed.map((b) => JSON.stringify(b)),
      noGate: [...byGate.keys()].filter((g) => !weights.has(g)).sort(),
      twiceInFull: [...byGate.keys()]
        .filter((g) => fullOf(g).length > 1)
        .sort(),
      kindTwice: [...byKind.entries()]
        .filter(([, named]) => named.length > 1)
        .map(([id, named]) =>
          FORMAT.kindTwice(
            id,
            named.map((n) => n.b.gate)
          )
        )
        .sort(),
      heavyUnbound: [...weights.entries()]
        .filter(([g, w]) => w === 1 && fullOf(g).length === 0)
        .map(([g]) => g)
        .sort(),
    },
  };
};
