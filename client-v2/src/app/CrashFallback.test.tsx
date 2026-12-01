import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { LoggerErrorBoundary } from "@/shared/lib/logger";
import { STALE_RELEASE_MESSAGE } from "@/shared/lib/stale-release";

import { CrashFallback } from "./CrashFallback";

const Crash = (): never => {
  throw new Error("render failed");
};

it("should name the app and offer a reload when a render throws", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const reload = vi.fn();
  render(
    <LoggerErrorBoundary fallback={<CrashFallback reload={reload} />}>
      <Crash />
    </LoggerErrorBoundary>
  );

  expect(screen.getByRole("alert").textContent).toContain(
    "Playground stopped for a reason we can't name. Reload the page."
  );
  fireEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect(reload).toHaveBeenCalledOnce();
});

it("should say a new version is out when the old one's chunk is gone", () => {
  const reload = vi.fn();
  render(<CrashFallback isStale reload={reload} />);

  expect(screen.getByRole("alert").textContent).toContain(
    STALE_RELEASE_MESSAGE
  );
  fireEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect(reload).toHaveBeenCalledOnce();
});
