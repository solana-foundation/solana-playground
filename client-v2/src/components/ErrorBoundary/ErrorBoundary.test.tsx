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
  const {
    isChunkLoadError,
    isStaleChunkError,
    STALE_RELEASE_MESSAGE: message,
  } = await importOriginal<typeof import("@/shared/lib/stale-release")>();
  return {
    isChunkLoadError,
    isStaleChunkError,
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
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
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

const chunkError = () => {
  const error = new Error("Loading chunk 812 failed.");
  error.name = "ChunkLoadError";
  return error;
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
  renderWith(chunkError());

  expect(recover).toHaveBeenCalledOnce();
  expect(logged.entries).toEqual([
    expect.objectContaining({
      ns: "app:panel",
      level: "warn",
      report: false,
      context: expect.objectContaining({ outcome: "reload" }),
    }),
  ]);
});

it("should say a reload is needed when the page did not reload for it", () => {
  recover.mockReturnValueOnce({
    outcome: "notice",
    reason: "reloaded-recently",
    first: true,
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

it("should leave a chunk that failed offline to its fallback's Refresh", () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  recover.mockReturnValueOnce({ outcome: "offline" } as never);

  renderWith(chunkError());

  expect(screen.queryByText(STALE_RELEASE_MESSAGE)).toBeNull();
  expect(screen.getByRole("button", { name: /^refresh$/i })).toBeTruthy();
});

it("should say a reload is needed for a removed chunk a panel hands it", () => {
  render(
    <TooltipProvider>
      <ErrorBoundary>
        {{ error: chunkError(), refresh: async () => {} }}
      </ErrorBoundary>
    </TooltipProvider>
  );

  expect(screen.getByText(STALE_RELEASE_MESSAGE)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^refresh$/i })).toBeNull();
});

it("should leave a chunk a panel hands it offline to its fallback's Refresh", () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);

  render(
    <TooltipProvider>
      <ErrorBoundary>
        {{ error: chunkError(), refresh: async () => {} }}
      </ErrorBoundary>
    </TooltipProvider>
  );

  expect(screen.queryByText(STALE_RELEASE_MESSAGE)).toBeNull();
  expect(screen.getByRole("button", { name: /^refresh$/i })).toBeTruthy();
});
