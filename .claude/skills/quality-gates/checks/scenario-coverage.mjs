/** The scenario check of `yarn gates:check`, by the `scenario-tests` spec. */
import fs from "fs/promises";
import path from "path";

import {
  firstPerKey,
  keyOf,
  readBaseManualKeys,
  readScenarioCopies,
  readTestSites,
} from "../../quality-spec-tests/scripts/spec-tests.mjs";
import { duplicateLines, parseExcluded } from "../scripts/exclude-list.mjs";

const at = (s) => `${s.file}:${s.line}`;

// A scenario only an active change adds owes a test once the archive moves it into the main specs
const missingScenarios = (scenarios, titles) => {
  const have = new Set(titles);
  return scenarios.filter((s) => s.gated && !s.manual && !have.has(keyOf(s)));
};

const REASON_URLS = [
  /^https:\/\/linear\.app\/[^/\s]+\/issue\/[A-Z][A-Z0-9]*-\d+(?:\/\S*)?$/,
  /^https:\/\/github\.com\/(?:solana-foundation|hoodieshq)\/solana-playground\/pull\/\d+(?:[/#?]\S*)?$/,
];

export const isReasonUrl = (url) =>
  url !== undefined && REASON_URLS.some((re) => re.test(url));

// Keys hold spaces, so only a last field that looks like a URL is split off; otherwise the line has no URL
const parseReasons = (text) =>
  parseExcluded(text).map((line) => {
    const m = /^(.*\S)\s+(\S*:\/\/\S*)$/.exec(line);
    return m ? { key: m[1], url: m[2] } : { key: line, url: undefined };
  });

const reasonLine = (r) => (r.url ? `${r.key} ${r.url}` : r.key);

const checkReasons = (scenarios, reasons) => {
  const manual = new Set(scenarios.filter((s) => s.manual).map(keyOf));
  return {
    stale: reasons.filter((r) => !manual.has(r.key)).map((r) => r.key),
    unlinked: reasons.filter((r) => !isReasonUrl(r.url)).map(reasonLine),
    duplicate: duplicateLines(reasons.map((r) => r.key)),
  };
};

const newManual = (scenarios, baseManualKeys, reasons) => {
  const linked = new Set(
    reasons.filter((r) => isReasonUrl(r.url)).map((r) => r.key)
  );
  return firstPerKey(
    scenarios.filter(
      (s) => s.manual && !baseManualKeys.has(keyOf(s)) && !linked.has(keyOf(s))
    )
  );
};

const readReasons = async (file) => {
  try {
    return parseReasons(await fs.readFile(file, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    return [];
  }
};

// A delta repeats a key of `specs/` to modify it, so a key counts twice only within `specs/` or within one delta file
const duplicateScenarios = (copies) => {
  const byScope = new Map();
  for (const s of copies) {
    const scope = `${s.gated ? "specs" : s.file}\n${keyOf(s)}`;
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
    const at = t.title.indexOf(": ");
    return (
      at !== -1 && capabilities.has(t.title.slice(0, at)) && !keys.has(t.title)
    );
  });
};

/** The check's findings, as the gates-check engine reads them */
export const run = async ({ root, base, config }) => {
  const { specs, tests, manualRegister } = config.layout;
  const copies = await readScenarioCopies(root, specs);
  const sites = await readTestSites(root, tests);
  const reasons = await readReasons(path.join(root, manualRegister));
  const register = checkReasons(copies, reasons);
  // The register rules share one fix, so the kind names which rule a line breaks
  const registerFinding = (kind) => (line) => ({
    kind,
    key: undefined,
    where: `${manualRegister}: ${line}    (${kind})`,
  });
  // Active changes count on the base side too, so an archive that moves a mark into openspec/specs/ adds none
  const unreasoned = base
    ? newManual(
        copies,
        await readBaseManualKeys(
          root,
          base,
          [specs.main, specs.changes],
          specs.archive
        ),
        reasons
      )
    : [];
  return [
    ...missingScenarios(
      firstPerKey(copies),
      sites.map((s) => s.title)
    ).map((s) => ({
      kind: "untested-scenario",
      key: keyOf(s),
      where: at(s),
    })),
    ...unreasoned.map((s) => ({
      kind: "unreasoned-manual",
      key: undefined,
      where: `${keyOf(s)}    (${at(s)})`,
    })),
    ...register.stale.map(registerFinding("stale-reason")),
    ...register.unlinked.map(registerFinding("unlinked-reason")),
    ...register.duplicate.map(registerFinding("duplicate-reason")),
    ...duplicateScenarios(copies).map((d) => ({
      kind: "shared-key",
      key: d.key,
      where: d.copies.map(at).join(", "),
    })),
    ...orphanSites(copies, sites).map((t) => ({
      kind: "orphan-title",
      key: t.title,
      where: `${path.relative(root, t.file)}:${t.line}`,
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
  ].map((key) => ({ kind: "untested-scenario", key }));
