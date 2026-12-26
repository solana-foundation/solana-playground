import {
  RiAlertLine,
  RiArrowRightUpLine,
  RiBookOpenLine,
  RiCloseLine,
  RiDeleteBinLine,
  RiDownloadLine,
  RiHandCoinLine,
  RiLogoutBoxRLine,
  RiPlugLine,
  RiSettings3Line,
  RiShieldCheckLine,
  RiWalletLine,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Menu } from "@solana/ui/menu";
import { Spinner } from "@solana/ui/spinner";
import type { ReactNode, Ref } from "react";
import { useEffect, useRef, useState } from "react";

import { PRIVACY_POLICY_URL } from "@/shared/config/links";
import { GithubMark } from "@/shared/lib/github-mark";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { SETTINGS_TRIGGER_ATTR } from "@/shared/lib/settings-request";
import { shortAddress } from "@/shared/lib/short-address";

import type {
  AccountItem,
  AccountView,
  DeleteAccountState,
  SignOutState,
} from "../model/account";
import {
  ACCOUNT_DELETED,
  DELETE_ACCOUNT_CONSEQUENCE,
  DELETE_ACCOUNT_FAILED,
  DELETE_ACCOUNT_QUESTION,
  DOCS_URL,
  failureOf,
  formatBalance,
  GITHUB_APPLICATIONS_URL,
  githubProfileUrl,
  keptAfter,
  leftoversText,
  profileName,
  REVOKE_AT_GITHUB,
  SIGN_OUT_CONSEQUENCE,
  SIGN_OUT_QUESTION,
} from "../model/account";
import AccountAvatar, { initialsOf } from "./AccountAvatar";

export interface BaseAccountMenuProps {
  account: AccountView;
  /** The feedback entries, from `features/feedback` */
  feedback: ReactNode;
  /** `top` above the footer's account row, `right` beside the rail */
  side: "top" | "right";
  /** "⌘," on macOS, "Ctrl+," elsewhere */
  settingsShortcut: string;
  onPick: (item: AccountItem) => void;
  /**
   * Where the sign-out question stands: `asking` replaces the items with it,
   * `done` puts the leftovers line above them
   */
  signOut: SignOutState;
  /** Signs out; rejects, leaving the person signed in, when it could not */
  onSignOutConfirm: () => Promise<void>;
  /** The question's Cancel: the items come back */
  onSignOutCancel: () => void;
  /**
   * Where the account deletion question stands: `asking`, `running` and
   * `failed` replace the items with it, `done` puts what happened above them
   */
  deleteAccount: DeleteAccountState;
  /** Deletes the account; `deleteAccount` says how it goes */
  onDeleteAccountConfirm: () => void;
  /** The deletion question's Cancel: the items come back */
  onDeleteAccountCancel: () => void;
  /**
   * The deletion question's "Export this project": the export dialog the
   * explorer opens, once the menu has closed
   */
  onExportProject: () => void;
  /**
   * A phone's page, as the prototype draws the account there: the whole
   * screen, titled, with a close and, signed out, the sign-in button pinned at
   * the foot with what signing in is for
   */
  page?: boolean;
}

/** Picks that open the settings, which take focus as they open */
const MOVES_FOCUS: ReadonlySet<AccountItem> = new Set([
  "settings",
  "cluster-down",
]);

/** Marks the items that open the settings, as tests find them */
const settingsTrigger = { [SETTINGS_TRIGGER_ATTR]: "" };

const External = () => (
  <RiArrowRightUpLine aria-hidden className="ms-auto text-subtle" />
);

/** A line of words in the popup that is not an item: not focusable, not read as one */
const Note = ({ className, ...props }: React.ComponentProps<"div">) => (
  <div
    data-slot="menu-note"
    className={`max-w-64 px-(--list-row-px) pb-xs type-body-xs text-subtle ${
      className ?? ""
    }`}
    {...props}
  />
);

