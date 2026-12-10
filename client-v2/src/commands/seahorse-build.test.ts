// Spec client-v2-layout: after its removal Seahorse gets no handling of its
// own: its Python is a file the build server does not take. Outside
// `commands/build/`, whose folder name the spec-coverage gate skips.
import { afterEach, describe, expect, it, vi } from "vitest";

// `utils/settings.ts` reads this boot-time global as the barrel loads
vi.hoisted(() => {
  vi.stubGlobal("GLOBAL_SETTINGS", { default: {} });
});
// The wasm packages are built separately and absent from a plain checkout
vi.mock("@/utils/package", () => ({ PgPackage: {} }));

import "../globals/language";

import {
  PgExplorer,
  PgGlobal,
  PgProgramInfo,
  PgServer,
  PgSettings,
  PgTerminal,
} from "../utils";
import { build } from "./build/build";

const PYTHON = "from seahorse.prelude import *";

afterEach(() => vi.restoreAllMocks());

describe("client-v2-layout: Building a Seahorse project", () => {
  it("refuses it as a src/ with no Rust source, asking nothing of the server", async () => {
    // `PgSettings` defines its getters in `init`, which no test runs; the
    // build reads only this setting before it refuses
    Object.assign(PgSettings, { experimental: { unstable: false } });
    vi.spyOn(PgExplorer, "getFileContent").mockReturnValue(undefined);
    vi.spyOn(PgExplorer, "files", "get").mockReturnValue({
      "/p/src/fizzbuzz.py": { content: PYTHON },
    } as never);
    vi.spyOn(PgExplorer, "getCurrentSrcPath").mockReturnValue("/p/src/");
    vi.spyOn(PgGlobal, "update").mockImplementation(() => {});
    vi.spyOn(PgTerminal, "println").mockResolvedValue(undefined);
    vi.spyOn(PgProgramInfo, "getPkStr").mockReturnValue("Pk11111111111111");
    vi.spyOn(PgProgramInfo, "update").mockImplementation(() => {});
    const server = vi.spyOn(PgServer, "build");

    await expect(
      (build.handle as (input: { signal: AbortSignal }) => Promise<unknown>)({
        signal: new AbortController().signal,
      })
    ).rejects.toThrow("Couldn't find any Rust files.");
    expect(server).not.toHaveBeenCalled();
  });
});
