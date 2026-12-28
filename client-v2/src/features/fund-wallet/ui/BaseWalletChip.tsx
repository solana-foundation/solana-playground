import {
  RiArrowRightUpLine,
  RiWallet3Fill,
  RiWallet3Line,
} from "@remixicon/react";
import { Badge } from "@solana/ui/badge";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Popover } from "@solana/ui/popover";
import { Separator } from "@solana/ui/separator";
import { Spinner } from "@solana/ui/spinner";
import { useRef } from "react";

import { clusterName, CLUSTERS } from "@/entities/cluster";
import { CopyButton } from "@/shared/ds/copy-button";
import type { AirdropRefusal } from "@/shared/lib/faucet-limit";
import {
  NETWORK_UNREACHABLE,
  refusalHeadline,
} from "@/shared/lib/faucet-limit";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { shortAddress } from "@/shared/lib/short-address";
import { shortKey } from "@/shared/lib/short-key";
import { solAmount } from "@/shared/lib/sol-amount";

import { NO_EXTENSION } from "../model/no-extension";

const WalletIcon = icon(RiWallet3Line, RiWallet3Fill);

/**
 * Where asking the faucet stands: `away` while the web faucet is open in
 * another tab, until the balance rises
 */
export type AirdropState =
  | "idle"
  | "asking"
  | "refused"
  /** No faucet answered: the network could not be reached */
  | "unreachable"
  | "away"
  | "received";

/** An installed wallet extension, as the connect list draws it */
export interface ChipWallet {
  name: string;
  /** A data URL or an image URL */
  icon: string;
}

/**
 * Where connecting an extension stands: `listing` shows the installed ones,
 * `waiting` holds until the extension answers, `declined` says it did not
 */
export type ConnectState =
  | { kind: "idle" }
  | { kind: "listing" }
  | { kind: "waiting"; wallet: string }
  | { kind: "declined"; wallet: string }
  /** The connect failed for a reason other than the user's "no" */
  | { kind: "failed"; wallet: string; reason: string };

export interface BaseWalletChipProps {
  /** The deploying wallet's address */
  address: string;
  /** In SOL; absent while it is read */
  balance?: number;
  /** As `PgConnection.cluster` names it; absent before it is read */
  cluster?: string;
  /** The cluster has a faucet: Get SOL and the web faucet show only then */
  hasFaucet: boolean;
  /** What one airdrop asks for, in SOL */
  airdropSol: number;
  /** The web faucet, filled in with the address and amount */
  faucetHref: string;
  /** Steps through the web faucet, shown once the faucet refused */
  faucetSteps: string[];
  state: AirdropState;
  /** What the `refused` state names as its cause */
  refusal: AirdropRefusal;
  /** What `received` adds, in SOL; omitted when the rise is unknown */
  received?: number;
  /** A public faucet asks for a GitHub sign-in first, and nobody is in */
  shouldSignInFirst: boolean;
  onOpenChange?: (open: boolean) => void;
  onAirdrop: () => void;
  onOpenFaucet: () => void;
  onFund: () => void;
  /** The connected extension that is the current wallet; absent for the Playground wallet */
  owner?: ChipWallet;
  /** The installed extensions the connect list offers */
  wallets?: ChipWallet[];
  connect?: ConnectState;
  /** "Connect a wallet" was pressed; without `onConnect` nothing is offered */
  onConnectOpen?: () => void;
  onConnect?: (name: string) => void;
  onDisconnect?: () => void;
  /** A deploy from the connected wallet runs: it cannot be disconnected yet */
  isDisconnectHeld?: boolean;
  /** Opens the Playground wallet's own window, where its accounts are added
   * and switched; an extension's accounts live in the extension. Its button
   * sits beside Connect a wallet, so it shows only while Connect does
   * (`onConnect` and `onConnectOpen` set, nothing being connected). It gets
   * the chip, so the window can open right above it */
  onManage?: (chip: HTMLElement | null) => void;
  /** The Playground account that pays, named once there are two or more */
  account?: string;
}

/**
 * The deploying wallet at the console bar's end: address and balance, there
 * for everyone, signed in or not, next to the builds and deploys it pays for
 * (Sergey and Natalia, 10 Nov). Its popover is two blocks: the wallet, then
 * topping it up with one main button per state. An airdrop says how it went
 * here, not only in the terminal, which may be folded; a refusal spells out
 * the web faucet, and the balance rising ends the wait on its own.
 */
