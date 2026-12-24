// The keypair backup line and its two answers.
import { Button } from "@solana/ui/button";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import BaseBackupLine from "./BaseBackupLine";

describe("BaseBackupLine", () => {
  it("names the network, holds the Save keypair it is given and passes Not now on", () => {
    const onSave = vi.fn();
    const onDismiss = vi.fn();
    render(
      <BaseBackupLine
        cluster="devnet"
        save={
          <Button size="sm" variant="raised" onClick={onSave}>
            Save keypair
          </Button>
        }
        onDismiss={onDismiss}
      />
    );

    expect(screen.getByLabelText("Keypair backup").textContent).toContain(
      "Your program on devnet is tied to this browser's Playground wallet."
    );
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Save keypair",
      "Not now",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Save keypair" }));
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(onSave).toHaveBeenCalledOnce();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("draws Not now quiet, so Save keypair reads as the action", () => {
    render(
      <BaseBackupLine
        cluster="devnet"
        save={
          <Button size="sm" variant="raised">
            Save keypair
          </Button>
        }
        onDismiss={vi.fn()}
      />
    );
    const variant = (name: string) =>
      screen.getByRole("button", { name }).getAttribute("data-variant");

    expect(variant("Not now")).toBe("ghost");
    expect(variant("Save keypair")).not.toBe("ghost");
  });
});
