import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { FC } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initLogger, memoryProvider, resetLogger } from "@/shared/lib/logger";

// The `utils` barrel needs a booted app; the bar uses the explorer, the
// commands and the view's toast
const utils = vi.hoisted(() => ({
  ExplorerLimitError: class extends Error {},
  createItem: vi.fn(),
  setToast: vi.fn(),
}));
vi.mock("@/utils", () => ({
  ExplorerLimitError: utils.ExplorerLimitError,
  PgCommand: { test: { execute: vi.fn() } },
  PgCommon: { joinPaths: (...parts: string[]) => parts.join("/") },
  PgConnection: { onDidChangeCluster: vi.fn() },
  PgExplorer: { createItem: utils.createItem, PATHS: { SRC_DIRNAME: "src" } },
  PgView: { setToast: utils.setToast },
}));
vi.mock("@/hooks", () => ({ useRenderOnChange: () => undefined }));
vi.mock("@/features/docs-link", () => ({ RunButton: () => <span /> }));

import ClientProjectBar from "./ClientProjectBar";

let logs: ReturnType<typeof memoryProvider>;
beforeEach(() => {
  logs = memoryProvider();
  initLogger({ providers: [logs] });
});
afterEach(() => {
  resetLogger();
  vi.clearAllMocks();
});

/** What the last toast put on screen */
const toastText = () => {
  const [Toast] = utils.setToast.mock.calls.at(-1) as [FC];
  return render(<Toast />).container.textContent;
};

describe("ClientProjectBar", () => {
  it("shows a program refused by a limit as its rule, not as a failure", async () => {
    const rule = "A project can hold at most 100 files.";
    utils.createItem.mockRejectedValue(new utils.ExplorerLimitError(rule));
    render(<ClientProjectBar />);

    fireEvent.click(screen.getByRole("button", { name: /add program/i }));

    await waitFor(() => expect(utils.setToast).toHaveBeenCalledTimes(1));
    expect(toastText()).toBe(rule);
    expect(logs.entries).toEqual([]);
  });

  it("hands any other failure to the button's failure handler", async () => {
    utils.createItem.mockRejectedValue(new Error("disk"));
    render(<ClientProjectBar />);

    fireEvent.click(screen.getByRole("button", { name: /add program/i }));

    // `reportButtonFailure` takes it: logged under `ui:button`, toasted there
    await waitFor(() =>
      expect(logs.entries.map((e) => e.ns)).toEqual(["ui:button"])
    );
    expect(utils.setToast).not.toHaveBeenCalled();
  });
});