const BaseWalletChip = ({
  address,
  balance,
  cluster,
  hasFaucet,
  airdropSol,
  faucetHref,
  faucetSteps,
  state,
  refusal,
  received,
  shouldSignInFirst,
  onOpenChange,
  onAirdrop,
  onOpenFaucet,
  onFund,
  owner,
  wallets = [],
  connect = { kind: "idle" },
  onConnectOpen,
  onConnect,
  onDisconnect,
  isDisconnectHeld = false,
  onManage,
  account,
}: BaseWalletChipProps) => {
  const chip = useRef<HTMLButtonElement>(null);
  const manage = onManage && (() => onManage(chip.current));
  const short = shortAddress(address);
  const shown = balance === undefined ? "…" : solAmount(balance);
  const isEmpty = balance === 0;
  const hasTwoBelow = state === "refused" || state === "away";
  return (
    <Popover.Root onOpenChange={onOpenChange}>
      <Popover.Trigger
        ref={chip}
        data-wallet-chip
        aria-label={`Wallet ${short}${
          cluster ? ` on ${clusterName(cluster)}` : ""
        }, ${shown}`}
        // The console bar's 24 px controls; a control-like element of our
        // own, so its text is the control type
        className="flex h-6 shrink-0 items-center gap-2xs rounded-control-sm px-2xs type-control-xs text-subtle outline-none transition-colors hover:bg-emphasized-hover hover:text-strong focus-visible:focus-ring data-popup-open:bg-emphasized-hover data-popup-open:text-strong"
      >
        <WalletIcon aria-hidden="true" className="size-3.5" />
        <span className="type-mono-xs">{short}</span>
        <span aria-hidden="true">·</span>
        <span className={isEmpty ? "text-warning" : undefined}>{shown}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={6}>
          <Popover.Popup initialFocus={false} className="w-72 p-0">
            {/* The wallet: what it is, how much it holds, its address. The
            network is a tag, since it's a state; mainnet's is yellow */}
            <div className="p-lg">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2xs type-body-xs-strong text-strong">
                  {owner && (
                    <img
                      src={owner.icon}
                      alt=""
                      aria-hidden="true"
                      className="size-icon-sm rounded-item"
                    />
                  )}
                  {owner ? owner.name : "Playground wallet"}
                  {!owner && account && (
                    <span className="text-subtle">· {account}</span>
                  )}
                </span>
                {cluster && (
                  <Badge
                    tone={
                      cluster === CLUSTERS.mainnet.cluster
                        ? "warning"
                        : "neutral"
                    }
                  >
                    {clusterName(cluster)}
                  </Badge>
                )}
              </div>
              <p className="mt-md type-body-xl-strong text-strong">{shown}</p>
              <div className="mt-2xs flex h-4 items-center gap-0.5">
                <span className="type-mono-xs text-subtle">
                  {shortKey(address)}
                </span>
                <CopyButton
                  value={address}
                  label="Copy address"
                  className="-my-1"
                  onError={reportButtonFailure("copy the address")}
                />
              </div>
              {owner && onDisconnect && (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mt-md w-full"
                    disabled={isDisconnectHeld}
                    onClick={onDisconnect}
                  >
                    Disconnect {owner.name}
                  </Button>
                  {isDisconnectHeld && (
                    <p className="mt-2xs text-center type-body-xs text-subtle">
                      Disconnect after the deploy finishes
                    </p>
                  )}
                </>
              )}
              {!owner && onConnect && onConnectOpen && (
                <ConnectBlock
                  wallets={wallets}
                  connect={connect}
                  onConnectOpen={onConnectOpen}
                  onConnect={onConnect}
                  onManage={manage}
                />
              )}
            </div>
            <Separator />

            {/* Topping it up: one main action per state */}
            <div className="flex flex-col gap-md p-lg">
              {state === "refused" && (
                <>
                  <p className="type-body-xs-strong text-strong">
                    {refusalHeadline(refusal)}
                  </p>
                  <ol
                    aria-label="Get SOL from the web faucet"
                    className="flex flex-col gap-2xs type-body-xs text-strong"
                  >
                    {faucetSteps.map((step, i) => (
                      <li key={step} className="flex gap-xs">
                        <span className="w-3 shrink-0 text-subtle">
                          {i + 1}
                        </span>
                        {step}
                      </li>
                    ))}
                  </ol>
                </>
              )}
              {state === "unreachable" && (
                <p role="alert" className="type-body-xs-strong text-strong">
                  {NETWORK_UNREACHABLE}
                </p>
              )}
              {state === "away" && (
                <p
                  role="status"
                  className="flex items-center gap-xs type-body-xs text-subtle"
                >
                  <Spinner className="size-3.5" />
                  Waiting for SOL from the web faucet…
                </p>
              )}
              {state === "received" && (
                <p role="status" className="type-body-xs text-success">
                  {received
                    ? `Got ${solAmount(received)}. You're ready to deploy`
                    : "Airdrop landed. You're ready to deploy"}
                </p>
              )}

              {hasFaucet &&
                (state === "idle" ||
                  state === "asking" ||
                  state === "unreachable") && (
                  <div className="flex flex-col gap-2xs">
                    <Button
                      variant="primary"
                      className="w-full"
                      disabled={state === "asking"}
                      startIcon={
                        state === "asking" ? (
                          <Spinner className="size-3.5" />
                        ) : undefined
                      }
                      onClick={onAirdrop}
                    >
                      {state === "asking"
                        ? "Asking the faucet…"
                        : `Get ${airdropSol} ${
                            cluster ? `${cluster} ` : ""
                          }SOL`}
                    </Button>
                    {shouldSignInFirst && state === "idle" && (
                      <p className="text-center type-body-xs text-subtle">
                        Asks you to sign in with GitHub first
                      </p>
                    )}
                  </div>
                )}
              {state === "refused" && (
                <Button
                  variant="primary"
                  className="w-full"
                  nativeButton={false}
                  // Base UI calls a non-native button a button; this is a link
                  role="link"
                  render={
                    // eslint-disable-next-line jsx-a11y/anchor-has-content -- the Button renders its label into the link
                    <a
                      href={faucetHref}
                      target="_blank"
                      rel="noreferrer"
                      onClick={onOpenFaucet}
                    />
                  }
                  endIcon={<RiArrowRightUpLine aria-hidden="true" />}
                >
                  Open the web faucet
                </Button>
              )}

              {/* The other ways, as real buttons under the main one: half width
              side by side, or full width alone */}
              {state !== "received" && (!owner || hasTwoBelow) && (
                <div
                  className={
                    hasTwoBelow && !owner
                      ? "grid grid-cols-2 gap-2xs"
                      : "grid gap-2xs"
                  }
                >
                  {state === "refused" && (
                    <Button variant="secondary" size="sm" onClick={onAirdrop}>
                      Try again
                    </Button>
                  )}
                  {state === "away" && (
                    <Button
                      variant="secondary"
                      size="sm"
                      nativeButton={false}
                      // Base UI calls a non-native button a button; this is a link
                      role="link"
                      render={
                        // eslint-disable-next-line jsx-a11y/anchor-has-content -- the Button renders its label into the link
                        <a href={faucetHref} target="_blank" rel="noreferrer" />
                      }
                    >
                      Open it again
                    </Button>
                  )}
                  {/* The current wallet is the user's own: nothing to send from */}
                  {!owner && (
                    <Button variant="secondary" size="sm" onClick={onFund}>
                      {hasTwoBelow
                        ? "Use your wallet"
                        : "Send from your wallet"}
                    </Button>
                  )}
                </div>
              )}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
};

/**
 * The Playground wallet's own window, where its accounts are added and
 * switched. The chip and the account menu opened two different wallets, and
 * only one of them could switch (Sergey, 23 Nov)
 */
const AccountsButton = ({ onManage }: { onManage: () => void }) => (
  <Popover.Close
    render={<Button variant="secondary" size="sm" />}
    onClick={onManage}
  >
    Accounts
  </Popover.Close>
);

/**
 * Connecting an extension, under the Playground wallet: Connect a wallet
 * (with Accounts beside it when `onManage` is set), then the installed
 * wallets, a wait for the one picked, or its decline. There is no Cancel
 * while waiting: an extension's request cannot be withdrawn, and a late answer
 * still lands, so closing the popover is the way out.
 */
const ConnectBlock = ({
  wallets,
  connect,
  onConnectOpen,
  onConnect,
  onManage,
}: {
  wallets: ChipWallet[];
  connect: ConnectState;
  onConnectOpen: () => void;
  onConnect: (name: string) => void;
  onManage?: () => void;
}) => {
  if (connect.kind === "idle") {
    // Which wallet pays is this block's question, so the Playground
    // accounts sit beside the extensions, not under the top-up (Almaz, 23 Nov)
    return (
      <div
        className={
          onManage ? "mt-md grid grid-cols-2 gap-2xs" : "mt-md grid gap-2xs"
        }
      >
        {onManage && <AccountsButton onManage={onManage} />}
        <Button variant="secondary" size="sm" onClick={onConnectOpen}>
          Connect a wallet
        </Button>
      </div>
    );
  }
  return (
    <div className="mt-md flex flex-col gap-xs">
      <p className="type-body-xs-strong text-strong">Connect a wallet</p>
      {connect.kind === "waiting" && (
        <p
          role="status"
          className="flex items-center gap-xs type-body-xs text-subtle"
        >
          <Spinner className="size-3.5" />
          Waiting for {connect.wallet}…
        </p>
      )}
      {(connect.kind === "declined" || connect.kind === "failed") && (
        <>
          <p role="status" className="type-body-xs text-strong">
            {connect.kind === "failed"
              ? `${connect.wallet} didn't connect: ${connect.reason.replace(
                  /\.$/,
                  ""
                )}. The Playground wallet is in use.`
              : `${connect.wallet} didn't connect. The Playground wallet is in use.`}
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onConnect(connect.wallet)}
          >
            Try again
          </Button>
        </>
      )}
      {connect.kind === "listing" && wallets.length === 0 && (
        <div className="type-body-xs">
          <p className="text-strong">{NO_EXTENSION.title}</p>
          <p className="text-subtle">{NO_EXTENSION.hint}</p>
        </div>
      )}
      {connect.kind === "listing" &&
        wallets.map((wallet) => (
          <Button
            key={wallet.name}
            variant="tertiary"
            size="sm"
            className="justify-start"
            onClick={() => onConnect(wallet.name)}
            startIcon={
              <img
                src={wallet.icon}
                alt=""
                aria-hidden="true"
                className="size-icon-sm rounded-item"
              />
            }
          >
            {wallet.name}
          </Button>
        ))}
    </div>
  );
};

export default BaseWalletChip;
