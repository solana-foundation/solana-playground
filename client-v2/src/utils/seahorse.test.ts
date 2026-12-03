// The Playground builds no Seahorse programs (OpenSpec `remove-seahorse`);
// it still recognises one so an import can say why it is refused
import { describe, expect, it, vi } from "vitest";

import { anchor } from "../frameworks/anchor/anchor";
import { PgFramework } from "./framework";
import { isSeahorse, SEAHORSE_REFUSED } from "./seahorse";

// The framework as declared: `createFramework` pulls in the utils barrel
vi.mock("../frameworks/create", () => ({
  createFramework: <T>(framework: T) => framework,
}));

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

  it("is not taken for Anchor, so Export keeps its Python", async () => {
    expect(
      await anchor.getIsCurrent([
        ["src/fizzbuzz.py", "from seahorse.prelude import *"],
        ["programs/fizzbuzz/src/lib.rs", "#[program]\nmod fizzbuzz {}"],
      ])
    ).toBe(false);
  });

  it("knows Seahorse by its prelude, not by any Python file", () => {
    expect(isSeahorse([["src/a.py", "from seahorse.prelude import *"]])).toBe(
      true
    );
    expect(isSeahorse([["scripts/fuzz.py", "import os"]])).toBe(false);
    expect(isSeahorse([["src/lib.rs", "// seahorse.prelude"]])).toBe(false);
  });
});
