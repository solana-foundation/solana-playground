import { RiArrowRightUpLine } from "@remixicon/react";
import { Link } from "@solana/ui/link";

import type { AirdropRefusal } from "@/shared/lib/faucet-limit";
import { refusalHeadline } from "@/shared/lib/faucet-limit";

import { fundFor } from "../model/receiver";

export interface FaucetRefusedToastProps {
  /** The web faucet, prefilled */
  href: string;
  /** The wallet the faucet refused */
  address: string;
  /** What the faucet refused for: its limit, or anything else */
  refusal: AirdropRefusal;
}

/**
 * What the wallet menu's Airdrop says when the faucet refuses, for its limit
 * or anything else. The terminal prints it too, but under Home no terminal
 * shows, and the click seemed to do nothing (Natalia, 10 Nov). The link is
 * the web faucet with the wallet and amount filled in; under it, Send from
 * your wallet opens the Fund dialog, which outlives the toast. It is left out
 * when the dialog would fund another wallet, as of when the toast showed: a
 * wallet switch while it shows is not read again, and the dialog then names
 * the new one.
 */
const FaucetRefusedToast = ({
  href,
  address,
  refusal,
}: FaucetRefusedToastProps) => {
  const fund = fundFor("faucet-toast")(address);
  return (
    <span data-ds className="flex flex-col gap-1 type-body-sm">
      <strong className="type-body-sm-strong">
        {refusalHeadline(refusal)}.
      </strong>
      <span>
        Sign in to the web faucet with GitHub and confirm the airdrop. Your
        address is filled in.
      </span>
      <Link
        href={href}
        target="_blank"
        rel="noreferrer"
        color="neutral"
        className="inline-flex w-fit items-center gap-1 type-label-md-strong"
      >
        Open the web faucet
        <RiArrowRightUpLine aria-hidden="true" className="size-icon-sm" />
      </Link>
      {fund && (
        <Link
          render={<button type="button" />}
          color="neutral"
          className="w-fit cursor-pointer text-start type-label-md-strong"
          onClick={fund}
        >
          Send from your wallet
        </Link>
      )}
    </span>
  );
};

export default FaucetRefusedToast;
