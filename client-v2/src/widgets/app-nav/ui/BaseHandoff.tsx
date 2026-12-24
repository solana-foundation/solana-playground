import {
  RiCheckLine,
  RiComputerFill,
  RiComputerLine,
  RiFileCopyLine,
  RiShareBoxLine,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Drawer } from "@solana/ui/drawer";
import { icon } from "@solana/ui/icon";
import { Sidebar } from "@solana/ui/sidebar";
import { Fragment, useEffect, useState } from "react";

import { GithubMark } from "@/shared/lib/github-mark";

const ComputerIcon = icon(RiComputerLine, RiComputerFill);

export const HANDOFF_TITLE = "Continue on a computer";

/** How long "Copied" stays before the button reads "Copy link" again */
const COPIED_MS = 2000;

/** Who the sheet speaks to: what moves to the computer depends on it */
export type HandoffAccount =
  | {
      status: "signed-in";
      login: string;
      /**
       * The account holds this project as it is here: false while it has
       * work that never uploaded, or before its sync state is read
       */
      synced: boolean;
    }
  | {
      status: "signed-out";
      /** A sign-in is under way: its button waits */
      signingIn: boolean;
      /** Why the last sign-in failed, in the user's words, if it did */
      error: string | undefined;
    };

export interface BaseHandoffProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The address to open on the computer, whole */
  link: string;
  account: HandoffAccount;
  onSignIn: () => void;
  /**
   * Puts the link on the clipboard: true once it is there, false when the
   * clipboard refused (and the caller has told the user)
   */
  onCopy: () => Promise<boolean>;
  /** Hands the link to the browser's share sheet, where there is one */
  onShare: (() => Promise<void>) | undefined;
}

/**
 * The link whole, with a break offered after each slash; the well's
 * `wrap-anywhere` breaks a part longer than the line only as a last resort
 */
const Wrapped = ({ link }: { link: string }) => (
  <>
    {link.split("/").map((part, i) => (
      <Fragment key={i}>
        {i > 0 && (
          <>
            /<wbr />
          </>
        )}
        {part}
      </Fragment>
    ))}
  </>
);

/**
 * What the signed-in sheet promises: the project goes with them only once the
 * account holds it, so an upload that failed or has not run yet is said
 */
const signedInLine = (
  account: Extract<HandoffAccount, { status: "signed-in" }>
) =>
  account.synced
    ? `Your files and this conversation go with you. Open this link on a computer and sign in with GitHub as @${account.login}: this project is in your list there.`
    : `Some of this project is not in your account yet. Once it syncs, open this link on a computer and sign in with GitHub as @${account.login}.`;

/**
 * The phone's way out for work a phone does poorly, such as typing code: a
 * row on the menu page and the sheet it opens, in the shape of the lesson's
 * "Write it yourself on a computer" sheet (Almaz's prototype), so the phone
 * has one look for it. Signed in, account sync carries the project and the
 * sheet gives the link, promising the project only once the account holds it;
 * signed out, it says the project stays here and offers only the sign-in,
 * since the link would find nothing on a computer.
 */
const BaseHandoff = ({
  open,
  onOpenChange,
  link,
  account,
  onSignIn,
  onCopy,
  onShare,
}: BaseHandoffProps) => {
  const [copied, setCopied] = useState(false);
  // A sheet opened again starts from "Copy link", whatever the last one said
  useEffect(() => {
    if (!open) setCopied(false);
  }, [open]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => setCopied(await onCopy());

  return (
    <>
      {/* The menu's own row, so it reads as one of the items and not as a
          project; `BaseAppNav` gives it a group of its own */}
      <Sidebar.Item
        data-sidebar="menu-button"
        data-testid="handoff-open"
        render={<button type="button" />}
        onClick={() => onOpenChange(true)}
      >
        <ComputerIcon />
        {HANDOFF_TITLE}
      </Sidebar.Item>
      <Drawer.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
        <Drawer.Portal>
          <Drawer.Backdrop />
          <Drawer.Viewport>
            <Drawer.Popup>
              <Drawer.Content>
                <Drawer.Header icon={<ComputerIcon />} close={false}>
                  <Drawer.Title>{HANDOFF_TITLE}</Drawer.Title>
                  <Drawer.Description>
                    {account.status === "signed-in"
                      ? signedInLine(account)
                      : "This project stays on this phone. Sign in with GitHub to take it to a computer."}
                  </Drawer.Description>
                </Drawer.Header>
                {account.status === "signed-out" ? (
                  <SignIn account={account} onSignIn={onSignIn} />
                ) : (
                  // Signed in only: signed out, the computer would open the
                  // link without the project, which is on this phone alone
                  <div className="flex flex-col gap-md">
                    <p
                      data-testid="handoff-link"
                      className="rounded-card bg-sunken p-md type-mono-sm wrap-anywhere text-strong select-all"
                    >
                      <Wrapped link={link} />
                    </p>
                    <div className="flex gap-2xs">
                      <Button
                        variant="secondary"
                        size="lg"
                        className="flex-1"
                        startIcon={
                          copied ? (
                            <RiCheckLine aria-hidden className="text-success" />
                          ) : (
                            <RiFileCopyLine aria-hidden />
                          )
                        }
                        onClick={copy}
                      >
                        {/* Announced as it changes, so a screen reader hears it worked */}
                        <span aria-live="polite">
                          {copied ? "Copied" : "Copy link"}
                        </span>
                      </Button>
                      {onShare && (
                        <Button
                          variant="secondary"
                          size="lg"
                          className="flex-1"
                          startIcon={<RiShareBoxLine aria-hidden />}
                          onClick={() => void onShare()}
                        >
                          Share
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </Drawer.Content>
              <Drawer.Footer>
                {/* It only closes the sheet, so it is the quiet one, not a
                    second call to action */}
                <Button variant="ghost" onClick={() => onOpenChange(false)}>
                  Stay on the phone
                </Button>
              </Drawer.Footer>
            </Drawer.Popup>
          </Drawer.Viewport>
        </Drawer.Portal>
      </Drawer.Root>
    </>
  );
};

/** Signed out, the sheet's one action: the sign-in, and why the last one failed */
const SignIn = ({
  account,
  onSignIn,
}: {
  account: Extract<HandoffAccount, { status: "signed-out" }>;
  onSignIn: () => void;
}) => (
  <div className="flex flex-col gap-xs">
    <Button
      variant="primary"
      size="lg"
      disabled={account.signingIn}
      // The mark every GitHub sign-in in the product carries
      startIcon={<GithubMark />}
      onClick={onSignIn}
    >
      Sign in with GitHub
    </Button>
    {account.error && (
      <p role="alert" className="type-body-xs text-danger">
        {account.error}
      </p>
    )}
  </div>
);

export default BaseHandoff;
