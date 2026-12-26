import { RiErrorWarningFill, RiExternalLinkLine } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { Button } from "@solana/ui/button";

import type { FundingFailure } from "@/commands/deploy/run";
import { networkInSentence, solOn } from "@/constants";
import { CopyButton } from "@/shared/ds/copy-button";
import {
  DEVNET_FAUCET_SOL,
  faucetUrlWith,
  isFaucetCluster,
  webFaucetSteps,
} from "@/shared/lib/faucet";
import { NETWORK_UNREACHABLE } from "@/shared/lib/faucet-limit";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import { formatSol, shortKey } from "../model/format";

export interface BaseNotEnoughSolProps {
  cluster: string | undefined;
  reason: FundingFailure;
  /** Lamports the wallet holds */
  balance: number;
  /** Lamports the deploy needs */
  needed: number;
  address: string;
  /** What the airdrop said when it refused */
  cause: string | null;
  onRetry: () => void;
  /**
   * Deploy again, requesting an airdrop: offered when automatic airdrop is
   * off, and on Try again after the faucet refused
   */
  onAirdrop: () => void;
  onSignIn: () => void;
  /**
   * Open the Fund dialog, to pay the wallet from one the user has: offered
   * for every reason, and the only way in on a network with no faucet. The
   * card draws it only when given
   */
  onFund?: () => void;
}

const reasonLine = (reason: FundingFailure, network: string | undefined) => {
  const lines: Record<FundingFailure, string> = {
    signed_out: `Sign in with GitHub to request ${solOn(network)}.`,
    no_faucet: "This network has no faucet. Send SOL to the wallet below.",
    airdrop_off: `Request ${solOn(
      network
    )} from the faucet, or send SOL to the wallet below.`,
    airdrop_failed: "The faucet did not send SOL.",
  };
  return lines[reason];
};

/** One of the card's actions: the first is raised, the rest ghost */
const Action = ({
  first = false,
  onClick,
  children,
}: {
  first?: boolean;
  onClick: () => void;
  children: string;
}) => (
  <Button size="sm" variant={first ? "raised" : "ghost"} onClick={onClick}>
    {children}
  </Button>
);

/** The card's first action: what moves this reason forward */
const FundingAction = ({ p }: { p: BaseNotEnoughSolProps }) => {
  if (p.reason === "signed_out") {
    return (
      <Action first onClick={p.onSignIn}>
        Sign in
      </Action>
    );
  }
  if (p.reason === "airdrop_off") {
    return (
      <Action first onClick={p.onAirdrop}>
        Request airdrop
      </Action>
    );
  }
  // The faucet refused the airdrop the user asked for: trying again asks it
  // again, even with automatic airdrop off, unless it answered closed this
  // session, when the deploy shows the web faucet's line without asking
  if (p.reason === "airdrop_failed") {
    return (
      <Action first onClick={p.onAirdrop}>
        Try again
      </Action>
    );
  }
  return (
    <Action first onClick={p.onRetry}>
      Try again
    </Action>
  );
};

/** The deploy stopped because the paying wallet holds too little SOL */
const BaseNotEnoughSol = (p: BaseNotEnoughSolProps) => {
  const network = networkInSentence(p.cluster);
  const faucetUrl =
    p.cluster !== undefined && isFaucetCluster(p.cluster)
      ? faucetUrlWith(DEVNET_FAUCET_SOL)(p.cluster)(p.address)
      : undefined;
  // A refused airdrop rarely goes through on Try again soon after: the web
  // faucet is the way round, spelled out for someone who has never used it
  // No faucet answered: its steps would send the user to another network call
  const isUnreachable = p.cause === NETWORK_UNREACHABLE;
  const steps =
    p.reason === "airdrop_failed" && faucetUrl && !isUnreachable
      ? webFaucetSteps(DEVNET_FAUCET_SOL, "Come back here and press Try again")
      : undefined;

  return (
    <Alert.Root
      tone="danger"
      data-slot="callout"
      role="alert"
      aria-label="Not enough SOL"
    >
      <RiErrorWarningFill aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Alert.Title data-slot="callout-title">
          Not enough {solOn(network)}
        </Alert.Title>
        <Alert.Description render={<div />} className="flex flex-col gap-xs">
          <span>
            Your wallet has {formatSol(p.balance)} SOL, this deploy needs about{" "}
            {formatSol(p.needed)} SOL.
          </span>
          <span>
            {isUnreachable
              ? NETWORK_UNREACHABLE
              : reasonLine(p.reason, network)}
            {p.cause && !isUnreachable && (
              <span className="text-subtle"> {p.cause}</span>
            )}
          </span>
          {steps && (
            <ol
              aria-label="Get SOL from the web faucet"
              className="flex flex-col gap-1"
            >
              {steps.map((step, i) => (
                <li key={step} className="flex gap-xs">
                  <span className="w-3 shrink-0 text-subtle">{i + 1}</span>
                  {step}
                </li>
              ))}
            </ol>
          )}
          <span className="flex items-center gap-xs rounded-control bg-emphasized px-md py-1.5">
            <span className="type-body-xs text-subtle">Wallet</span>
            <code className="type-mono-sm text-strong" title={p.address}>
              {shortKey(p.address)}
            </code>
            <CopyButton
              value={p.address}
              label="Copy the wallet address"
              className="ms-auto"
              onError={reportButtonFailure("copy the wallet address")}
            />
          </span>
        </Alert.Description>
        <div className="mt-xs flex flex-wrap gap-2xs">
          <FundingAction p={p} />
          {faucetUrl && !isUnreachable && (
            <Button
              size="sm"
              variant="ghost"
              endIcon={<RiExternalLinkLine aria-hidden />}
              nativeButton={false}
              // A link that looks like a button: it opens a page, so it keeps a link's role
              role="link"
              render={
                // eslint-disable-next-line jsx-a11y/anchor-has-content -- the Button gives the link its label
                <a href={faucetUrl} target="_blank" rel="noopener noreferrer" />
              }
            >
              Open the web faucet
            </Button>
          )}
          {p.onFund && (
            <Action onClick={p.onFund}>Send from your wallet</Action>
          )}
        </div>
      </div>
    </Alert.Root>
  );
};

export default BaseNotEnoughSol;
