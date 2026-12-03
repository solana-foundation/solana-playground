/** The scenario check of `yarn gates:check`, by the `scenario-tests` spec. */
import fs from "fs/promises";
import path from "path";

import {
  firstPerKey,
  keyOf,
  placeOf,
  readBaseManualKeys,
  readScenarioCopies,
  readTestSites,
  splitKey,
} from "../../quality-spec-tests/scripts/spec-tests.mjs";
import { duplicateLines, parseExcluded } from "../scripts/exclude-list.mjs";

const ENCODING = "utf8";
const LIST_SEPARATOR = ", ";
export const KIND = {
  untested: "untested-scenario",
  unreasoned: "unreasoned-manual",
  stale: "stale-reason",
  unlinked: "unlinked-reason",
  missing: "missing-reason",
  duplicate: "duplicate-reason",
  sharedKey: "shared-key",
  orphan: "orphan-title",
};
const FORMAT = {
  reasonLine: (r) => `${r.key} ${r.url}`,
  register: (file, line, kind) => `${file}: ${line}    (${kind})`,
  unreasoned: (key, place) => `${key}    (${place})`,
  places: (copies) => copies.map(placeOf).join(LIST_SEPARATOR),
  testPlace: (file, line) => `${file}:${line}`,
  scope: (scope, key) => `${scope}\n${key}`,
};

// A scenario only an active change adds owes a test once the archive moves it into the main specs
const missingScenarios = (scenarios, titles) => {
  const have = new Set(titles);
  return scenarios.filter((s) => s.gated && !s.manual && !have.has(keyOf(s)));
};

/** Whether `url` matches one of `patterns`, regular expression sources */
export const isReasonUrl = (patterns, url) =>
  url !== undefined && patterns.some((p) => new RegExp(p).test(url));

// Keys hold spaces and a reason may quote a URL, so the first field holding `://` is the link
export const parseReasons = (text) =>
  parseExcluded(text).map((line) => {
    const m = /^(.*?\S)\s+(\S*:\/\/\S*)(?:\s+(.*))?$/.exec(line);
    return m
      ? { key: m[1], url: m[2], reason: m[3] }
      : { key: line, url: undefined, reason: undefined };
  });

const reasonLine = (r) => (r.url ? FORMAT.reasonLine(r) : r.key);

const checkReasons = (scenarios, reasons, linked) => {
  const manual = new Set(scenarios.filter((s) => s.manual).map(keyOf));
  return {
    stale: reasons.filter((r) => !manual.has(r.key)).map((r) => r.key),
    unlinked: reasons.filter((r) => !linked(r)).map(reasonLine),
    missing: reasons.filter((r) => r.url && !r.reason).map(reasonLine),
    duplicate: duplicateLines(reasons.map((r) => r.key)),
  };
};

const newManual = (scenarios, baseManualKeys, reasons, isLinked) => {
  const linked = new Set(reasons.filter(isLinked).map((r) => r.key));
  return firstPerKey(
    scenarios.filter(
      (s) => s.manual && !baseManualKeys.has(keyOf(s)) && !linked.has(keyOf(s))
    )
  );
};

/** The lines of the register at `file`, as `{ key, url, reason }`; a missing file is an empty register */
export const readReasons = async (file) => {
  try {
    return parseReasons(await fs.readFile(file, ENCODING));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    return [];
  }
};

// A delta repeats a key of the main specs to modify it, so a key counts twice only within them or within one delta file
const duplicateScenarios = (copies, mainScope) => {
  const byScope = new Map();
  for (const s of copies) {
    const scope = FORMAT.scope(s.gated ? mainScope : s.file, keyOf(s));
    byScope.set(scope, [...(byScope.get(scope) ?? []), s]);
  }
  return [...byScope.values()]
    .filter((group) => group.length > 1)
    .map((group) => ({ key: keyOf(group[0]), copies: group }));
};

// A title whose prefix is no capability, such as a module name, claims no scenario
const orphanSites = (copies, sites) => {
  const capabilities = new Set(copies.map((s) => s.capability));
  const keys = new Set(copies.map(keyOf));
  return sites.filter((t) => {
    const split = splitKey(t.title);
    return (
      split !== undefined &&
      capabilities.has(split.capability) &&
      !keys.has(t.title)
    );
  });
};

/** The check's findings, as the gates-check engine reads them */
export const run = async ({ root, base, config }) => {
  const { specs, tests, manualRegister } = config.layout;
  const copies = await readScenarioCopies(root, specs);
  const sites = await readTestSites(root, tests);
  const reasons = await readReasons(path.join(root, manualRegister.path));
  const linked = (r) => isReasonUrl(manualRegister.urlPatterns, r.url);
  const register = checkReasons(copies, reasons, linked);
  // The register rules share one fix, so the kind names which rule a line breaks
  const registerFinding = (kind) => (line) => ({
    kind,
    key: undefined,
    where: FORMAT.register(manualRegister.path, line, kind),
  });
  // Active changes count on the base side too, so an archive that moves a mark into the main specs adds none
  const unreasoned = base
    ? newManual(
        copies,
        await readBaseManualKeys(
          root,
          base,
          [specs.main, specs.changes],
          specs.archive
        ),
        reasons,
        linked
      )
    : [];
  return [
    ...missingScenarios(
      firstPerKey(copies),
      sites.map((s) => s.title)
    ).map((s) => ({
      kind: KIND.untested,
      key: keyOf(s),
      where: placeOf(s),
    })),
    ...unreasoned.map((s) => ({
      kind: KIND.unreasoned,
      key: undefined,
      where: FORMAT.unreasoned(keyOf(s), placeOf(s)),
    })),
    ...register.stale.map(registerFinding(KIND.stale)),
    ...register.unlinked.map(registerFinding(KIND.unlinked)),
    ...register.missing.map(registerFinding(KIND.missing)),
    ...register.duplicate.map(registerFinding(KIND.duplicate)),
    ...duplicateScenarios(copies, specs.main).map((d) => ({
      kind: KIND.sharedKey,
      key: d.key,
      where: FORMAT.places(d.copies),
    })),
    ...orphanSites(copies, sites).map((t) => ({
      kind: KIND.orphan,
      key: t.title,
      where: FORMAT.testPlace(path.relative(root, t.file), t.line),
    })),
  ];
};

// A scenario `(manual)` on the base branch may gain a line: the PR that drops a wrong mark must be able to list the gap
export const allowAdded = async ({ root, base, config }) =>
  [
    ...(await readBaseManualKeys(
      root,
      base,
      [config.layout.specs.main],
      config.layout.specs.archive
    )),
  ].map((key) => ({ kind: KIND.untested, key }));
