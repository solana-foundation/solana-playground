import { Menu } from "@solana/ui/menu";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import type {
  AccountView,
  DeleteAccountState,
  SignOutState,
} from "../model/account";
import BaseAccountMenu from "./BaseAccountMenu";

const UP = { name: "devnet", down: false };
const TESTER = { name: "Tester", login: "t", image: undefined };
const WALLET = {
  address: "7Hq5aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaXk2P",
  balance: 2.4,
  name: null,
};

/** Every field named: an explicit copy, not a spread over a base */
const view = (fields: Partial<AccountView>): AccountView => ({
  session: fields.session ?? { status: "idle" },
  wallet: fields.wallet ?? null,
  cluster: fields.cluster ?? UP,
  sending: fields.sending ?? false,
  online: fields.online ?? true,
  canFund: fields.canFund ?? false,
});

const IDLE: SignOutState = { status: "idle" };
const IDLE_DELETE: DeleteAccountState = { status: "idle" };

const open = async (
  account: AccountView,
  onPick = vi.fn(),
  signOut: {
    state?: SignOutState;
    onConfirm?: () => Promise<void>;
    onCancel?: () => void;
  } = {}
) => {
  render(
    <Menu.Root>
      <Menu.Trigger>Open</Menu.Trigger>
      <BaseAccountMenu
        account={account}
        feedback={<Menu.Item>Report a bug</Menu.Item>}
        side="top"
        settingsShortcut="⌘,"
        onPick={onPick}
        signOut={signOut.state ?? IDLE}
        onSignOutConfirm={signOut.onConfirm ?? vi.fn(async () => {})}
        onSignOutCancel={signOut.onCancel ?? vi.fn()}
        deleteAccount={IDLE_DELETE}
        onDeleteAccountConfirm={vi.fn()}
        onDeleteAccountCancel={vi.fn()}
        onExportProject={vi.fn()}
      />
    </Menu.Root>
  );
  await userEvent.click(screen.getByRole("button", { name: "Open" }));
  // Base UI mounts the popup after the press, not within it
  await screen.findByRole("menu");
  return onPick;
};

const items = () =>
  screen
    .getAllByRole("menuitem")
    .map((item) => item.textContent?.replace(/\s+/g, ""));

it("offers sign-in, settings, docs, feedback and the wallet when signed out", async () => {
  await open(view({}));
  expect(items()).toEqual([
    "SigninwithGitHub",
    "Settings⌘,",
    "Docs",
    "Privacypolicy",
    "Reportabug",
    "Connectwallet",
  ]);
});

it("offers the profile and Sign out when signed in, with no Proposal group", async () => {
  await open(view({ session: { status: "signed-in", user: TESTER } }));
  expect(screen.getByText("Tester")).toBeTruthy();
  expect(screen.getByText("@t")).toBeTruthy();
  expect(items().slice(0, 2)).toEqual(["OpenGitHubprofile", "Signout"]);
  expect(screen.queryByText("Proposal")).toBeNull();
});

it("leaves out the profile link for an account with no login", async () => {
  await open(
    view({
      session: {
        status: "signed-in",
        user: { name: "Tester", login: undefined, image: undefined },
      },
    })
  );
  expect(
    screen.queryByRole("menuitem", { name: "Open GitHub profile" })
  ).toBeNull();
  expect(screen.getByRole("menuitem", { name: "Sign out" })).toBeTruthy();
});

it("says why a sign-in failed above Sign in with GitHub, for the rail too", async () => {
  await open(
    view({
      session: {
        status: "failed",
        reason: "popup-blocked",
        message: "Allow pop-ups for this site to sign in with GitHub.",
      },
    })
  );
  expect(
    screen.getByText("Allow pop-ups for this site to sign in with GitHub.")
  ).toBeTruthy();
  expect(items()[0]).toBe("Tryagain");
});

const ENDED = { status: "expired", user: TESTER } as const;

