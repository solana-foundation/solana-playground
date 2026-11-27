import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { initLogger, memoryProvider, resetLogger } from "@/shared/lib/logger";
import { TooltipProvider } from "@/shared/ui/tooltip";

import ErrorBoundary from "./ErrorBoundary";

// The `hooks` and `Loading` barrels pull in the `utils` one, which cannot load
// under jsdom; only `ThrowError` uses them, and no test here reaches it
vi.mock("./ThrowError", () => ({ default: () => undefined }));

const recover = vi.hoisted(() => vi.fn(() => "reload"));
vi.mock("@/shared/lib/stale-release", async (importOriginal) => {
  const { isChunkLoadError } = await importOriginal<
    typeof import("@/shared/lib/stale-release")
  >();
  return { isChunkLoadError, recoverFromStaleRelease: recover };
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

it("should leave any other failure to its fallback", () => {
  renderWith(new Error("view broke"));

  expect(recover).not.toHaveBeenCalled();
  expect(logged.entries).toEqual([]);
  expect(screen.getByRole("button", { name: /refresh/i })).toBeTruthy();
});
