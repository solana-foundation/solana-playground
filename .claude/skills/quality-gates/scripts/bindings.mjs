/** The bindings of `quality.config.json`, which tie a gate to the check kinds or ESLint rule settling it. */

const LIST_SEPARATOR = ", ";
const FORMAT = {
  kindTwice: (id, gates) => `${id} (${gates.join(LIST_SEPARATOR)})`,
};

// A check name becomes a module path, so it holds no separator or dot
const CHECK_NAME = /^[a-z-]+$/;

const isText = (v) => typeof v === "string" && v !== "";
const isKinds = (kinds) =>
  Array.isArray(kinds) &&
  kinds.length > 0 &&
  kinds.every(isText) &&
  new Set(kinds).size === kinds.length;

const isWellFormed = (b) =>
  isText(b.gate) &&
  (b.partly === undefined || typeof b.partly === "boolean") &&
  (b.check === undefined
    ? isText(b.eslint) && b.kinds === undefined
    : b.eslint === undefined &&
      isText(b.check) &&
      CHECK_NAME.test(b.check) &&
      isKinds(b.kinds));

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
    /** The kind ids every binding names */
    kindIds: () => new Set(byKind.keys()),
    /** The kind ids the bindings of `gate` name */
    kindIdsOf: (gate) =>
      (byGate.get(gate) ?? []).flatMap((b) =>
        (b.kinds ?? []).map((kind) => kindId(b.check, kind))
      ),
    /** The kinds the bindings name for `check` */
    kindsOf: (check) =>
      bindings.filter((b) => b.check === check).flatMap((b) => b.kinds),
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