it("offers Sign in again first after a session ended", async () => {
  const onPick = await open(view({ session: ENDED }));
  expect(items()[0]).toBe("Signinagain");
  expect(screen.queryByRole("menuitem", { name: "Sign out" })).toBeNull();
  await userEvent.click(
    screen.getByRole("menuitem", { name: "Sign in again" })
  );
  expect(onPick).toHaveBeenCalledExactlyOnceWith("sign-in");
});

it("says offline over Sign in again, and turns it off", async () => {
  await open(view({ session: ENDED, online: false }));
  expect(items()[0]).toBe("You'reoffline");
  expect(
    screen
      .getByRole("menuitem", { name: "You're offline" })
      .getAttribute("aria-disabled")
  ).toBe("true");
});

it("retries a failed sign-in from Try again", async () => {
  const onPick = await open(
    view({
      session: {
        status: "failed",
        reason: "request-failed",
        message: "Sign-in isn't available. Your work is saved in this browser.",
      },
    })
  );
  await userEvent.click(screen.getByRole("menuitem", { name: "Try again" }));
  expect(onPick).toHaveBeenCalledExactlyOnceWith("sign-in");
});

it("turns sign-in off while offline, and says why", async () => {
  await open(view({ online: false }));
  const item = screen.getByRole("menuitem", { name: "You're offline" });
  expect(item.getAttribute("aria-disabled")).toBe("true");
  expect(
    screen.queryByRole("menuitem", { name: "Sign in with GitHub" })
  ).toBeNull();
});

it("asks in the menu when Sign out is picked, keeping it open", async () => {
  const onPick = await open(
    view({ session: { status: "signed-in", user: TESTER } })
  );
  await userEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
  expect(onPick).toHaveBeenCalledExactlyOnceWith("sign-out");
  expect(screen.getByRole("menu")).toBeTruthy();
});

const signedIn = view({ session: { status: "signed-in", user: TESTER } });

it("asks Sign out of Playground? in place, focus on Cancel", async () => {
  const onCancel = vi.fn();
  await open(signedIn, vi.fn(), { state: { status: "asking" }, onCancel });
  expect(screen.getByText("Sign out of Playground?")).toBeTruthy();
  expect(
    screen.getByText(
      "Projects saved to your account leave this browser. Anything not saved stays here."
    )
  ).toBeTruthy();
  // Only the question's two items: the rest of the menu waits behind it
  expect(items()).toEqual(["Cancel", "Signout"]);
  const cancel = screen.getByRole("menuitem", { name: "Cancel" });
  await waitFor(() => expect(document.activeElement).toBe(cancel));

  await userEvent.click(cancel);
  expect(onCancel).toHaveBeenCalledOnce();
  expect(screen.getByRole("menu")).toBeTruthy();
});

it("stays open and busy while the sign-out runs", async () => {
  let finish: () => void = () => {};
  const onConfirm = vi.fn(
    () => new Promise<void>((resolve) => (finish = resolve))
  );
  await open(signedIn, vi.fn(), { state: { status: "asking" }, onConfirm });
  const confirm = screen.getByRole("menuitem", { name: /Sign out/ });
  await userEvent.click(confirm);
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(screen.getByRole("menu")).toBeTruthy();
  expect(confirm.getAttribute("aria-busy")).toBe("true");

  // A second press while it runs starts nothing
  await userEvent.click(confirm);
  expect(onConfirm).toHaveBeenCalledOnce();
  finish();
});

it("says how many projects stayed after signing out", async () => {
  await open(view({}), vi.fn(), { state: { status: "done", kept: 2 } });
  expect(
    screen.getByText(
      "2 projects stayed in this browser because they weren't saved to your account."
    )
  ).toBeTruthy();
});

it("says nothing more after a sign-out that left nothing behind", async () => {
  await open(view({}), vi.fn(), { state: { status: "done", kept: 0 } });
  expect(screen.queryByText(/stayed in this browser/)).toBeNull();
});

