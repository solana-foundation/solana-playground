import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/shared/ui/tooltip";

import BaseProgramCloses from "./BaseProgramCloses";

const draw = (isWarning: boolean) =>
  render(
    <TooltipProvider>
      <BaseProgramCloses date="11 Dec" isWarning={isWarning} />
    </TooltipProvider>
  );

describe("A Kora program shows when it closes", () => {
  beforeAll(() => {
    // Radix's popper measures with it; jsdom has none
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
  });

  it("reads Closes with the date under the fixed id", () => {
    draw(false);
    const badge = document.getElementById("flow-program-closes");
    expect(badge?.textContent).toBe("Closes 11 Dec");
    expect(badge?.getAttribute("data-warning")).toBeNull();
  });

  it("says why on hover", async () => {
    draw(false);
    await userEvent.hover(screen.getByText("Closes 11 Dec"));
    expect(
      (await screen.findAllByText("Closes after 7 days with no transactions."))
        .length
    ).toBeGreaterThan(0);
  });

  it("says why on keyboard focus", async () => {
    draw(false);
    await userEvent.tab();
    expect(document.activeElement?.id).toBe("flow-program-closes");
    expect(
      (await screen.findAllByText("Closes after 7 days with no transactions."))
        .length
    ).toBeGreaterThan(0);
  });

  it("marks the warning with an icon that has a name, not by colour alone", () => {
    draw(true);
    expect(screen.getByRole("img", { name: "Closes soon" })).toBeTruthy();
  });

  it("has no warning icon before that", () => {
    draw(false);
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("reads as a warning from 2 days before", () => {
    draw(true);
    expect(
      document
        .getElementById("flow-program-closes")
        ?.getAttribute("data-warning")
    ).toBe("true");
  });
});
