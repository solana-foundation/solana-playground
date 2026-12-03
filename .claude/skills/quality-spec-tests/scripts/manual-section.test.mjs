import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CONFIG_FILE } from "../../quality-shared/scripts/config.mjs";
import {
  fixtureConfig,
  tempRoots,
  writeAll,
} from "../../quality-shared/scripts/fixture.mjs";
import { run } from "./manual-section.mjs";

const REGISTER = "register/manual.txt";
const PR = "https://github.com/acme/repo/pull/1";
// The last line links pull request 12, which only shares the prefix of PR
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

describe("scenario-tests: The manual section of a pull request", () => {
  describe("WHEN `manual-section.mjs <url>` runs over a register whose lines link that pull request and another", () => {
    it("THEN prints `## Manual scenarios`, one line naming the capabilities, and one bullet per line that links the pull request, with the scenario's name and reason", async () => {
      const root = await nextRoot();
      await writeAll(root, {
        [CONFIG_FILE]: JSON.stringify(
          fixtureConfig({
            layout: { manualRegister: { path: REGISTER, urlPatterns: [] } },
          })
        ),
        [REGISTER]: REGISTER_LINES.join("\n"),
      });
      const result = await run(root, [PR]);
      assert.equal(result.code, 0);
      assert.equal(result.output, SECTION.join("\n"));
    });
  });
});