it("names an account with neither a name nor a login", async () => {
  await open(
    view({
      session: {
        status: "signed-in",
        user: { name: undefined, login: undefined, image: undefined },
      },
    })
  );
  expect(screen.getByText("Account")).toBeTruthy();
});

it("offers Cancel sign-in while a sign-in waits", async () => {
  const onPick = await open(view({ session: { status: "pending" } }));
  expect(screen.getByText("Waiting for GitHub…")).toBeTruthy();
  await userEvent.click(
    screen.getByRole("menuitem", { name: "Cancel sign-in" })
  );
  expect(onPick).toHaveBeenCalledExactlyOnceWith("cancel-sign-in");
});

it("shows a connected wallet and offers to disconnect it", async () => {
  const onPick = await open(view({ wallet: WALLET }));
  expect(
    screen.getByRole("menuitem", { name: "Disconnect wallet" })
  ).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "Connect wallet" })).toBeNull();
  await userEvent.click(screen.getByRole("menuitem", { name: /7Hq5…Xk2P/ }));
  expect(onPick).toHaveBeenCalledExactlyOnceWith("wallet");
});

it("keeps a large balance and the address on one line each", async () => {
  await open(
    view({
      wallet: { address: WALLET.address, balance: 940000, name: WALLET.name },
    })
  );
  const balance = screen.getByText("940000 SOL");
  expect(balance.classList).toContain("whitespace-nowrap");
  expect(balance.classList).toContain("shrink-0");
  const address = screen.getByText("7Hq5…Xk2P");
  expect(address.classList).toContain("truncate");
  // A flex item truncates only once it may shrink below its text
  expect(address.classList).toContain("min-w-0");
});

it("names the extension wallet it disconnects, which hands back to the Playground wallet", async () => {
  await open(
    view({
      wallet: {
        address: "7Hq5aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaXk2P",
        balance: 1,
        name: "Phantom",
      },
    })
  );
  expect(
    screen.getByRole("menuitem", { name: "Disconnect Phantom" })
  ).toBeTruthy();
  expect(
    screen.queryByRole("menuitem", { name: "Disconnect wallet" })
  ).toBeNull();
});

it("puts a cluster that is down first, as the way to the network settings", async () => {
  const onPick = await open(view({ cluster: { name: "devnet", down: true } }));
  const first = screen.getAllByRole("menuitem")[0];
  expect(first.textContent).toContain("devnet is not responding");
  expect(first.hasAttribute("data-settings-trigger")).toBe(true);
  await userEvent.click(first);
  expect(onPick).toHaveBeenCalledExactlyOnceWith("cluster-down");
});

it("marks Settings as a settings trigger, as tests find it", async () => {
  const onPick = await open(view({}));
  const settings = screen.getByRole("menuitem", { name: /Settings/ });
  expect(settings.hasAttribute("data-settings-trigger")).toBe(true);
  await userEvent.click(settings);
  expect(onPick).toHaveBeenCalledExactlyOnceWith("settings");
});

it.each([
  ["Settings", view({})],
  [
    "devnet is not responding",
    view({ cluster: { name: "devnet", down: true } }),
  ],
] as const)(
  "leaves focus where %s put it, not back on the menu's trigger",
  async (name, account) => {
    const panel = document.createElement("button");
    document.body.append(panel);
    // The settings page focuses itself as it opens;
    // while the menu is mounted, its focus trap would pull focus back
    await open(
      account,
      vi.fn(() => panel.focus())
    );
    await userEvent.click(
      // eslint-disable-next-line security/detect-non-literal-regexp -- a pattern this test builds from its own constants
      screen.getByRole("menuitem", { name: new RegExp(name) })
    );
    expect(document.activeElement).toBe(panel);
    panel.remove();
  }
);

it("returns focus to the menu's trigger after any other pick", async () => {
  await open(view({}));
  await userEvent.click(
    screen.getByRole("menuitem", { name: "Connect wallet" })
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Open" })
  );
});

