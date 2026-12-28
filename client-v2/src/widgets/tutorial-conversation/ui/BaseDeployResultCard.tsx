import {
  RiArrowDownSLine,
  RiCheckLine,
  RiCloseCircleFill,
  RiCloseCircleLine,
  RiExternalLinkLine,
  RiFileCopyLine,
  RiWallet3Fill,
  RiWallet3Line,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Collapsible } from "@solana/ui/collapsible";
import { icon } from "@solana/ui/icon";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";

import type { RunResult } from "@/features/tutorial-conversation";
import { AsyncButton } from "@/shared/ds/async-button";
import { CopyButton } from "@/shared/ds/copy-button";
import { devnetExplorerUrl } from "@/shared/lib/devnet-explorer";
import { DEVNET_FAUCET_SOL, faucetUrlWith } from "@/shared/lib/faucet";
import { airdropCause } from "@/shared/lib/faucet-limit";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { shortKey } from "@/shared/lib/short-key";
import { cn } from "@/shared/lib/utils";

import BaseStoppedCard from "./BaseStoppedCard";
import FaucetSteps from "./FaucetSteps";
import { formatSeconds, Prose, READ } from "./Prose";
import WalletAddress from "./WalletAddress";

const CircleX = icon(RiCloseCircleLine, RiCloseCircleFill);
const Wallet = icon(RiWallet3Line, RiWallet3Fill);

/**
 * A deploy's or a build-and-deploy's result, landed or not, or an airdrop's
 * that did not land: an airdrop shares the deploy's failed cards, and one
 * that landed posts no result card, its record says what it did (HOO-2677)
 */
export type DeployResult = Exclude<
  Extract<RunResult, { act: "airdrop" | "deploy" | "buildDeploy" }>,
  { act: "airdrop"; ok: true }
>;

/** Whether a result is drawn by this card */
export const isDeployResult = (r: RunResult): r is DeployResult =>
  r.act === "deploy" ||
  r.act === "buildDeploy" ||
  (r.act === "airdrop" && !r.ok);

export interface BaseDeployResultCardProps {
  result: DeployResult;
  /** A failure that is still the act's latest run, before the step moved on */
  open: boolean;
  /** Open the terminal, where the deploy printed its lines */
  onShowLog: () => void;
  /** Make the Playground wallet, then run the deploy again */
  onCreateWallet: () => Promise<unknown> | void;
  /**
   * A new program keypair for the workspace, then the deploy again, which
   * builds for it and ships to a fresh address: the way on from a program
   * that cannot be upgraded from here
   */
  onNewProgramId: () => void;
  /** Open the Fund dialog from the short-wallet card; no button without it */
  onFund?: () => void;
}

/** The way on from a program this wallet cannot upgrade (HOO-2806) */
export const NEW_PROGRAM_ID = "Deploy under a new program id";

/** Lamports as SOL, to four places at most */
const sol = (lamports: number) =>
  String(Math.round((lamports / 1e9) * 10000) / 10000);

/** An estimate reads as one: "about 2.81 SOL", never four decimals */
const aboutSol = (lamports: number) =>
  String(Math.round((lamports / 1e9) * 100) / 100);

/** The red head every failed deploy shares, 48 tall while it waits on the learner */
const FailedHead = ({ title, open }: { title: string; open: boolean }) => (
  <div
    className={cn(
      "flex items-center gap-xs bg-danger-muted",
      open ? "h-12 px-lg" : "h-9 px-md"
    )}
  >
    <CircleX aria-hidden="true" className="size-icon-sm shrink-0 text-danger" />
    <span className="type-label-sm text-strong">{title}</span>
  </div>
);

const FailedCard = ({
  title,
  open,
  children,
}: {
  title: string;
  open: boolean;
  children: ReactNode;
}) => (
  <div
    role="status"
    className={cn(
      "overflow-hidden border border-danger bg-elevated",
      open ? "rounded-card" : "rounded-control"
    )}
  >
    <FailedHead title={title} open={open} />
    {open && (
      <div className="flex flex-col gap-lg border-t border-separator px-lg py-lg">
        {children}
      </div>
    )}
  </div>
);

/**
 * What a deploy came back with (`tutorial-runs`, "Deploy goes from the
 * learner's wallet on devnet"), drawn as Almaz's prototype has it
 * (`tutorial-v2`, `ResultCard.tsx`; where its SPEC table differs, the code
 * wins). Landed: one row, "Deployed to devnet" or "Upgraded <id>", whose
 * chevron opens what it did, the program's and the transaction's devnet
 * Explorer links, and Log, which opens the terminal. The red short-wallet
 * card says how short the wallet is (and, after an airdrop, that the faucet
 * is at its limit), gives its address to copy and the faucet;
 * the feed's Try again act card under it runs the deploy again. No wallet
 * offers to make one. A program this wallet cannot upgrade, immutable or
 * another wallet's, offers "Deploy under a new program id" (HOO-2806). Once the step moves on, a failure folds to its head.
 */
