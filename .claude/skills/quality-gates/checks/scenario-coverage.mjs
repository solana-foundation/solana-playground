/** The scenario check of `yarn gates:check`, by the `scenario-tests` spec. */
import path from "path";

import {
  MANUAL_PATH,
  SCENARIO_GATE,
  checkReasons,
  duplicateScenarios,
  firstPerKey,
  gate,
  keyOf,
  newManual,
  orphanSites,
  parseReasons,
  readBaseManualKeys,
  readList,
  readScenarioCopies,
  readTestSites,
} from "../../quality-spec-coverage/scripts/spec-coverage.mjs";

const BINDING_GATE = "specs/test-names-one-scenario";

const at = (s) => `openspec/${s.file}:${s.line}`;

const MISSING =
  "No test is titled with this scenario and its heading has no (manual) mark: add a test titled `<capability>: <scenario>`, or the (manual) mark with a line in manual.txt linking why no test can check it.";
const NEW_MANUAL =
  "The scenario is newly marked (manual) with no line in manual.txt: add a test and drop the mark, or add a line linking the Linear issue or pull request that says why no test can check it.";
const STALE_REASON =
  "This line of manual.txt names no (manual) scenario: remove the line.";
const UNLINKED_REASON =
  "This line of manual.txt has no accepted URL as its last field: link a Linear issue or a pull request of the fork.";
const DUPLICATE_REASON =
  "This key appears more than once in manual.txt: keep one line.";
const DUPLICATE_SCENARIO =
  "Two scenarios share this `<capability>: <scenario>` key, so one test titled with it counts for both and the second is never checked: rename one scenario, through an OpenSpec change for a scenario of openspec/specs/.";
const ORPHAN_TITLE =
  "This test is titled `<capability>: <scenario>` for a known capability, but no scenario has that name, so it claims a scenario that was removed or renamed: retitle it with the scenario it checks, or drop the capability prefix.";

const registerFinding = (message) => (where) => ({
  gate: SCENARIO_GATE,
  key: undefined,
  where: `manual.txt: ${where}`,
  message,
});

/** The check's findings, as the gates-check engine reads them */
export const run = async ({ root, base }) => {
  const copies = await readScenarioCopies(path.join(root, "openspec"));
  const scenarios = firstPerKey(copies);
  const sites = await readTestSites(path.join(root, "client-v2"));
  const titles = sites.map((s) => s.title);
  const reasons = await readList(path.join(root, MANUAL_PATH), parseReasons);
  const register = checkReasons(copies, reasons);
  // Active changes count on the base side too, so an archive that moves a mark into openspec/specs/ adds none
  const unreasoned = base
    ? newManual(
        copies,
        await readBaseManualKeys(root, base, [
          "openspec/specs",
          "openspec/changes",
        ]),
        reasons
      )
    : [];
  return [
    ...gate(scenarios, titles, []).missing.map((s) => ({
      gate: SCENARIO_GATE,
      key: keyOf(s),
      where: at(s),
      message: MISSING,
    })),
    ...unreasoned.map((s) => ({
      gate: SCENARIO_GATE,
      key: undefined,
      where: `${keyOf(s)}    (${at(s)})`,
      message: NEW_MANUAL,
    })),
    ...register.stale.map(registerFinding(STALE_REASON)),
    ...register.unlinked.map(registerFinding(UNLINKED_REASON)),
    ...register.duplicate.map(registerFinding(DUPLICATE_REASON)),
    ...duplicateScenarios(copies).map((d) => ({
      gate: BINDING_GATE,
      key: d.key,
      where: d.copies.map(at).join(", "),
      message: DUPLICATE_SCENARIO,
    })),
    ...orphanSites(copies, sites).map((t) => ({
      gate: BINDING_GATE,
      key: t.title,
      where: `${path.relative(root, t.file)}:${t.line}`,
      message: ORPHAN_TITLE,
    })),
  ];
};

// A scenario `(manual)` on the base branch may gain a line: the PR that drops a wrong mark must be able to list the gap
export const allowAdded = async ({ root, base }) =>
  [...(await readBaseManualKeys(root, base))].map(
    (key) => `${SCENARIO_GATE}: ${key}`
  );