it("opens Docs and the profile in a new tab and reports the pick", async () => {
  const onPick = await open(
    view({ session: { status: "signed-in", user: TESTER } })
  );
  const docs = screen.getByRole("menuitem", { name: "Docs" });
  expect(docs.getAttribute("href")).toBe("https://solana.com/docs");
  expect(docs.getAttribute("target")).toBe("_blank");
  expect(docs.getAttribute("rel")).toBe("noopener noreferrer");
  const profile = screen.getByRole("menuitem", {
    name: "Open GitHub profile",
  });
  expect(profile.getAttribute("href")).toBe("https://github.com/t");
  await userEvent.click(docs);
  expect(onPick).toHaveBeenCalledExactlyOnceWith("docs");
});

it("offers funding in the wallet group once a Playground wallet exists", async () => {
  const onPick = await open(view({ wallet: WALLET, canFund: true }));

  await userEvent.click(
    screen.getByRole("menuitem", { name: "Fund from a wallet…" })
  );

  expect(onPick).toHaveBeenCalledExactlyOnceWith("fund-wallet");
});

it("offers no funding before the Playground wallet is set up", async () => {
  await open(view({ canFund: false }));

  expect(
    screen.queryByRole("menuitem", { name: "Fund from a wallet…" })
  ).toBeNull();
});

const openPage = async (account: AccountView, onPick = vi.fn()) => {
  render(
    <Menu.Root>
      <Menu.Trigger>Open</Menu.Trigger>
      <BaseAccountMenu
        page
        account={account}
        feedback={<Menu.Item>Report a bug</Menu.Item>}
        side="top"
        settingsShortcut="⌘,"
        onPick={onPick}
        signOut={IDLE}
        onSignOutConfirm={vi.fn(async () => {})}
        onSignOutCancel={vi.fn()}
        deleteAccount={IDLE_DELETE}
        onDeleteAccountConfirm={vi.fn()}
        onDeleteAccountCancel={vi.fn()}
        onExportProject={vi.fn()}
      />
    </Menu.Root>
  );
  await userEvent.click(screen.getByRole("button", { name: "Open" }));
  // Base UI mounts the popup after the press, not within it
  await screen.findByRole("menu");
  return onPick;
};

it("as a phone's page, is titled Account and closes from its bar", async () => {
  await openPage(view({}));
  expect(screen.getByRole("menu")).toBeTruthy();
  expect(screen.getByText("Account", { selector: "h2" })).toBeTruthy();
  await userEvent.click(screen.getByRole("menuitem", { name: "Close" }));
  expect(screen.queryByRole("menu")).toBeNull();
});

it("as a phone's page, signed out, pins Sign in with GitHub at its foot with what it is for", async () => {
  const onPick = await openPage(view({}));
  expect(
    screen.getByText(
      "Keep your projects and conversations on every device, and request devnet SOL."
    )
  ).toBeTruthy();
  const signIns = screen.getAllByRole("menuitem", {
    name: "Sign in with GitHub",
  });
  expect(signIns).toHaveLength(1);
  expect(signIns[0].closest("[data-account-foot]")).toBeTruthy();
  await userEvent.click(signIns[0]);
  expect(onPick).toHaveBeenCalledWith("sign-in");
});

it("as a phone's page, after a session ended, pins Sign in again at its foot", async () => {
  const onPick = await openPage(view({ session: ENDED }));
  const signIns = screen.getAllByRole("menuitem", { name: "Sign in again" });
  expect(signIns).toHaveLength(1);
  expect(signIns[0].closest("[data-account-foot]")).toBeTruthy();
  await userEvent.click(signIns[0]);
  expect(onPick).toHaveBeenCalledWith("sign-in");
});

it("as a phone's page, signed in, has no foot", async () => {
  await openPage(view({ session: { status: "signed-in", user: TESTER } }));
  expect(document.querySelector("[data-account-foot]")).toBeNull();
});