/** The session group: sign in, a sign-in under way, or the signed-in profile */
const SessionItems = ({
  account,
  onPick,
  page,
}: Pick<BaseAccountMenuProps, "account" | "onPick" | "page">) => {
  const { session } = account;
  if (session.status === "signed-in") {
    const { user } = session;
    return (
      <>
        <Menu.Group>
          <Menu.GroupLabel className="flex items-center gap-sm">
            <AccountAvatar
              image={user.image}
              sending={false}
              initials={user.image ? undefined : initialsOf(profileName(user))}
              className="size-8"
            />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-strong">{profileName(user)}</span>
              {user.login && (
                <span className="truncate type-body-xs text-subtle">
                  @{user.login}
                </span>
              )}
            </span>
          </Menu.GroupLabel>
        </Menu.Group>
        {user.login && (
          <Menu.LinkItem
            closeOnClick
            href={githubProfileUrl(user.login)}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => onPick("github-profile")}
          >
            <GithubMark className="size-icon-sm" /> Open GitHub profile
            <External />
          </Menu.LinkItem>
        )}
        <Menu.Item
          // Keeps the menu open: the question is asked in place (Spec 02,
          // "Sign-out asks in the menu")
          closeOnClick={false}
          onClick={() => onPick("sign-out")}
        >
          <RiLogoutBoxRLine /> Sign out
        </Menu.Item>
        <Menu.Item
          aria-label="Delete account"
          // Asked in place, as Sign out is
          closeOnClick={false}
          onClick={() => onPick("delete-account")}
        >
          <RiDeleteBinLine /> Delete account
        </Menu.Item>
      </>
    );
  }
  if (session.status === "pending") {
    return (
      <>
        <Menu.Group>
          <Menu.GroupLabel>Waiting for GitHub…</Menu.GroupLabel>
        </Menu.Group>
        <Menu.Item onClick={() => onPick("cancel-sign-in")}>
          Cancel sign-in
        </Menu.Item>
      </>
    );
  }
  // The reason is said in full here: the row has room for "Couldn't sign
  // in" only, and the rail for nothing at all
  const failure = failureOf(account);
  return (
    <>
      {failure && (
        <Menu.Group>
          <Menu.GroupLabel className="text-danger">{failure}</Menu.GroupLabel>
        </Menu.Group>
      )}
      {/* On a page, signing in is the foot's (`SignInFoot`) */}
      {!page && (
        <Menu.Item disabled={!account.online} onClick={() => onPick("sign-in")}>
          <GithubMark className="size-icon-sm" /> {signInLabel(account)}
        </Menu.Item>
      )}
    </>
  );
};

/**
 * Spec 02's words on the sign-in item: off while offline, a retry after a
 * failure; Almaz's "Sign in again" after a session ended
 */
const signInLabel = (account: AccountView) => {
  if (!account.online) return "You're offline";
  if (failureOf(account)) return "Try again";
  if (account.session.status === "expired") return "Sign in again";
  return "Sign in with GitHub";
};

/** Whether the page's foot offers signing in: nobody signed in, no sign-in under way */
const signsIn = (account: AccountView) =>
  account.session.status === "idle" ||
  account.session.status === "expired" ||
  account.session.status === "failed";

/** The page's foot while signed out: what signing in is for, and the DS button */
const SignInFoot = ({
  account,
  onPick,
}: Pick<BaseAccountMenuProps, "account" | "onPick">) => (
  <div
    data-account-foot=""
    className="flex shrink-0 flex-col gap-md border-t border-separator p-lg pb-[calc(var(--padding-lg)+env(safe-area-inset-bottom,0px))]"
  >
    <p className="type-body-sm text-subtle">
      Keep your projects and conversations on every device, and request devnet
      SOL.
    </p>
    <Menu.Item
      disabled={!account.online}
      onClick={() => onPick("sign-in")}
      render={
        <Button
          variant="primary"
          size="lg"
          className={`w-full ${ITEM_BUTTON.primary}`}
          startIcon={<GithubMark className="size-icon-sm" />}
        />
      }
    >
      {signInLabel(account)}
    </Menu.Item>
  </div>
);

/**
 * The DS buttons' own colours and centring on a menu item, whose row skin
 * (`text-strong`, the row's type, `items-start`) would otherwise win on the
 * same element; the highlight takes the hover fill
 */
