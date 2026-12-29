import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DefaultTheme } from "styled-components";
import { ThemeProvider } from "styled-components";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PgWallet } from "../../../utils";
import { AccountsHeldError } from "../../../utils/wallet/accounts-held";
import { RemovalNotSavedError } from "../../../utils/wallet/removal-not-saved";
import { Remove } from "./Remove";

// The utils barrel needs build-time globals the unit runner does not define.
vi.mock("../../../utils", () => ({
  PgWallet: {
    accounts: [],
    currentIndex: 0,
    export: vi.fn(),
    remove: vi.fn(),
    hasKeysInPage: vi.fn(),
  },
}));

// The key page's panel, as the dialog sees it: a button that reports busy
vi.mock("../KeyPanel", () => ({
  KeyPanel: (props: {
    publicKey?: string;
    name?: string;
    onBusy?: (busy: boolean) => void;
  }) => (
    <button
      type="button"
      data-public-key={props.publicKey}
      data-name={props.name}
      onClick={() => props.onBusy?.(true)}
    >
      Save keypair (panel)
    </button>
  ),
}));

vi.mock("@/widgets/overlays", () => ({
  useBlockDismiss: () => () => () => {},
  DsModalFrame: ({
    children,
    buttonProps,
  }: {
    children: React.ReactNode;
    buttonProps: {
      text: string;
      onSubmit?: () => unknown;
      disabled?: boolean;
      isHeld?: boolean;
    };
  }) => (
    <div>
      {children}
      <button
        type="button"
        disabled={buttonProps.disabled || buttonProps.isHeld}
        // The real frame shows what a submit throws
        onClick={() =>
          void Promise.resolve(buttonProps.onSubmit?.()).catch(() => {})
        }
      >
        {buttonProps.text}
      </button>
    </div>
  ),
}));

const theme = {
  colors: { default: { textSecondary: "gray" } },
  font: { code: { size: { small: "12px" } } },
} as unknown as DefaultTheme;

const renderRemove = () =>
  render(
    <ThemeProvider theme={theme}>
      <Remove />
    </ThemeProvider>
  );

const CURRENT = {
  name: "Mine",
  publicKey: "9ohTQmMgo8uYEG8DgZn2bTt1Km6WGnBUa7UNAqC3odC",
};

const setAccounts = (accounts: typeof CURRENT[]) =>
  Object.defineProperty(PgWallet, "accounts", {
    value: accounts,
    configurable: true,
    writable: true,
  });

beforeEach(() => {
  setAccounts([CURRENT]);
  vi.mocked(PgWallet.hasKeysInPage).mockReturnValue(false);
});
afterEach(() => {
  vi.clearAllMocks();
});

describe("wallet Remove", () => {
  it("saves the keypair from the page under the local provider", async () => {
    vi.mocked(PgWallet.hasKeysInPage).mockReturnValue(true);
    renderRemove();

    fireEvent.click(screen.getByRole("button", { name: "Save keypair" }));

    await waitFor(() => expect(PgWallet.export).toHaveBeenCalledOnce());
    expect(
      screen.queryByRole("button", { name: "Save keypair (panel)" })
    ).toBeNull();
  });

  it("offers the current account's file from the key page's panel under the key-origin provider", () => {
    renderRemove();

    const save = screen.getByRole("button", { name: "Save keypair (panel)" });
    expect(save.dataset.publicKey).toBe(CURRENT.publicKey);
    expect(save.dataset.name).toBe(CURRENT.name);
    expect(screen.queryByRole("button", { name: "Save keypair" })).toBeNull();
  });

  it("holds Remove while the panel saves the key file", () => {
    renderRemove();
    const remove = screen.getByRole("button", { name: "Remove" });
    expect(remove.hasAttribute("disabled")).toBe(false);

    fireEvent.click(
      screen.getByRole("button", { name: "Save keypair (panel)" })
    );

    expect(remove.hasAttribute("disabled")).toBe(true);
    fireEvent.click(remove);
    expect(PgWallet.remove).not.toHaveBeenCalled();
  });

  it("offers no file when there is no current account", () => {
    setAccounts([]);
    renderRemove();

    expect(screen.queryByRole("button", { name: /Save keypair/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it.each([
    { provider: "local", inPage: true },
    { provider: "key-origin", inPage: false },
  ])(
    "saves no keypair while the removal runs under the $provider provider: the current account is another one by then",
    async ({ inPage }) => {
      vi.mocked(PgWallet.hasKeysInPage).mockReturnValue(inPage);
      let refuse: (error: Error) => void = () => {};
      vi.mocked(PgWallet.remove).mockReturnValue(
        new Promise((_, reject) => {
          refuse = reject;
        })
      );
      renderRemove();
      const save = () =>
        screen.getByRole<HTMLButtonElement>("button", {
          name: /^Save keypair/,
        });
      expect(save().disabled).toBe(false);

      fireEvent.click(screen.getByRole("button", { name: "Remove" }));

      expect(save().disabled).toBe(true);
      fireEvent.click(save());
      expect(PgWallet.export).not.toHaveBeenCalled();

      // Refused before anything was removed: the dialog asks as before
      refuse(new AccountsHeldError());
      await waitFor(() => expect(save().disabled).toBe(false));
      expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
    }
  );

  it("offers only Close once the removal was not saved, so a second press removes no other account", async () => {
    vi.mocked(PgWallet.remove).mockRejectedValue(new RemovalNotSavedError());
    renderRemove();

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));

    const close = await screen.findByRole("button", { name: "Close" });
    expect(screen.getAllByRole("button")).toEqual([close]);
    expect(screen.queryByText(/Are you sure/)).toBeNull();
    fireEvent.click(close);
    expect(PgWallet.remove).toHaveBeenCalledOnce();
  });
});
