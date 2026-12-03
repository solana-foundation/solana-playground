import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  addedLines,
  formatLine,
  parseExcluded,
  parseLine,
} from "./exclude-list.mjs";

describe("exclude list", () => {
  const LIST = { text: "# c\n\nfixture: A  \n", lines: ["fixture: A"] };
  // The key holds the separator itself
  const PAIR = { gate: "fixture/gate", key: "fixture: A" };
  const ALLOWED = "allowed";

  it("parses lines without comments, blanks, or trailing spaces", () => {
    assert.deepEqual(parseExcluded(LIST.text), LIST.lines);
  });

  it("splits a line at its first separator, so a key holding one reads back whole", () => {
    assert.deepEqual(parseLine(formatLine(PAIR)), PAIR);
  });

  const cases = [
    ["a base branch without the list adds nothing", undefined, ["x"], []],
    ["a line the base lacks is added", ["x"], ["x", "y"], ["y"]],
    ["an allowed line is not added", ["x"], ["x", ALLOWED], []],
    ["a removed line adds nothing", ["x", "y"], ["x"], []],
  ];
  for (const [title, base, head, expected] of cases) {
    it(title, () => {
      assert.deepEqual(addedLines(base, head, new Set([ALLOWED])), expected);
    });
  }
});
