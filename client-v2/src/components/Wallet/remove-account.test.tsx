import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { DefaultTheme } from "styled-components";
import { ThemeProvider } from "styled-components";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PgConnection, PgWallet, PgWeb3 } from "../../utils";
import type { WalletAccount } from "../../utils/wallet/types";
import { WalletName } from "./Wallet";

// `utils/settings.ts` reads this build-time global as the barrel loads
vi.hoisted(() => {
  vi.stubGlobal("GLOBAL_SETTINGS", { default: {} });
});
// The wasm packages are built separately and absent from a plain checkout
vi.mock("../../utils/package", () => ({ PgPackage: {} }));

/** The menu under test reads no theme value */
const theme = {} as DefaultTheme;

const accountNamed = (name: string): WalletAccount => {
  const keypair = PgWeb3.Keypair.generate();
  return {
    kp: Array.from(keypair.secretKey),
    name,
    publicKey: keypair.publicKey.toBase58(),
  };
};

/** Below the test's own 5 s, above the default 1 s a loaded runner can miss */
const PATIENT = { timeout: 4000 };

/** The menu's button once it names `account` and no menu is open */
const triggerNaming = (account: string) =>
  waitFor(() => {
    expect(screen.queryByRole("menu")).toBeNull();
    return screen.getByRole("button", {
      name: (label) => label.startsWith(`${account} - `),
    });
  }, PATIENT);

const openAccounts = async (current: string) => {
  const trigger = await triggerNaming(current);
  trigger.focus();
  fireEvent.click(trigger);
  await screen.findByRole("menu", {}, PATIENT);
  return screen.getAllByRole("menuitem");
};

describe("removing a wallet account", () => {
  let wallet: Awaited<ReturnType<typeof PgWallet.init>>;

  beforeEach(async () => {
    localStorage.clear();
    // The wallet's `balance` subscribes to these, which exist only once the
    // connection is initialized, and that would reach for the network
    const never = () => ({ dispose: () => undefined });
    Object.assign(PgConnection, {
      onDidChangeCurrent: never,
      onDidChangeIsConnected: never,
    });
    wallet = await PgWallet.init();
  });

  afterEach(() => {
    wallet.dispose();
    localStorage.clear();
  });

  it.each([
    { names: ["first", "second"], removed: "first", left: ["second"] },
    { names: ["first", "second"], removed: "second", left: ["first"] },
    {
      names: ["first", "second", "third"],
      removed: "first",
      left: ["second", "third"],
    },
    {
      names: ["first", "second", "third"],
      removed: "second",
      left: ["first", "third"],
    },
    {
      names: ["first", "second", "third"],
      removed: "third",
      left: ["first", "second"],
    },
  ])(
    "lists only $left once $removed of $names is removed, and switches to each",
    async ({ names, removed, left }) => {
      // Through `update`, so this list is the one last told: only then does
      // a list `remove` cut in place go unnoticed
      PgWallet.update({
        accounts: names.map(accountNamed),
        currentIndex: names.indexOf(removed),
        state: "pg",
      });
      render(
        <ThemeProvider theme={theme}>
          <WalletName />
        </ThemeProvider>
      );
      await triggerNaming(removed);

      await act(() => PgWallet.remove());

      // The last account left becomes the current one
      let current = left[left.length - 1];
      for (const [index, name] of left.entries()) {
        const items = await openAccounts(current);
        expect(items.map((item) => item.textContent?.split(" - ")[0])).toEqual(
          left
        );
        fireEvent.click(items[index]);
        await triggerNaming(name);
        current = name;
      }
    }
  );

  it.each([2, -1])("changes nothing at index %i of two", async (index) => {
    PgWallet.update({
      accounts: ["first", "second"].map(accountNamed),
      currentIndex: 0,
      state: "pg",
    });

    await PgWallet.remove(index);

    expect(PgWallet.accounts.map(({ name }) => name)).toEqual([
      "first",
      "second",
    ]);
    expect(PgWallet.currentIndex).toBe(0);
  });
});
