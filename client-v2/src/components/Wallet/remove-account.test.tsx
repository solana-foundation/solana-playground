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

import { ModalHost } from "@/widgets/overlays";

import { PgConnection, PgView, PgWallet, PgWeb3 } from "../../utils";
import { RemovalNotSavedError } from "../../utils/wallet/removal-not-saved";
import type { WalletAccount } from "../../utils/wallet/types";
import { Remove } from "./Modals/Remove";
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

/** Above the default 1 s, which a loaded runner can miss */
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

/** A test of many such waits needs more than the default 5 s in all */
const LONG_TEST_MS = 20_000;

/** From here on neither store takes the wallet; IndexedDB is absent in jsdom */
const refuseWrites = () =>
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });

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
    vi.restoreAllMocks();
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
    },
    LONG_TEST_MS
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

  it("advises no key export when a removal is not saved, though the wallet's own save fails too", async () => {
    PgWallet.releaseNotices();
    // Loaded now, so a toast asked for below shows without a wait of its own
    await import("../../entities/wallet");
    const setToast = vi.spyOn(PgView, "setToast");
    PgWallet.update({
      accounts: ["first", "second"].map(accountNamed),
      currentIndex: 0,
      state: "pg",
    });
    // Let the save of these two land before storage starts to refuse
    await waitFor(() =>
      expect(localStorage.getItem("wallet")).toContain("second")
    );
    const setItem = refuseWrites();

    await expect(PgWallet.remove()).rejects.toThrow(RemovalNotSavedError);
    // The removal's save, then the wallet's own, which runs in a timer
    const walletSaves = () =>
      setItem.mock.calls.filter(([key]) => key === "wallet");
    await waitFor(() => expect(walletSaves()).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(setToast).not.toHaveBeenCalled();
    // A later change that is not saved is still told
    PgWallet.add({ keypair: PgWeb3.Keypair.generate() });
    await waitFor(() => expect(setToast).toHaveBeenCalledOnce());
  });

  describe("wallet-storage: A second removal cannot be stored", () => {
    it("says so in the dialog each time, and leaves only Close", async () => {
      PgWallet.update({
        accounts: ["first", "second", "third"].map(accountNamed),
        currentIndex: 0,
        state: "pg",
      });
      render(<ModalHost />);
      refuseWrites();

      for (const left of [["second", "third"], ["second"]]) {
        act(() => void PgView.setModal(Remove));
        fireEvent.click(await screen.findByRole("button", { name: "Remove" }));

        const alert = await screen.findByRole("alert", {}, PATIENT);
        expect(alert.textContent).toBe(
          "The removal could not be saved. The account may be back when you reload the page."
        );
        expect(PgWallet.accounts.map(({ name }) => name)).toEqual(left);
        for (const name of ["Remove", "Cancel", /Save keypair/]) {
          expect(screen.queryByRole("button", { name })).toBeNull();
        }

        // The footer's; the header has a Close too
        const closes = screen.getAllByRole("button", { name: "Close" });
        fireEvent.click(closes[closes.length - 1]);
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      }
    });
  });
});
