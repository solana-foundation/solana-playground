import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { initLogger, memoryProvider, resetLogger } from "@/shared/lib/logger";
import { STALE_RELEASE_MESSAGE } from "@/shared/lib/stale-release";
import { TooltipProvider } from "@/shared/ui/tooltip";

import ErrorBoundary from "./ErrorBoundary";

// The `hooks` and `Loading` barrels pull in the `utils` one, which cannot load
// under jsdom; only `ThrowError` uses them, and no test here reaches it
vi.mock("./ThrowError", () => ({ default: () => undefined }));

const recover = vi.hoisted(() => vi.fn(() => ({ outcome: "reload" as const })));
vi.mock("@/shared/lib/stale-release", async (importOriginal) => {
  const { isChunkLoadError, STALE_RELEASE_MESSAGE: message } =
    await importOriginal<typeof import("@/shared/lib/stale-release")>();
  return {
    isChunkLoadError,
    STALE_RELEASE_MESSAGE: message,
    recoverFromStaleRelease: recover,
  };
});

let logged: ReturnType<typeof memoryProvider>;
beforeEach(() => {
  recover.mockClear();
  logged = memoryProvider();
  initLogger({ providers: [logged] });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  resetLogger();
  vi.restoreAllMocks();
});

const throwing = (error: Error) => {
  const Thrower = (): never => {
    throw error;
  };
  return Thrower;
};

const renderWith = (error: Error) => {
  const Thrower = throwing(error);
  render(
    <TooltipProvider>
      <ErrorBoundary>
        <Thrower />
      </ErrorBoundary>
    </TooltipProvider>
  );
};

it("should reload the page for a view whose chunk a deploy removed", () => {
  const error = new Error("Loading chunk 812 failed.");
  error.name = "ChunkLoadError";

  renderWith(error);

  expect(recover).toHaveBeenCalledOnce();
  expect(logged.entries).toEqual([
    expect.objectContaining({
      ns: "app:panel",
      level: "warn",
      report: false,
      context: { outcome: "reload" },
    }),
  ]);
});

it("should say a reload is needed when the page did not reload for it", () => {
  recover.mockReturnValueOnce({
    outcome: "notice",
    reason: "reloaded-recently",
  } as never);

  renderWith(new Error("Loading CSS chunk 1076 failed."));

  expect(screen.getByText(STALE_RELEASE_MESSAGE)).toBeTruthy();
  expect(screen.getByRole("button", { name: /reload page/i })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^refresh$/i })).toBeNull();
});

it("should leave any other failure to its fallback", () => {
  renderWith(new Error("view broke"));

  expect(recover).not.toHaveBeenCalled();
  expect(logged.entries).toEqual([]);
  expect(screen.getByRole("button", { name: /refresh/i })).toBeTruthy();
});