const ITEM_BUTTON = {
  primary:
    "items-center! justify-center px-control-lg! pe-[calc(var(--padding-control-lg)-var(--padding-control-slot))]! py-0! type-control-lg-strong! bg-primary! text-on-primary! data-highlighted:bg-primary-hover!",
  secondary:
    "items-center! justify-center px-control-sm! py-0! type-control-sm-strong! bg-secondary! text-strong! data-highlighted:bg-secondary-hover!",
  danger:
    "items-center! justify-center px-control-sm! py-0! type-control-sm-strong! bg-danger! text-on-danger! data-highlighted:bg-danger-hover!",
} as const;

/**
 * A question's answers as an alert's (the design lead's, 2 Dec): Cancel and
 * the confirming action as the DS's buttons side by side, in place of two
 * menu rows. Each is still a menu item (`render`), so the arrows, Enter, the
 * focus Cancel holds and the menu held open work as they did. The action
 * stays busy, with its spinner, until it settles
 */
const QuestionAnswers = ({
  cancelRef,
  busy,
  onCancel,
  confirm,
  busyLabel,
  onConfirm,
}: {
  cancelRef: Ref<HTMLDivElement>;
  busy: boolean;
  onCancel: () => void;
  /** The action's words, which name it */
  confirm: string;
  /** What a screen reader hears while it runs */
  busyLabel: string;
  onConfirm: () => void;
}) => (
  <div className="flex gap-xs px-(--list-row-px) pt-1 pb-1">
    <Menu.Item
      ref={cancelRef}
      closeOnClick={false}
      render={
        <Button
          variant="secondary"
          size="sm"
          className={`flex-1 ${ITEM_BUTTON.secondary}`}
        />
      }
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      Cancel
    </Menu.Item>
    <Menu.Item
      closeOnClick={false}
      aria-busy={busy || undefined}
      render={
        <Button
          variant="danger"
          size="sm"
          className={`flex-1 ${ITEM_BUTTON.danger}`}
        />
      }
      onClick={onConfirm}
    >
      {confirm}
      {busy && <Spinner />}
    </Menu.Item>
    {/* The spinner is only drawn, so this says the wait. Always here, and
        outside the busy item, whose changes a screen reader may hold back.
        `aria-live`, not a status role, which a menu may not hold */}
    <span aria-live="polite" className="sr-only">
      {busy ? busyLabel : ""}
    </span>
  </div>
);

/**
 * The sign-out question, in place of the menu's items (Spec 02, "Sign-out
 * asks in the menu"): Cancel holds focus and brings the items back; Sign out
 * stays busy, with the menu open, until the sign-out settles
 */
