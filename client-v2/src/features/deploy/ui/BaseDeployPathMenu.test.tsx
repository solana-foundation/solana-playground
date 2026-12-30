import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { BaseDeployPathMenuProps } from "./BaseDeployPathMenu";
import BaseDeployPathMenu from "./BaseDeployPathMenu";

const KORA_HINT =
  "Solana's devnet paymaster pays the rent. Closes after 7 days with no transactions.";

const menu = (over: Partial<BaseDeployPathMenuProps>) => {
  const props: BaseDeployPathMenuProps = {
    path: over.path ?? "kora",
    redeploy: over.redeploy ?? false,
    locked: over.locked,
    isSignedIn: over.isSignedIn ?? true,
    ownCost: "ownCost" in over ? over.ownCost : "0.9",
    onPick: over.onPick ?? vi.fn(),
    onOpen: over.onOpen ?? vi.fn(),
  };
  render(<BaseDeployPathMenu {...props} />);
  return props;
};

const open = async () => {
  await userEvent.click(
    screen.getByRole("button", { name: "Change who pays" })
  );
  await screen.findByRole("menu");
};

const item = (name: string) => {
  const found = screen
    .getAllByRole("menuitemradio")
    .find((i) => i.textContent?.startsWith(name));
  if (!found) throw new Error(`no item starts with ${name}`);
  return found;
};

describe("BaseDeployPathMenu", () => {
  it("draws Change with its aria-label and nothing else until pressed", () => {
    menu({});
    expect(
      screen.getByRole("button", { name: "Change who pays" }).textContent
    ).toBe("Change");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens a menu of two radio items, the current one checked, with the spec's words", async () => {
    const props = menu({});
    await open();

    expect(screen.getByRole("menu")).toBeTruthy();
    const items = screen.getAllByRole("menuitemradio");
    expect(items.map((i) => i.getAttribute("aria-checked"))).toEqual([
      "true",
      "false",
    ]);
    expect(items[0]?.textContent).toBe(`Deploy free with Kora${KORA_HINT}`);
    expect(items[1]?.textContent).toBe(
      "Deploy with your own walletYour wallet pays about 0.9 SOL in rent and keeps the upgrade authority."
    );
    expect(props.onOpen).toHaveBeenCalledOnce();
  });

  it("says Upgrade for an existing program", async () => {
    menu({ redeploy: true });
    await open();
    expect(item("Upgrade free with Kora")).toBeTruthy();
    expect(item("Upgrade with your own wallet")).toBeTruthy();
  });

  it("leaves the amount out while the cost is unknown", async () => {
    menu({ ownCost: undefined });
    await open();
    expect(item("Deploy with your own wallet").textContent).toContain(
      "Your wallet pays rent and keeps the upgrade authority."
    );
  });

  describe("client-v2-deploy: Signed out", () => {
    it("ends the Kora description with the sign-in line", async () => {
      menu({ isSignedIn: false, path: "own_sol" });
      await open();
      expect(item("Deploy free with Kora").textContent).toBe(
        `Deploy free with Kora${KORA_HINT} Asks you to sign in with GitHub.`
      );
      expect(
        item("Deploy with your own wallet").getAttribute("aria-checked")
      ).toBe("true");
    });
  });

  describe("client-v2-deploy: Redeploy of a Kora program", () => {
    it("disables own SOL with the paymaster reason and keeps Kora checked", async () => {
      menu({
        redeploy: true,
        locked: { path: "own_sol", holder: "paymaster" },
      });
      await open();
      const own = item("Upgrade with your own wallet");
      expect(own.getAttribute("aria-disabled")).toBe("true");
      expect(own.textContent).toContain(
        "The Kora paymaster holds this program's upgrade authority. To use your own wallet, deploy it as a new program."
      );
      expect(item("Upgrade free with Kora").getAttribute("aria-checked")).toBe(
        "true"
      );
    });

    it("disables Kora with the wallet reason for a program the wallet holds", async () => {
      menu({
        redeploy: true,
        locked: { path: "kora", holder: "wallet" },
        path: "own_sol",
      });
      await open();
      const kora = item("Upgrade free with Kora");
      expect(kora.getAttribute("aria-disabled")).toBe("true");
      expect(kora.textContent).toContain(
        "Your wallet holds this program's upgrade authority, so upgrades use your own SOL."
      );
    });
  });

  describe("client-v2-deploy: Program someone else holds", () => {
    it.each([
      [
        "other",
        "Neither the Kora paymaster nor your wallet holds this program's upgrade authority.",
      ],
      [
        "none",
        "This program has no upgrade authority, so nobody can upgrade it.",
      ],
    ] as const)(
      "disables Kora with the reason for %s",
      async (holder, reason) => {
        menu({
          redeploy: true,
          locked: { path: "kora", holder },
          path: "own_sol",
        });
        await open();
        const kora = item("Upgrade free with Kora");
        expect(kora.getAttribute("aria-disabled")).toBe("true");
        expect(kora.textContent).toBe(`Upgrade free with Kora${reason}`);
      }
    );
  });

  it("passes the pick on and closes the menu", async () => {
    const props = menu({});
    await open();
    await userEvent.click(item("Deploy with your own wallet"));
    expect(props.onPick).toHaveBeenCalledExactlyOnceWith("own_sol");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("passes no pick for a locked item", async () => {
    const props = menu({
      redeploy: true,
      locked: { path: "own_sol", holder: "paymaster" },
    });
    await open();
    await userEvent.click(item("Upgrade with your own wallet"));
    expect(props.onPick).not.toHaveBeenCalled();
  });
});