it("as a phone's page, does not sign in on the release of the press that opened it", async () => {
  const onPick = await openPage(view({}));
  // The page covers the account row, so the finger that opened it lifts over
  // the foot's button: a release with no press on it. Base UI's menu item
  // picks on a click, so this release alone starts nothing; the old kit's
  // drag-to-select guard is no longer in the component
  const signIn = screen.getByRole("menuitem", { name: "Sign in with GitHub" });
  fireEvent.pointerUp(signIn, { pointerType: "touch" });
  expect(onPick).not.toHaveBeenCalled();
  expect(screen.getByRole("menu")).toBeTruthy();
});

it("links the privacy policy in a new tab, signed out beside Sign in, and reports the pick", async () => {
  const onPick = await open(view({}));
  const policy = screen.getByRole("menuitem", { name: "Privacy policy" });
  expect(policy.getAttribute("href")).toBe("https://solana.com/privacy-policy");
  expect(policy.getAttribute("target")).toBe("_blank");
  expect(policy.getAttribute("rel")).toBe("noopener noreferrer");
  // The same menu as Sign in with GitHub
  expect(policy.closest('[role="menu"]')).toBe(
    screen
      .getByRole("menuitem", { name: "Sign in with GitHub" })
      .closest('[role="menu"]')
  );
  await userEvent.click(policy);
  expect(onPick).toHaveBeenCalledExactlyOnceWith("privacy-policy");
});

it("links the privacy policy signed in too", async () => {
  await open(view({ session: { status: "signed-in", user: TESTER } }));
  expect(
    screen
      .getByRole("menuitem", { name: "Privacy policy" })
      .getAttribute("href")
  ).toBe("https://solana.com/privacy-policy");
});

it("offers Delete account signed in only, asking in place", async () => {
  const onPick = await open(
    view({ session: { status: "signed-in", user: TESTER } })
  );
  await userEvent.click(
    screen.getByRole("menuitem", { name: "Delete account" })
  );
  expect(onPick).toHaveBeenCalledExactlyOnceWith("delete-account");
  expect(screen.getByRole("menu")).toBeTruthy();
});

it("offers no Delete account signed out", async () => {
  await open(view({}));
  expect(screen.queryByRole("menuitem", { name: "Delete account" })).toBeNull();
});

/** The menu, signed in, with the deletion question at `state` */
const openDeleteQuestion = async (state: DeleteAccountState) => {
  const handlers = {
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    onExport: vi.fn(),
  };
  render(
    <Menu.Root>
      <Menu.Trigger>Open</Menu.Trigger>
      <BaseAccountMenu
        account={signedIn}
        feedback={<Menu.Item>Report a bug</Menu.Item>}
        side="top"
        settingsShortcut="⌘,"
        onPick={vi.fn()}
        signOut={IDLE}
        onSignOutConfirm={vi.fn(async () => {})}
        onSignOutCancel={vi.fn()}
        deleteAccount={state}
        onDeleteAccountConfirm={handlers.onConfirm}
        onDeleteAccountCancel={handlers.onCancel}
        onExportProject={handlers.onExport}
      />
    </Menu.Root>
  );
  await userEvent.click(screen.getByRole("button", { name: "Open" }));
  // Base UI mounts the popup after the press, not within it
  await screen.findByRole("menu");
  return handlers;
};

it("asks Delete your Playground account? in place, Export first, focus on Cancel", async () => {
  const { onCancel, onConfirm } = await openDeleteQuestion({
    status: "asking",
  });
  expect(screen.getByText("Delete your Playground account?")).toBeTruthy();
  expect(
    screen.getByText(
      "Your projects and chats saved to the account are deleted, here and on every device. This cannot be undone."
    )
  ).toBeTruthy();
  expect(items()).toEqual(["Exportthisproject", "Cancel", "Deleteaccount"]);
  const destructive = screen.getByRole("menuitem", { name: "Delete account" });
  expect(destructive.getAttribute("data-variant")).toBe("danger");
  const cancel = screen.getByRole("menuitem", { name: "Cancel" });
  await waitFor(() => expect(document.activeElement).toBe(cancel));

  await userEvent.click(cancel);
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onConfirm).not.toHaveBeenCalled();
  expect(screen.getByRole("menu")).toBeTruthy();
});

