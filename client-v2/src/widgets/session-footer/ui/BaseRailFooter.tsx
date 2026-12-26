import { Menu } from "@solana/ui/menu";
import { Spinner } from "@solana/ui/spinner";
import { Tooltip } from "@solana/ui/tooltip";
import type { ReactNode, Ref } from "react";

import type { AccountView } from "../model/account";
import { accountImage, accountLabel } from "../model/account";
import AccountAvatar from "./AccountAvatar";
import RailUser from "./RailUser";

export interface BaseRailFooterProps {
  account: AccountView;
  /** The status row's icons with their state dots (`widgets/status`), over the account */
  status: ReactNode;
  /** The account menu's content, opened beside the rail */
  menu: ReactNode;
  onMenuOpenChange: (open: boolean) => void;
  /** Where the feedback form returns focus */
  accountRef?: Ref<HTMLButtonElement>;
}

/**
 * The account on the rail: the photo when there is one, else a plain user
 * glyph drawn as the rail's status icons are, with no circle of its own
 */
const RailAccount = ({ image }: { image: string | undefined }) =>
  image ? <AccountAvatar image={image} sending={false} /> : <RailUser />;

/**
 * The navigation's footer on the rail: the status icons and the account,
 * each an icon, as the prototype draws them. "Account" opens the same menu
 * as the footer's account row, beside the rail; the menu is the DS's, its
 * trigger carries the DS's tip.
 */
const BaseRailFooter = ({
  account,
  status,
  menu,
  onMenuOpenChange,
  accountRef,
}: BaseRailFooterProps) => {
  return (
    <div data-ds className="flex flex-col gap-1">
      {status}
      <ul className="flex w-full min-w-0 flex-col">
        <li>
          <Menu.Root onOpenChange={onMenuOpenChange}>
            <Tooltip.Root>
              <Menu.Trigger
                ref={accountRef}
                render={
                  <Tooltip.Trigger
                    aria-label={accountLabel(account)}
                    aria-busy={account.sending || undefined}
                    className="grid size-control-sm shrink-0 place-items-center rounded-control-sm text-subtle outline-none transition-colors hover:bg-emphasized-hover hover:text-strong focus-visible:focus-ring-inset data-popup-open:bg-emphasized-hover [&_[data-slot=avatar]]:size-icon-sm"
                  />
                }
              >
                {account.sending ? (
                  // The rail has no room for both: the spinner says it, as
                  // the footer's row does beside the avatar
                  <span
                    role="status"
                    aria-label="Sending feedback"
                    className="inline-flex"
                  >
                    <Spinner className="size-icon-sm" />
                  </span>
                ) : (
                  <RailAccount image={accountImage(account)} />
                )}
              </Menu.Trigger>
              <Tooltip.Portal>
                <Tooltip.Positioner side="right">
                  <Tooltip.Popup>Account</Tooltip.Popup>
                </Tooltip.Positioner>
              </Tooltip.Portal>
            </Tooltip.Root>
            {menu}
          </Menu.Root>
        </li>
      </ul>
    </div>
  );
};

export default BaseRailFooter;
