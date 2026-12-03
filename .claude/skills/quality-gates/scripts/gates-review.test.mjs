import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { LEFT_TO_REVIEW, SETTLED_BY } from "./lint-gates.mjs";

// <root>/.claude/skills/quality-gates/scripts
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.."
);
const prompt = fs.readFileSync(
  path.join(root, ".claude/agents/gates-review.md"),
  "utf8"
);

describe("gates-review.md and the index", () => {
  it("names each phrase the index writes as the skip rule's key", () => {
    const lines = prompt.split("\n");
    const at = lines.findIndex((l) => l.startsWith("- Skip a gate"));
    assert.notEqual(at, -1, "gates-review.md has a `- Skip a gate` rule");
    const end = lines.findIndex((l, i) => i > at && !l.startsWith("  "));
    const rule = lines.slice(at, end).join(" ");
    assert.ok(rule.includes(`\`${SETTLED_BY}\``), rule);
    assert.ok(rule.includes(`\`${LEFT_TO_REVIEW}\``), rule);
  });
});
