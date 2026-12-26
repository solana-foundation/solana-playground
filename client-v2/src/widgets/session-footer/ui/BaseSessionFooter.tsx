import { Button } from "@solana/ui/button";
import { Menu } from "@solana/ui/menu";
import { Spinner } from "@solana/ui/spinner";
import type { ReactNode, Ref } from "react";

import { cn } from "@/shared/lib/utils";

import type { AccountLine, AccountView } from "../model/account";
import {
  accountImage,
  accountLabel,
  accountLines,
  lineText,
} from "../model/account";
import AccountAvatar, { initialsOf } from "./AccountAvatar";

const LINE_STYLE: Record<AccountLine["kind"], string> = {
  "saved-here": "text-subtle",
  "signing-in": "text-subtle",
  failed: "text-danger",
  login: "text-subtle",
  offline: "text-subtle",
  "session-ended": "text-warning",
};

export interface BaseSessionFooterProps {
  account: AccountView;
  /** The status row (`widgets/status`), over the account row */
  status?: ReactNode;
  onCancelSignIn: () => void;
  /** The account menu's content (`BaseAccountMenu`) */
  menu: ReactNode;
  onMenuOpenChange: (open: boolean) => void;
  /** Where the feedback form returns focus */
  accountRef?: Ref<HTMLButtonElement>;
}

/**
 * The navigation's foot, as the prototype draws it: the status row (which
 * cluster, the AI, the Rust analyzer), and who you are. The account row opens
 * the account menu (`BaseAccountMenu`, the DS's Menu).
 */
const BaseSessionFooter = ({
  account,
  status,
  onCancelSignIn,
  menu,
  onMenuOpenChange,
  accountRef,
}: BaseSessionFooterProps) => {
  const { primary, line } = accountLines(account);
  // Whose account the row shows, if anyone's: a session that ended keeps it
  const hasAccount =
    account.session.status === "signed-in" ||
    account.session.status === "expired";
  const isPending = account.session.status === "pending";
  return (
    // The status row sits where the prototype draws "● Devnet"
    <div data-ds className="flex w-full min-w-0 flex-col gap-1">
      {status}
      <ul className="flex w-full min-w-0 flex-col">
        <li className="relative">
          <Menu.Root onOpenChange={onMenuOpenChange}>
            <Menu.Trigger
              ref={accountRef}
              render={
                <button
                  type="button"
                  // A card as Get set up is (the design lead's, 2 Dec), its fill
                  // always, a step darker on hover: 4px from the
                  // column's sides, its corners, two lines tall in every state
                  // (48px), the name over its line as a signed-in name is over
                  // its login. The DS avatar at its smallest (28px), centred on
                  // Get set up's step icons (28px); a fill on hover and while
                  // the menu is open. On a phone a fingertip tall, its avatar at
                  // 32. While signing in, Cancel sits on the row's end: the room
                  // is Cancel's width and a little air, and the line truncates
                  // before it
                  className={cn(
                    "flex h-12 w-full min-w-0 items-center gap-xs overflow-hidden rounded-card bg-emphasized ps-2.5 pe-sm text-start type-body-xs text-subtle outline-none transition-colors hover:bg-emphasized-hover focus-visible:focus-ring-inset data-popup-open:bg-emphasized-hover [&>svg]:size-icon-sm [&>svg]:shrink-0 [&_[data-slot=avatar]]:size-7 max-md:gap-md max-md:ps-xs max-md:[&_[data-slot=avatar]]:size-8",
                    isPending && "pe-15"
                  )}
                  aria-label={accountLabel(account)}
                  aria-busy={account.sending || undefined}
                />
              }
            >
              <AccountAvatar
                image={accountImage(account)}
                sending={account.sending}
                initials={
                  accountImage(account) === undefined && hasAccount
                    ? initialsOf(primary)
                    : undefined
                }
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span
                  // The steps' labels' style above it (the design lead's)
                  className="truncate type-control-sm text-strong"
                >
                  {primary}
                </span>
                {line && (
                  <span
                    // A failure or a session's end is announced; a failure's
                    // reason is in full in the menu
                    role={
                      line.kind === "failed" || line.kind === "session-ended"
                        ? "status"
                        : undefined
                    }
                    title={line.kind === "failed" ? line.message : undefined}
                    className={cn(
                      // A size under the name: 12px, which the DS's body
                      // has no step for (its caption is the small capitals')
                      "truncate type-body-xs text-[12px] leading-4",
                      LINE_STYLE[line.kind]
                    )}
                  >
                    {lineText(line)}
                  </span>
                )}
              </span>
              {/* No chevron at the end (the design lead's, 2 Dec): the
                    card opens the account menu as a whole. A send in flight
                    shows its spinner there, before the room kept for Cancel */}
              {account.sending && (
                // The DS spinner is drawn only, so the wait is named round it
                <span
                  role="status"
                  aria-label="Sending feedback"
                  className="ms-auto inline-flex"
                >
                  <Spinner className="size-icon-sm" />
                </span>
              )}
            </Menu.Trigger>
            {menu}
          </Menu.Root>
          {isPending && (
            // The popup cannot be asked whether it is still open once GitHub has
            // taken it over, so this is the way out short of the ten-minute
            // timeout -- see `popup-channel.ts`
            <Button
              variant="ghost"
              size="xs"
              onClick={onCancelSignIn}
              // Centred on the card, on its end
              className="absolute end-2 top-1/2 -translate-y-1/2"
            >
              Cancel
            </Button>
          )}
        </li>
      </ul>
    </div>
  );
};

export default BaseSessionFooter;
