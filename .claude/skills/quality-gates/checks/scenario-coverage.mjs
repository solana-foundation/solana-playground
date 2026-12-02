/**
 * The scenario check of `yarn gates:check`: a scenario of `openspec/specs/` with neither a test nor a reasoned
 * `(manual)` mark; the rules are the `scenario-tests` spec (openspec/changes/scenario-tests/specs/scenario-tests/spec.md).
 */
import path from "path";

import {
  MANUAL_PATH,
  SCENARIO_GATE,
  checkReasons,
  firstPerKey,
  gate,
  keyOf,
  newManual,
  parseReasons,
  readBaseManualKeys,
  readList,
  readScenarioCopies,
  readTestTitles,
} from "../../quality-spec-coverage/scripts/spec-coverage.mjs";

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
  const titles = await readTestTitles(path.join(root, "client-v2"));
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
  ];
};

// A scenario `(manual)` on the base branch may gain a line: the PR that drops a wrong mark must be able to list the gap
export const allowAdded = async ({ root, base }) =>
  [...(await readBaseManualKeys(root, base))].map(
    (key) => `${SCENARIO_GATE}: ${key}`
  );
