import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CONFIG_FILE } from "../../quality-shared/scripts/config.mjs";
import {
  actedBy,
  fixtureConfig,
  tempRoots,
  writeAll,
} from "../../quality-shared/scripts/fixture.mjs";
import { run } from "./manual-section.mjs";

const REGISTER = "register/manual.txt";
const PR = "https://github.com/acme/repo/pull/1";
// A line that links pull request 12 shares the prefix of PR, so a prefix match would take its reason
const REGISTER_LINES = [
  "# A comment.",
  `cap-a: First ${PR}#manual-scenarios Reason one.`,
  `cap-b: Second ${PR} Reason two.`,
  `cap-a: Other ${PR}2 Reason three.`,
  "",
];
const SECTION = [
  "## Manual scenarios",
  "",
  "The scenarios of `cap-a` and `cap-b` this pull request marks `(manual)`, each with the reason no automated test can check it:",
  "",
  "- **First:** Reason one.",
  "- **Second:** Reason two.",
];

const nextRoot = tempRoots("manual-section-");

/** The run over a register of `lines` for pull request `pr` */
const runOver = async (lines, pr = PR) => {
  const root = await nextRoot();
  await writeAll(root, {
    [CONFIG_FILE]: JSON.stringify(
      fixtureConfig({
        layout: { manualRegister: { path: REGISTER, urlPatterns: [] } },
      })
    ),
    [REGISTER]: lines.join("\n"),
  });
  return run(root, [pr]);
};

describe("scenario-tests: The manual section of a pull request", () => {
  describe("WHEN `manual-section.mjs <url>` runs over a register whose lines link that pull request and another", () => {
    const result = actedBy(() => runOver(REGISTER_LINES));

    it("THEN prints `## Manual scenarios`, one line naming the capabilities, and one bullet per line that links the pull request, with the scenario's name and reason", () => {
      assert.equal(result().code, 0);
      assert.equal(result().output, SECTION.join("\n"));
    });
  });
});

describe("manual-section", () => {
  it("lists three capabilities with an Oxford comma", async () => {
    const result = await runOver([
      `a: One ${PR} Why.`,
      `b: Two ${PR} Why.`,
      `c: Three ${PR} Why.`,
    ]);
    assert.ok(
      result.output.includes("of `a`, `b`, and `c` this"),
      result.output
    );
  });

  it("exits 1 when no line links the pull request", async () => {
    const result = await runOver(REGISTER_LINES, `${PR}9`);
    assert.equal(result.code, 1, result.output);
  });

  for (const [label, bad] of [
    ["a reason", `cap-a: Bare ${PR}`],
    ["a key separator", `Unkeyed ${PR} Why.`],
  ]) {
    it(`exits 1 naming a linking line without ${label}`, async () => {
      const result = await runOver([`cap-a: First ${PR} Reason one.`, bad]);
      assert.equal(result.code, 1, result.output);
      assert.ok(
        result.output.includes(bad.replace(/ Why\.$/, "")),
        result.output
      );
    });
  }
});
