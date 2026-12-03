import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  addedLines,
  formatLine,
  parseExcluded,
  parseLine,
} from "./exclude-list.mjs";

describe("exclude list", () => {
  it("parses lines without comments, blanks, or trailing spaces", () => {
    assert.deepEqual(parseExcluded("# c\n\nfixture: A  \n"), ["fixture: A"]);
  });

  it("splits a line at its first separator, so a key holding one reads back whole", () => {
    const pair = { gate: "specs/scenario-has-test", key: "fixture: A" };
    assert.deepEqual(parseLine(formatLine(pair)), pair);
  });

  const cases = [
    ["a base branch without the list adds nothing", undefined, ["x"], []],
    ["a line the base lacks is added", ["x"], ["x", "y"], ["y"]],
    ["an allowed line is not added", ["x"], ["x", "allowed"], []],
    ["a removed line adds nothing", ["x", "y"], ["x"], []],
  ];
  for (const [title, base, head, expected] of cases) {
    it(title, () => {
      assert.deepEqual(addedLines(base, head, new Set(["allowed"])), expected);
    });
  }
});