it("deletes on the destructive item, keeping the menu open", async () => {
  const { onConfirm } = await openDeleteQuestion({ status: "asking" });
  await userEvent.click(
    screen.getByRole("menuitem", { name: "Delete account" })
  );
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(screen.getByRole("menu")).toBeTruthy();
});

it("stays busy while the deletion runs, and a press starts nothing", async () => {
  const { onConfirm, onCancel } = await openDeleteQuestion({
    status: "running",
  });
  const confirm = screen.getByRole("menuitem", { name: /^Delete account/ });
  expect(confirm.getAttribute("aria-busy")).toBe("true");
  await userEvent.click(confirm);
  await userEvent.click(screen.getByRole("menuitem", { name: "Cancel" }));
  expect(onConfirm).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
});

it("keeps the question after a refusal, saying it could not delete and why", async () => {
  await openDeleteQuestion({
    status: "failed",
    reason: "Check your connection and try again.",
  });
  expect(screen.getByText("Delete your Playground account?")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe(
    "Couldn't delete your account. Check your connection and try again."
  );
  expect(
    screen
      .getByRole("menuitem", { name: "Delete account" })
      .getAttribute("aria-busy")
  ).toBeNull();
});

it("opens the export once the menu has closed", async () => {
  const { onExport } = await openDeleteQuestion({ status: "asking" });
  await userEvent.click(
    screen.getByRole("menuitem", { name: "Export this project" })
  );
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(onExport).toHaveBeenCalledOnce();
});

it("says the account was deleted, and where to remove the app when GitHub kept the grant", async () => {
  await openDeleteQuestion({ status: "done", githubRevoked: false, kept: 0 });
  expect(screen.getByText("Your account was deleted.")).toBeTruthy();
  // Nothing stayed, so no leftovers line
  expect(screen.queryByText(/stayed in this browser/)).toBeNull();
  const github = screen.getByRole("link", {
    name: "Remove Playground from your GitHub settings too.",
  });
  expect(github.getAttribute("href")).toBe(
    "https://github.com/settings/applications"
  );
  expect(github.getAttribute("target")).toBe("_blank");
  expect(github.getAttribute("rel")).toBe("noopener noreferrer");
});

it("says only that the account was deleted when GitHub revoked the grant", async () => {
  await openDeleteQuestion({ status: "done", githubRevoked: true, kept: 0 });
  expect(screen.getByText("Your account was deleted.")).toBeTruthy();
  expect(screen.queryByText(/GitHub settings/)).toBeNull();
});

it("says how many projects stayed after the deletion, as after a sign-out", async () => {
  await openDeleteQuestion({ status: "done", githubRevoked: true, kept: 1 });
  expect(
    screen.getByText(
      "1 project stayed in this browser because it wasn't saved to your account."
    )
  ).toBeTruthy();
});

it("says the sign-out is running, as the spinner is only drawn", async () => {
  await open(signedIn, vi.fn(), {
    state: { status: "asking" },
    onConfirm: () => new Promise<void>(() => {}),
  });
  // There before the wait: a screen reader reads a change, not a new region
  const live = document.querySelector("[aria-live=polite].sr-only");
  expect(live?.textContent).toBe("");
  const signOut = screen.getByRole("menuitem", { name: "Sign out" });
  await userEvent.click(signOut);
  await waitFor(() => expect(live?.textContent).toBe("Signing out"));
  // A busy element's changes may be held back
  expect(signOut.contains(live)).toBe(false);
});

it("closes once a link is picked", async () => {
  await open(view({}));
  await userEvent.click(screen.getByRole("menuitem", { name: /^Docs/ }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
});
