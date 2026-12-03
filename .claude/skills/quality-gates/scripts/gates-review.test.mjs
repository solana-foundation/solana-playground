import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { readConfig, rootAbove } from "../../quality-shared/scripts/config.mjs";
import { LEFT_TO_REVIEW, SETTLED_BY } from "./lint-gates.mjs";

const ENCODING = "utf8";
// The reviewer's rule starts with this bullet and continues on indented lines
const SKIP_RULE = "- Skip a gate";
const CONTINUATION = "  ";
const FORMAT = {
  code: (text) => `\`${text}\``,
  noRule: (file) => `${file} has a \`${SKIP_RULE}\` rule`,
};

const root = await rootAbove(path.dirname(fileURLToPath(import.meta.url)));
const { reviewer } = (await readConfig(root)).layout;
const prompt = fs.readFileSync(path.join(root, reviewer), ENCODING);

describe("gates-review.md and the index", () => {
  it("names each phrase the index writes as the skip rule's key", () => {
    const lines = prompt.split("\n");
    const at = lines.findIndex((l) => l.startsWith(SKIP_RULE));
    assert.notEqual(at, -1, FORMAT.noRule(reviewer));
    const end = lines.findIndex(
      (l, i) => i > at && !l.startsWith(CONTINUATION)
    );
    const rule = lines.slice(at, end).join(" ");
    assert.ok(rule.includes(FORMAT.code(SETTLED_BY)), rule);
    assert.ok(rule.includes(FORMAT.code(LEFT_TO_REVIEW)), rule);
  });
});