const BaseDeployResultCard = ({
  result,
  open,
  onShowLog,
  onCreateWallet,
  onNewProgramId,
  onFund,
}: BaseDeployResultCardProps) => {
  if (result.ok) return <LandedCard result={result} onShowLog={onShowLog} />;
  switch (result.reason) {
    case "no_funds":
      return (
        <FailedCard title="Not enough devnet SOL" open={open}>
          <p className={READ}>
            {`Your wallet has ${sol(
              result.balance
            )} SOL, and this deploy needs about ${aboutSol(result.cost)} SOL.${
              // Only the airdrop asked the faucet; a deploy found the wallet
              // short on its own
              result.act === "airdrop" ? ` ${airdropCause(result.message)}` : ""
            }`}
          </p>
          <FaucetSteps />
          {/* The whole address, to check against a faucet's field: it
              breaks across lines only where the card is too narrow for it */}
          <div className="flex flex-wrap items-center gap-x-md gap-y-1 type-body-xs">
            <span className="shrink-0 text-subtle">Your wallet</span>
            <WalletAddress address={result.address}>
              <CopyButton
                value={result.address}
                label="Copy the wallet address"
                onError={reportButtonFailure("copy the wallet address")}
                // 44 px under a finger, without growing the row
                className="ms-1 align-middle pointer-coarse:-my-2.5 pointer-coarse:size-11"
              />
            </WalletAddress>
          </div>
          <div className="flex flex-wrap gap-2xs max-sm:flex-col max-sm:items-stretch">
            <Button
              variant="tertiary"
              nativeButton={false}
              render={
                // The Button's label fills it; Base UI gives a non-native
                // button the button role, and this one is a link
                // eslint-disable-next-line jsx-a11y/anchor-has-content, jsx-a11y/no-redundant-roles -- see above
                <a
                  href={faucetUrlWith(DEVNET_FAUCET_SOL)("devnet")(
                    result.address
                  )}
                  target="_blank"
                  rel="noreferrer"
                  role="link"
                />
              }
              endIcon={<RiExternalLinkLine aria-hidden="true" />}
            >
              Open the web faucet
            </Button>
            {onFund && (
              <Button variant="tertiary" onClick={onFund}>
                Send from your wallet
              </Button>
            )}
          </div>
        </FailedCard>
      );
    case "no_wallet":
      return (
        <FailedCard title="No wallet" open={open}>
          <p className={READ}>
            A deploy pays from a Playground wallet. Create one in this browser
            and the deploy runs.
          </p>
          <div className="flex max-sm:flex-col max-sm:items-stretch">
            <AsyncButton
              variant="primary"
              onClick={async () => {
                await onCreateWallet();
              }}
              onError={reportButtonFailure("create the wallet")}
              startIcon={<Wallet aria-hidden="true" />}
            >
              Create wallet
            </AsyncButton>
          </div>
        </FailedCard>
      );
    case "immutable":
      return (
        <FailedCard title="Not upgradable" open={open}>
          <p className={READ}>
            This program can no longer be upgraded, so the new code can&apos;t
            go to its address. Deploy it under a new program id: it builds again
            and ships to a fresh address.
          </p>
          <div className="flex max-sm:flex-col max-sm:items-stretch">
            <Button variant="primary" onClick={onNewProgramId}>
              {NEW_PROGRAM_ID}
            </Button>
          </div>
        </FailedCard>
      );
    case "not_authority":
      return (
        <FailedCard title="Not your program" open={open}>
          <p className={READ}>
            {`${result.message} Switch to the wallet that deployed it and press Try again, or deploy it under a new program id.`}
          </p>
          <div className="flex max-sm:flex-col max-sm:items-stretch">
            <Button variant="secondary" onClick={onNewProgramId}>
              {NEW_PROGRAM_ID}
            </Button>
          </div>
        </FailedCard>
      );
    case "failed":
      return (
        <FailedCard
          title={result.act === "airdrop" ? "Airdrop failed" : "Deploy failed"}
          open={open}
        >
          <p className="break-words border-s-2 border-danger ps-md type-mono-code text-strong">
            {result.message}
          </p>
        </FailedCard>
      );
    // The learner's Stop: nothing failed (HOO-2822)
    case "stopped":
      return <BaseStoppedCard act={result.act} />;
    default: {
      // A reason `RunResult` adds must get its own card here
      const unknown: never = result;
      return unknown;
    }
  }
};

