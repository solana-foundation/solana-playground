import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseLine } from "./exclude-list.mjs";

describe("exclude list", () => {
  for (const [line, parsed] of [
    ["topic/gate: kind: subject", { gate: "topic/gate", key: "kind: subject" }],
    ["topic/gate without a separator", undefined],
  ]) {
    it(`parses ${JSON.stringify(line)}`, () => {
      assert.deepEqual(parseLine(line), parsed);
    });
  }
});
