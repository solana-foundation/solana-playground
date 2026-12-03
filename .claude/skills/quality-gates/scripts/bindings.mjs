/** The bindings of `quality.config.json`, which tie a gate to the check kinds or ESLint rule settling it. */

const LIST_SEPARATOR = ", ";
const FORMAT = {
  kindTwice: (id, gates) => `${id} (${gates.join(LIST_SEPARATOR)})`,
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