/** The details' quiet controls: small text, subtle, brightening on hover */
const QUIET =
  "inline-flex items-center gap-2xs rounded-item whitespace-nowrap type-body-sm text-subtle transition-colors hover:text-strong focus-visible:focus-ring max-sm:min-h-11";

/**
 * The landed head as the disclosure: the row's full width and height, its
 * own hover, a focus ring drawn inside the card's clip
 */
const TRIGGER =
  "h-9 w-full gap-xs rounded-none px-md text-start hover:bg-elevated-hover focus-visible:focus-ring-inset max-sm:h-11";

/**
 * What a landed deploy did, in one sentence as the prototype's
 * `DeployDetails` says it: where the program lives, what the deploy took
 * and, when known, what it cost
 */
const sentenceOf = (r: Extract<DeployResult, { ok: true }>) => {
  const id = `\`${shortKey(r.programId)}\``;
  const where = r.upgraded
    ? `Your program at ${id} now runs the new code.`
    : `Your program now lives on devnet at ${id}.`;
  let what = "The deploy";
  if (r.upgraded) what = "The upgrade";
  else if (r.act === "buildDeploy") what = "The build and deploy";
  // A deploy recognised from the chain after a reload has no known cost
  const cost =
    r.lamports === null
      ? ""
      : ` and ${sol(r.lamports)} test SOL from your wallet`;
  return `${where} ${what} took ${formatSeconds(r.seconds)}${cost}.`;
};

/**
 * One row, as the prototype's other successful results: the status and the
 * chevron. Where the program lives, what it took, Copy id, the program's and
 * the transaction's Explorer links and Log wait in the details.
 */
const LandedCard = ({
  result,
  onShowLog,
}: {
  result: Extract<DeployResult, { ok: true }>;
  onShowLog: () => void;
}) => {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  // "Copied" stands long enough to be read, then Copy id is offered again
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(t);
  }, [copied]);
  const title = result.upgraded
    ? `Upgraded ${shortKey(result.programId)}`
    : "Deployed to devnet";
  return (
    <Collapsible.Root
      open={open}
      onOpenChange={setOpen}
      className="overflow-hidden rounded-control border border-default bg-elevated"
    >
      {/* A column, so the inline trigger is laid out as a block, the row's width */}
      <div role="status" className="flex flex-col">
        {/* The design system's disclosure: its chevron comes last, turning as it opens */}
        <Collapsible.Trigger className={TRIGGER}>
          <RiCheckLine
            aria-hidden="true"
            className="size-icon-sm shrink-0 text-success"
          />
          <span className="min-w-0 flex-1 truncate type-label-sm text-strong">
            {title}
          </span>
          <span className="sr-only">Details</span>
        </Collapsible.Trigger>
      </div>
      <Collapsible.Panel>
        <div className="mx-md flex flex-col gap-xs border-t border-separator pt-md pb-md">
          {/* The short id is one chip: broken across lines it reads as two keys */}
          <p className={cn(READ, "text-pretty [&_code]:whitespace-nowrap")}>
            <Prose text={sentenceOf(result)} />
          </p>
          <div className="flex flex-wrap items-center gap-x-lg gap-y-1">
            {/* Labelled, as the prototype's details row: an icon alone read
                as decoration beside Explorer and Log. `CopyButton` draws an
                icon only, and `shared/ui` changes in the design system, not
                here (TODO: a labelled CopyButton there) */}
            <button
              type="button"
              aria-label="Copy id"
              onClick={() => {
                Promise.resolve()
                  .then(() => navigator.clipboard.writeText(result.programId))
                  .then(() => setCopied(true))
                  .catch(reportButtonFailure("copy the program id"));
              }}
              className={QUIET}
            >
              {copied ? (
                <RiCheckLine aria-hidden="true" className="size-3.5" />
              ) : (
                <RiFileCopyLine aria-hidden="true" className="size-3.5" />
              )}
              <span aria-live="polite">{copied ? "Copied" : "Copy id"}</span>
            </button>
            <a
              href={devnetExplorerUrl({
                kind: "address",
                value: result.programId,
              })}
              target="_blank"
              rel="noreferrer"
              className={QUIET}
            >
              <RiExternalLinkLine aria-hidden="true" className="size-3.5" />
              Explorer
            </a>
            <a
              href={devnetExplorerUrl({ kind: "tx", value: result.signature })}
              target="_blank"
              rel="noreferrer"
              title={result.signature}
              className={QUIET}
            >
              <RiExternalLinkLine aria-hidden="true" className="size-3.5" />
              Transaction
            </a>
            <button
              type="button"
              onClick={onShowLog}
              className={cn(QUIET, "ms-auto")}
            >
              Log
              <RiArrowDownSLine aria-hidden="true" className="size-3.5" />
            </button>
          </div>
        </div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
};

export default BaseDeployResultCard;
