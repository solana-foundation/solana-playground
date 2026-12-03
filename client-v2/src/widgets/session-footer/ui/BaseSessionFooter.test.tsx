import { Menu } from "@solana/ui/menu";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { SidebarProvider } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";

import type { AccountView } from "../model/account";
import BaseSessionFooter from "./BaseSessionFooter";

// The stock Sidebar reads the viewport through `matchMedia`, which jsdom lacks
beforeAll(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
});
afterAll(() => {
  vi.unstubAllGlobals();
});

/** Every field named: an explicit copy, not a spread over a base */
const view = (fields: Partial<AccountView>): AccountView => ({
  session: fields.session ?? { status: "idle" },
  wallet: fields.wallet ?? null,
  cluster: fields.cluster ?? { name: "devnet", down: false },
  sending: fields.sending ?? false,
  online: fields.online ?? true,
  canFund: fields.canFund ?? false,
});

const MENU = (
  <Menu.Portal>
    <Menu.Positioner>
      <Menu.Popup>
        <Menu.Item>Item</Menu.Item>
      </Menu.Popup>
    </Menu.Positioner>
  </Menu.Portal>
);

const draw = (props: {
  account: AccountView;
  onCancelSignIn?: () => void;
  onMenuOpenChange?: (open: boolean) => void;
}) =>
  render(
    <TooltipProvider>
      <SidebarProvider>
        <BaseSessionFooter
          account={props.account}
          status={<p>status row</p>}
          onCancelSignIn={props.onCancelSignIn ?? vi.fn()}
          onMenuOpenChange={props.onMenuOpenChange ?? vi.fn()}
          menu={MENU}
        />
      </SidebarProvider>
    </TooltipProvider>
  );

// The network indicator is tested in `widgets/status` (`BaseStatus.test.tsx`)
it("draws the status row over the account row", () => {
  draw({ account: view({}) });
  const status = screen.getByText("status row");
  const account = screen.getByRole("button", { name: "Account, signed out" });
  expect(
    status.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
});

it("opens the account menu from the account row and reports it", async () => {
  const onMenuOpenChange = vi.fn();
  draw({ account: view({}), onMenuOpenChange });
  await userEvent.click(
    screen.getByRole("button", { name: "Account, signed out" })
  );
  expect(await screen.findByRole("menuitem", { name: "Item" })).toBeTruthy();
  // Base UI adds the event's details after the flag
  expect(onMenuOpenChange).toHaveBeenCalledWith(true, expect.anything());
});

const WALLET = {
  address: "7Hq5aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaXk2P",
  balance: 2.4,
  name: null,
};

it("shows the name over the @login on the account row, and no wallet", () => {
  draw({
    account: view({
      session: {
        status: "signed-in",
        user: { name: "Tester", login: "t", image: undefined },
      },
      wallet: WALLET,
    }),
  });
  const row = screen.getByRole("button", { name: "Account: t" });
  expect(row.textContent).toBe("TTester@t");
});

it("says signed-out work is saved in this browser, with a wallet or without", () => {
  draw({ account: view({ wallet: WALLET }) });
  const row = screen.getByRole("button", { name: "Account, signed out" });
  expect(row.textContent).toBe("Sign inSaved in this browser");
});

it("keeps the name over the session's end in warning tone, and announces it", () => {
  draw({
    account: view({
      session: {
        status: "expired",
        user: { name: "Tester", login: "t", image: undefined },
      },
    }),
  });
  const row = screen.getByRole("button", {
    name: "Account: t, session ended",
  });
  expect(row.textContent).toBe("TTesterYour session ended");
  const line = screen.getByRole("status");
  expect(line.textContent).toBe("Your session ended");
  expect(line.className).toContain("text-warning");
});

it("says signed-in work saves here while offline", () => {
  draw({
    account: view({
      session: {
        status: "signed-in",
        user: { name: "Tester", login: "t", image: undefined },
      },
      online: false,
    }),
  });
  expect(screen.getByRole("button", { name: "Account: t" }).textContent).toBe(
    "TTesterOffline · saving here"
  );
});

it("announces Couldn't sign in under the row after a failure, the reason on hover", () => {
  draw({
    account: view({
      session: {
        status: "failed",
        reason: "popup-blocked",
        message: "Allow pop-ups for this site to sign in with GitHub.",
      },
    }),
  });
  const line = screen.getByRole("status");
  expect(line.textContent).toBe("Couldn't sign in");
  expect(line.getAttribute("title")).toBe(
    "Allow pop-ups for this site to sign in with GitHub."
  );
});

it("goes back to where work is saved after a cancelled sign-in", () => {
  draw({
    account: view({
      session: {
        status: "failed",
        reason: "cancelled",
        message: "Sign-in cancelled.",
      },
    }),
  });
  expect(screen.queryByText("Couldn't sign in")).toBeNull();
  expect(screen.getByText("Saved in this browser")).toBeTruthy();
});

it("offers Cancel beside the row while signing in", async () => {
  const onCancelSignIn = vi.fn();
  draw({ account: view({ session: { status: "pending" } }), onCancelSignIn });
  expect(screen.getByText("Signing in…")).toBeTruthy();
  expect(screen.getByText("Waiting for GitHub…")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onCancelSignIn).toHaveBeenCalledOnce();
});

// Cancel is the row's only trailing item while signing in: the menu's
// chevron sat under it
it("draws no chevron while signing in, only Cancel", () => {
  draw({ account: view({ session: { status: "pending" } }) });
  const row = screen.getByRole("button", { name: /^Account/ });
  expect(row.querySelector("[data-slot=account-chevron]")).toBeNull();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
});

it("keeps a send in flight on the row while signing in", () => {
  draw({ account: view({ session: { status: "pending" }, sending: true }) });
  const row = screen.getByRole("button", { name: /^Account/ });
  expect(row.getAttribute("aria-busy")).toBe("true");
  expect(screen.getByRole("status", { name: "Sending feedback" })).toBeTruthy();
  expect(row.querySelector("[data-slot=account-chevron]")).toBeNull();
});

it("draws no chevron on the account card", () => {
  draw({ account: view({}) });
  const row = screen.getByRole("button", { name: "Account, signed out" });
  expect(row.querySelector("[data-slot=account-chevron]")).toBeNull();
});

it("shows a send in flight on the account row", () => {
  draw({ account: view({ sending: true }) });
  const row = screen.getByRole("button", { name: "Account, signed out" });
  expect(row.getAttribute("aria-busy")).toBe("true");
  expect(row.querySelector('[data-slot="feedback-pulse"]')).toBeTruthy();
  expect(screen.getByRole("status", { name: "Sending feedback" })).toBeTruthy();
});
