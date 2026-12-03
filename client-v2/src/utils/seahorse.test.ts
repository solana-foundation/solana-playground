// Seahorse was removed (OpenSpec `remove-seahorse`); its code is still
// recognised so an import can say why it is refused
import { describe, expect, it } from "vitest";

import { PgFramework } from "./framework";
import { isSeahorse, SEAHORSE_REFUSED } from "./seahorse";

describe("utils/seahorse", () => {
  it("project-without-program: A Seahorse repository", async () => {
    await expect(
      PgFramework.convertToPlaygroundLayout([
        ["Anchor.toml", "[programs.localnet]"],
        ["programs/hello/src/lib.rs", "use anchor_lang::prelude::*;"],
        ["programs_py/hello.py", "from seahorse.prelude import *"],
        ["tests/hello.ts", "a"],
      ])
    ).rejects.toMatchObject({
      message: SEAHORSE_REFUSED,
      reason: "unsupported",
    });
  });

  it("knows Seahorse by its prelude, not by any Python file", () => {
    expect(isSeahorse([["src/a.py", "from seahorse.prelude import *"]])).toBe(
      true
    );
    expect(isSeahorse([["scripts/fuzz.py", "import os"]])).toBe(false);
    expect(isSeahorse([["src/lib.rs", "// seahorse.prelude"]])).toBe(false);
  });
});
