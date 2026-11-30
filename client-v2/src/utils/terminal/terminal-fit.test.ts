import { afterEach, describe, expect, it, vi } from "vitest";
import { FitAddon } from "xterm-addon-fit";

import { PgTerm } from "./terminal";
import type { CommandManager } from "./types";

/** No commands: fitting reads none */
const COMMANDS: CommandManager = {
  getNames: () => [],
  getCompletions: () => ({}),
  execute: async () => undefined,
  stop: () => undefined,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PgTerm.fit", () => {
  it("keeps its size while the console is collapsed", () => {
    vi.spyOn(FitAddon.prototype, "proposeDimensions").mockReturnValue({
      cols: 80,
      rows: 1,
    });
    const fit = vi.spyOn(FitAddon.prototype, "fit");

    new PgTerm(COMMANDS).fit();

    expect(fit).not.toHaveBeenCalled();
  });

  // A hidden or detached container computes its height and width as "auto"
  // or "", so the addon proposes NaN, and xterm's resize throws "This API only
  // accepts integers" (Sentry SOLANA-PLAYGROUND-B).
  it.each([
    { cols: Number.NaN, rows: 24 },
    { cols: 80, rows: Number.NaN },
    { cols: Number.POSITIVE_INFINITY, rows: 24 },
    { cols: 80.5, rows: 24 },
  ])("skips a size the container cannot measure: $cols x $rows", (dims) => {
    vi.spyOn(FitAddon.prototype, "proposeDimensions").mockReturnValue(dims);
    const fit = vi.spyOn(FitAddon.prototype, "fit");

    new PgTerm(COMMANDS).fit();

    expect(fit).not.toHaveBeenCalled();
  });

  it("fits once there is room for two rows", () => {
    vi.spyOn(FitAddon.prototype, "proposeDimensions").mockReturnValue({
      cols: 80,
      rows: 2,
    });
    const fit = vi
      .spyOn(FitAddon.prototype, "fit")
      .mockImplementation(() => {});

    new PgTerm(COMMANDS).fit();

    expect(fit).toHaveBeenCalledOnce();
  });
});
