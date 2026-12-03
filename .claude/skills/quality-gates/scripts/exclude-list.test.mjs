import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { addedLines } from "./exclude-list.mjs";

describe("exclude list", () => {
  it("adds nothing for a line the head removed", () => {
    assert.deepEqual(addedLines(["x", "y"], ["x"], new Set()), []);
  });
});
