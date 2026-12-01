import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { STALE_RELEASE_MESSAGE } from "@/shared/lib/stale-release";

import { BaseStaleReleaseCallout } from "./StaleReleaseCallout";

it("should say a new version is out and reload on Reload page", () => {
  const reload = vi.fn();
  render(<BaseStaleReleaseCallout reload={reload} />);

  expect(screen.getByText(STALE_RELEASE_MESSAGE).textContent).toBe(
    STALE_RELEASE_MESSAGE
  );
  fireEvent.click(screen.getByRole("button", { name: "Reload page" }));
  expect(reload).toHaveBeenCalledOnce();
});