const SignOutQuestion = ({
  onConfirm,
  onCancel,
}: {
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}) => {
  const cancel = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  // After the menu has moved focus into the popup on open
  useEffect(() => {
    const frame = requestAnimationFrame(() => cancel.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  const confirm = () => {
    if (busy) return;
    setBusy(true);
    onConfirm()
      .catch(reportButtonFailure("sign out"))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <Menu.Group>
        <Menu.GroupLabel data-question="" className="text-strong">
          {SIGN_OUT_QUESTION}
        </Menu.GroupLabel>
      </Menu.Group>
      <Note>{SIGN_OUT_CONSEQUENCE}</Note>
      <QuestionAnswers
        cancelRef={cancel}
        busy={busy}
        onCancel={onCancel}
        confirm="Sign out"
        busyLabel="Signing out"
        onConfirm={confirm}
      />
    </>
  );
};

/**
 * The account deletion question, in place of the menu's items, built as the
 * sign-out question is: Cancel holds focus and brings the items back; Delete
 * account stays busy, with the menu open, until the server answers; a refusal
 * keeps the question, with its reason. Export comes first, for a person who
 * wants their work before it goes
 */
const DeleteAccountQuestion = ({
  state,
  onConfirm,
  onCancel,
  onExport,
}: {
  state: DeleteAccountState;
  onConfirm: () => void;
  onCancel: () => void;
  onExport: () => void;
}) => {
  const cancel = useRef<HTMLDivElement>(null);
  const busy = state.status === "running";
  // After the menu has moved focus into the popup on open
  useEffect(() => {
    const frame = requestAnimationFrame(() => cancel.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <>
      <Menu.Group>
        <Menu.GroupLabel data-question="" className="text-strong">
          {DELETE_ACCOUNT_QUESTION}
        </Menu.GroupLabel>
      </Menu.Group>
      <Note>{DELETE_ACCOUNT_CONSEQUENCE}</Note>
      {state.status === "failed" && (
        <Note role="alert" className="text-danger">
          {DELETE_ACCOUNT_FAILED} {state.reason}
        </Note>
      )}
      {/* Closes the menu: the export dialog opens once it has */}
      <Menu.Item disabled={busy} onClick={onExport}>
        <RiDownloadLine /> Export this project
      </Menu.Item>
      <Menu.Separator />
      <QuestionAnswers
        cancelRef={cancel}
        busy={busy}
        onCancel={onCancel}
        confirm="Delete account"
        busyLabel="Deleting account"
        onConfirm={() => {
          if (!busy) onConfirm();
        }}
      />
    </>
  );
};

/** What the signed-out menu says after the deletion, above its items */
const AccountDeletedNote = ({ githubRevoked }: { githubRevoked: boolean }) => (
  <Note>
    <span className="block text-strong">{ACCOUNT_DELETED}</span>
    {!githubRevoked && (
      <a
        href={GITHUB_APPLICATIONS_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-2 hover:text-strong"
      >
        {REVOKE_AT_GITHUB}
      </a>
    )}
  </Note>
);

/**
 * The account menu on the DS's Menu (a preview): the popup, portalled and
 * placed by Base UI. The footer's account row or the rail's "Account" is its
 * trigger, so this is the menu's content, drawn inside the footer's `Menu.Root`
 */
const BaseAccountMenu = ({
  account,
  feedback,
  side,
  settingsShortcut,
  onPick,
  signOut,
  onSignOutConfirm,
  onSignOutCancel,
  deleteAccount,
  onDeleteAccountConfirm,
  onDeleteAccountCancel,
  onExportProject,
  page = false,
}: BaseAccountMenuProps) => {
  const { cluster, wallet } = account;
  // The sign-out's line, and the deletion's in the same words
  const leftovers = leftoversText(keptAfter(signOut, deleteAccount));
  // A pick that opens the settings waits for the menu to close: while the
  // menu is mounted its focus handling pulls back the focus the settings take
  // as they open, and as it closes it puts focus back on its trigger
  const deferred = useRef<(() => void) | undefined>(undefined);
  const pick = (item: AccountItem) => {
    if (MOVES_FOCUS.has(item)) deferred.current = () => onPick(item);
    else onPick(item);
  };
  const isAskingToDelete =
    deleteAccount.status === "asking" ||
    deleteAccount.status === "running" ||
    deleteAccount.status === "failed";
  const menuItems =
    signOut.status === "asking" ? (
      <SignOutQuestion
        onConfirm={onSignOutConfirm}
        onCancel={onSignOutCancel}
      />
    ) : (
      <>
        {deleteAccount.status === "done" && (
          <AccountDeletedNote githubRevoked={deleteAccount.githubRevoked} />
        )}
        {leftovers && <Note>{leftovers}</Note>}
        {cluster.down && (
          <>
            <Menu.Item
              className="text-danger"
              {...settingsTrigger}
              onClick={() => pick("cluster-down")}
            >
              <RiAlertLine /> {cluster.name} is not responding
            </Menu.Item>
            <Menu.Separator />
          </>
        )}
        <SessionItems account={account} onPick={pick} page={page} />
        {/* Signed out, a page's sign-in is its foot: nothing to rule off,
            unless a failure is said above */}
        {!(
          page &&
          (account.session.status === "idle" ||
            account.session.status === "expired")
        ) && <Menu.Separator />}
        <Menu.Item {...settingsTrigger} onClick={() => pick("settings")}>
          <RiSettings3Line /> Settings
          <span className="ms-auto ps-lg type-body-xs text-subtle max-md:hidden">
            {settingsShortcut}
          </span>
        </Menu.Item>
        <Menu.LinkItem
          closeOnClick
          href={DOCS_URL}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => pick("docs")}
        >
          <RiBookOpenLine /> Docs
          <External />
        </Menu.LinkItem>
        <Menu.LinkItem
          closeOnClick
          href={PRIVACY_POLICY_URL}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => pick("privacy-policy")}
        >
          <RiShieldCheckLine /> Privacy policy
          <External />
        </Menu.LinkItem>
        {feedback}
        <Menu.Separator />
        {wallet ? (
          <>
            <Menu.Item onClick={() => pick("wallet")}>
              <RiWalletLine />
              {/* One line each: the address gives way, the balance never wraps */}
              <span
                className="min-w-0 truncate font-mono"
                title={wallet.address}
              >
                {shortAddress(wallet.address)}
              </span>
              <span className="ms-auto shrink-0 whitespace-nowrap text-success">
                {formatBalance(wallet.balance)}
              </span>
            </Menu.Item>
            <Menu.Item onClick={() => pick("disconnect-wallet")}>
              <RiPlugLine /> Disconnect {wallet.name ?? "wallet"}
            </Menu.Item>
          </>
        ) : (
          <Menu.Item onClick={() => pick("connect-wallet")}>
            <RiWalletLine /> Connect wallet
          </Menu.Item>
        )}
        {account.canFund && (
          <Menu.Item onClick={() => pick("fund-wallet")}>
            <RiHandCoinLine /> Fund from a wallet…
          </Menu.Item>
        )}
      </>
    );
  const items = isAskingToDelete ? (
    <DeleteAccountQuestion
      state={deleteAccount}
      onConfirm={onDeleteAccountConfirm}
      onCancel={onDeleteAccountCancel}
      // The dialog takes focus as it opens, which the menu's focus handling
      // pulls back
      onExport={() => {
        deferred.current = onExportProject;
      }}
    />
  ) : (
    menuItems
  );
  // Asked as the popup unmounts, after the pick: a deferred pick runs now and
  // keeps focus off the trigger, so it lands where the pick sends it
  const finalFocus = () => {
    const run = deferred.current;
    if (!run) return true;
    deferred.current = undefined;
    run();
    return false;
  };
  if (page) {
    return (
      <Menu.Portal>
        <Menu.Positioner
          // A page, not a popup: the positioner covers the screen, whatever
          // placement Base UI computes
          className="fixed! inset-0! h-dvh w-screen max-w-none [transform:none]!"
        >
          <Menu.Popup
            data-account-page=""
            aria-label="Account"
            finalFocus={finalFocus}
            className="flex size-full max-h-none max-w-none flex-col overflow-hidden rounded-none bg-page p-0 shadow-none ring-0"
          >
            {/* The phone bar's height, hairline and title, and the nav sheet head's
                28 px close at the same edge */}
            <div className="flex h-(--phone-bar) shrink-0 items-center justify-between gap-sm border-b border-separator px-lg">
              {/* The menu is named by its trigger; this is the page's title */}
              <h2
                aria-hidden="true"
                className="truncate type-body-sm text-strong"
              >
                Account
              </h2>
              <Menu.Item
                aria-label="Close"
                render={
                  <Button
                    variant="ghost"
                    size="xs"
                    icon={<RiCloseLine aria-hidden="true" />}
                  />
                }
              />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-xs">
              {items}
            </div>
            {signsIn(account) && <SignInFoot account={account} onPick={pick} />}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    );
  }
  return (
    <Menu.Portal>
      <Menu.Positioner
        // Above the row it is as wide as the row, as the prototype draws it;
        // beside the 52 px rail it needs a width of its own
        side={side}
        align={side === "top" ? "start" : "end"}
      >
        <Menu.Popup
          aria-label="Account"
          // The popup's width is the row's (`--anchor-width`, set by the
          // positioner), inline since the popup's own width rules outrank a class
          style={
            side === "top" ? { minWidth: "var(--anchor-width)" } : undefined
          }
          className={side === "right" ? "min-w-56" : undefined}
          finalFocus={finalFocus}
        >
          {items}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  );
};

export default BaseAccountMenu;
