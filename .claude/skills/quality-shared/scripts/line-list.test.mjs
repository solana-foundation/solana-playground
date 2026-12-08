import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseExcluded } from "./line-list.mjs";

describe("line list", () => {
  it("parses lines without comments, blanks, or trailing spaces", () => {
    assert.deepEqual(parseExcluded("# c\n\nfixture: A  \n"), ["fixture: A"]);
  });
});
