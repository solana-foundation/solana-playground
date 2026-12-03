import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { CONFIG_FILE } from "../../quality-gates/scripts/config.mjs";
import { run } from "./manual-section.mjs";

const TMP_PREFIX = "manual-section-";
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

const root = fs.mkdtemp(path.join(os.tmpdir(), TMP_PREFIX));
after(async () => fs.rm(await root, { recursive: true, force: true }));

const write = async (rel, text) => {
  const full = path.join(await root, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, text);
};

describe("scenario-tests: The manual section of a pull request", () => {
  describe("WHEN `manual-section.mjs <url>` runs over a register whose lines link that pull request and another", () => {
    let result;
    before(async () => {
      await write(
        CONFIG_FILE,
        JSON.stringify({ layout: { manualRegister: { path: REGISTER } } })
      );
      await write(REGISTER, REGISTER_LINES.join("\n"));
      result = await run(await root, [PR]);
    });
    it("THEN prints `## Manual scenarios`, one line naming the capabilities, and one bullet per line that links the pull request, with the scenario's name and reason", () => {
      assert.equal(result.code, 0);
      assert.equal(result.output, SECTION.join("\n"));
    });
  });
});
