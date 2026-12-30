import {
  RiExternalLinkLine,
  RiRocketFill,
  RiRocketLine,
} from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { Badge } from "@solana/ui/badge";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Link } from "@solana/ui/link";
import type { ReactNode } from "react";

import { UNKNOWN_NETWORK } from "@/constants";
import type { DeployPath, DeployRunState } from "@/entities/deploy-run";
import type { GuideFrom } from "@/features/cli-deploy";
import type { DeployPathReading } from "@/features/deploy";
import {
  BaseBackupLine,
  BaseDeployProgress,
  BaseNotEnoughSol,
  BasePayerChange,
  BaseStaleBuildDialog,
  CLOSES_RULE,
  formatSol,
  getShownPath,
  networkInSentence,
  networkName,
  shortKey,
} from "@/features/deploy";
import { CopyButton } from "@/shared/ds/copy-button";
import {
  StageEmpty,
  StageEmptyActions,
  StageEmptyDescription,
  StageEmptyMedia,
  StageEmptyMeta,
  StageEmptyTitle,
} from "@/shared/ds/stage-empty";
import { StatusDot } from "@/shared/ds/status-dot";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { solAmount } from "@/shared/lib/sol-amount";
import { cn } from "@/shared/lib/utils";

import {
  isDeployBlocked,
  MAINNET_DEPLOY_BLOCKED_LINE,
} from "../../../commands/deploy/mainnet-block";
import type { DeployRecord } from "../state/deploy-history";
import type { DeployView } from "./deploy-view";
import {
  STAGE_ACTION,
  STAGE_BODY,
  STAGE_FOOT,
  STAGE_FRAME,
  STAGE_REPORT,
} from "./stage-layout";

const RocketIcon = icon(RiRocketLine, RiRocketFill);

/**
 * What the chain says about the deployed program; absent when unknown or,
 * for the authority and size, when the program can no longer be upgraded
 */
export interface DeployDetails {
  upgradable: boolean | undefined;
  authority: string | undefined;
  programSize: number | undefined;
}

/**
 * The wallet that pays for the deploy; `balance` is SOL, absent until read.
 * The Playground wallet may name its account; a connected wallet such as
 * Phantom, its own name. Neither carries the other's field.
 */
export type DeployPayer = {
  address: string;
  balance: number | undefined;
} & (
  | {
      playground: true;
      /** The Playground account that pays, named once there are two or more */
      account?: string;
    }
  | {
      playground: false;
      /** The wallet's own name, as "Phantom"; absent when it gave none */
      name?: string;
    }
);

export interface BaseDeployProps {
  /** The cluster's name, `null` until the endpoint has been read */
  cluster: string | null;
  /**
   * There is a binary to deploy: the last build succeeded, or it failed and
   * an earlier one exists (the stage asks before deploying that one)
   */
  built: boolean;
  /**
   * What the stage shows, one at a time (`deployViewFor`). While a deploy runs,
   * a second press would pause it, so the button is held.
   */
  view: DeployView;
  details: DeployDetails;
  /** Every deployment of the project on any network, newest first; the stage reads the network picked from it */
  history: DeployRecord[];
  /** The wallet that pays, Playground or connected; absent while none is current */
  payer: DeployPayer | undefined;
  /** The running deploy's steps */
  run: DeployRunState;
  /**
   * An Explorer link that opens `cluster`, whatever network is selected;
   * `undefined` when the explorer cannot open it, and the link is left out
   */
  addressUrl: (programId: string, cluster: string) => string | undefined;
  txUrl: (signature: string, cluster: string) => string | undefined;
  onDeploy: () => void;
  /** Deploy again, requesting an airdrop for the short wallet */
  onAirdrop: () => void;
  onSignIn: () => void;
  /**
   * "Send from your wallet" for the short wallet at an address: a function
   * when the Fund dialog funds that wallet, else `undefined` and no button
   */
  fundFor?: (address: string) => (() => void) | undefined;
  /** The backup line's Save keypair (`BaseBackupLine`'s `save`) */
  backupSave: ReactNode;
  onDismissBackup: () => void;
  onStaleBuildAnswer: (deploy: boolean) => void;
  onInteract: () => void;
  /** Opens the Build stage, offered while the program is not built */
  onGoToBuild: () => void;
  /** Opens the console, where the terminal has a failed deploy's whole log */
  onShowLog: () => void;
  /** Opens Settings on the network choice, from the summary's Network row */
  onChangeNetwork: () => void;
  /** Settings offers this cluster, so the stage can switch to it */
  isNetworkOffered: (cluster: string) => boolean;
  /** Switches the connection to an offered cluster */
  onShowNetwork: (cluster: string) => void;
  /** The IDL in use, by its program's name; undefined while there is none */
  idlName: string | undefined;
  /** Why the network holds a deploy, while it does; the notice over the stage
   * says it too */
  networkHold?: string;
  /** The secondary "Upload IDL" action (`IdlActions mode="upload-button"`) */
  idlUpload: ReactNode;
  /** "Build the IDL locally", beside Upload IDL */
  idlGuide: ReactNode;
  /**
   * The folded "Program id" block (`ProgramKeypair`): the last row of the
   * facts card before the first deploy on the network picked; after one, the
   * last row of a card under the history, below the IDL
   */
  programKeypair: ReactNode;
  /** Opens the CLI deploy guide; `from` is the control pressed */
  onOpenCliGuide: (from: GuideFrom) => void;
  /**
   * The path of the next deploy while the Kora path is offered (flag on,
   * devnet); `undefined` elsewhere, where the who-pays line has no "Change".
   * While it is read the button is held, so no deploy runs on a payer the
   * line did not name.
   */
  deployPath?: DeployPathReading;
  /** What own SOL costs, as shown ("0.9"); `undefined` while unknown */
  ownCost?: string;
  /** "Change" picked a path; nothing deploys */
  onPickPath?: (path: DeployPath, redeploy: boolean) => void;
  /** "Change" opened, so the connected stage can read the cost it quotes */
  onOpenPathMenu?: () => void;
  /** The Kora program's closing date as shown ("11 Dec"); `undefined` while unread */
  closesOn?: string;
  /** From 2 days before it closes: the warning callout's date */
  closingWarning?: string;
}

/** Why the Deploy button is off, for its tooltip; undefined when it is on */
const deployBlockedReason = (p: BaseDeployProps) => {
  if (p.view.kind === "running") return "A deploy is already running";
  if (p.networkHold) return p.networkHold;
  return p.deployPath === "reading" ? "Checking who pays" : undefined;
};

/**
 * A failed deploy of a built program: the stage maps no failure to a named
 * state (Spec 08 ANY-00), so the pill runs the deploy again and says so. With
 * no build the pill is Go to Build instead (Spec 03 DEP-07).
 */
const offersRetry = (p: BaseDeployProps) => p.built && p.view.kind === "failed";

const deployLabel = (p: BaseDeployProps, redeploy: boolean) => {
  if (p.view.kind === "running")
    return redeploy ? "Upgrading..." : "Deploying...";
  if (offersRetry(p)) return "Try again";
  const where = deployNetwork(p);
  return redeploy ? `Redeploy to ${where}` : `Deploy to ${where}`;
};

/**
 * The cluster in the deploy button's label and the stage's prose, lowercase
 * mid-sentence: "mainnet" for mainnet; "the network" until the endpoint
 * has been read
 */
const deployNetwork = (p: BaseDeployProps) =>
  networkInSentence(p.cluster) ?? UNKNOWN_NETWORK;

/**
 * Who pays, before a deploy. With no wallet current, the deploy makes the
 * Playground wallet. Free SOL is promised on devnet only, the network Spec 03's
 * line names; testnet and localnet airdrop too, but the line stays
 * silent there, and so it does while the cluster is unknown.
 */
const payerLine = (p: BaseDeployProps) => {
  if (p.deployPath === "reading") return "Checking who pays...";
  if (p.deployPath === "unknown") return "Who pays is checked when you deploy";
  if (p.deployPath?.path === "kora") return "Free, paid by Kora";
  const payer = p.payer;
  if (!payer) {
    return p.cluster === "devnet"
      ? "From your Playground wallet · free devnet SOL"
      : "From your Playground wallet";
  }
  const balance =
    payer.balance === undefined ? "" : ` · ${solAmount(payer.balance)}`;
  if (!payer.playground) {
    const which = payer.name ?? "your wallet";
    return `From ${which} · ${shortKey(payer.address)}${balance}`;
  }
  // With two or more accounts the account is the payer's name: "From Wallet 2"
  // (Almaz, 25 Nov)
  const which = payer.account ?? "your Playground wallet";
  return `From ${which} · ${shortKey(payer.address)}${balance}`;
};

/**
 * What a deploy from a connected wallet asks of it (`commands/deploy`), on its
 * own line under the payer, so the payer stays one line to scan
 */
const PayerNote = ({ p }: { p: BaseDeployProps }) =>
  p.payer &&
  !p.payer.playground &&
  p.payer.name &&
  (p.deployPath === undefined ||
    getShownPath(p.deployPath)?.path === "own_sol") ? (
    <span className="block text-subtle">
      {p.payer.name} asks twice: to send SOL for the deploy, then to deploy.
    </span>
  ) : // eslint-disable-next-line unicorn/no-null -- a component that draws nothing returns `null`
  null;

/**
 * The stage's prose. `latest` is the latest deployment on the network picked
 * now; a project deployed only on other networks gets `ElsewhereLine` instead.
 */
const description = (p: BaseDeployProps, latest: DeployRecord | undefined) => {
  if (isDeployBlocked(p.cluster)) return MAINNET_DEPLOY_BLOCKED_LINE;
  if (!p.built) return "Build the program first.";
  if (latest) {
    return "The program id stays constant across deploys; redeploying upgrades it in place.";
  }
  return `Deploying sends the compiled program to ${deployNetwork(p)}.`;
};

/**
 * The newest deployment on another network, while the network picked has
 * none (Spec 08's EMPTY-14). Said only once the network is known: until then
 * there is no "here" to set against the others.
 */
const deployedElsewhere = (
  p: BaseDeployProps,
  latest: DeployRecord | undefined
) =>
  latest === undefined && p.cluster && !isDeployBlocked(p.cluster)
    ? p.history.find((r) => r.cluster !== p.cluster)
    : undefined;

/** The stage's title: "Nothing on testnet" while only other networks have deployments */
const title = (p: BaseDeployProps, latest: DeployRecord | undefined) => {
  if (latest) return "Deploy";
  if (p.built && deployedElsewhere(p, latest)) {
    return `Nothing on ${networkInSentence(p.cluster) ?? UNKNOWN_NETWORK}`;
  }
  return "Nothing deployed yet";
};

/**
 * EMPTY-14's line, with Show {network} in it as a link when Settings offers
 * that network: the pill keeps the stage's one way on, and the link sits with
 * the sentence it answers. Off while a deploy runs: the deploy's record takes
 * the network read when it ends, so a switch here would file it under this one.
 */
const ElsewhereLine = ({
  p,
  elsewhere,
}: {
  p: BaseDeployProps;
  elsewhere: DeployRecord;
}) => {
  const where = networkInSentence(elsewhere.cluster) ?? UNKNOWN_NETWORK;
  return (
    <StageEmptyDescription>
      {`This project has deploys on ${where}. `}
      {p.isNetworkOffered(elsewhere.cluster) && (
        <Link
          color="neutral"
          render={
            <button
              type="button"
              disabled={p.view.kind === "running"}
              className="disabled:cursor-not-allowed disabled:text-disabled"
            />
          }
          onClick={() => p.onShowNetwork(elsewhere.cluster)}
        >
          {`Show ${where}`}
        </Link>
      )}
    </StageEmptyDescription>
  );
};

/** An Explorer link whose text names the network it opens */
const ExplorerLink = ({
  href,
  label,
  children,
  className,
}: {
  href: string;
  label: string;
  children: ReactNode;
  className?: string;
}) => (
  <Button
    size="sm"
    variant="ghost"
    className={className}
    endIcon={<RiExternalLinkLine aria-hidden />}
    nativeButton={false}
    // A link that looks like a button: it opens a page, so it keeps a link's role
    role="link"
    aria-label={label}
    render={
      // eslint-disable-next-line jsx-a11y/anchor-has-content -- the Button gives the link its label
      <a href={href} target="_blank" rel="noopener noreferrer" />
    }
  >
    {children}
  </Button>
);

/** A labelled fact in the result block */
const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <>
    <dt className="text-subtle">{name}</dt>
    <dd className="min-w-0 type-mono-xs break-all text-strong">{children}</dd>
  </>
);

/** After a deploy: what happened, the program id to copy, where to see it */
const DeployResult = ({
  latest,
  p,
}: {
  latest: DeployRecord;
  p: BaseDeployProps;
}) => {
  const { upgradable, authority, programSize } = p.details;
  const network = networkName(latest.cluster);
  const programUrl = p.addressUrl(latest.programId, latest.cluster);
  const txUrl = latest.signature && p.txUrl(latest.signature, latest.cluster);
  return (
    <div
      role="status"
      aria-label="Deploy result"
      className="flex w-full flex-col gap-md rounded-card bg-elevated p-lg"
    >
      <div className="flex items-center gap-xs type-body-sm-strong text-strong">
        <StatusDot variant="success" size="lg" />
        {latest.upgraded
          ? "Upgraded. The program id stays the same."
          : `Deployed to ${
              networkInSentence(latest.cluster) ?? UNKNOWN_NETWORK
            }`}
      </div>
      <div className="flex items-center gap-xs rounded-control bg-emphasized px-md py-xs">
        <span className="shrink-0 type-body-xs text-subtle">Program id</span>
        <code
          className="min-w-0 truncate type-mono-sm text-strong"
          title={latest.programId}
        >
          {shortKey(latest.programId)}
        </code>
        <CopyButton
          value={latest.programId}
          label="Copy the program id"
          className="ms-auto"
          onError={reportButtonFailure("copy the program id")}
        />
      </div>
      <dl className="grid grid-cols-[7rem_1fr] gap-x-md gap-y-2xs type-body-xs">
        {latest.path === "kora" && <Fact name="Cost">Free, paid by Kora</Fact>}
        {latest.path !== "kora" && latest.cost !== undefined && (
          <Fact name="Cost">{formatSol(latest.cost)} SOL</Fact>
        )}
        {upgradable !== undefined && (
          <Fact name="Upgradable">{upgradable ? "Yes" : "No"}</Fact>
        )}
        {authority && <Fact name="Authority">{authority}</Fact>}
        {programSize !== undefined && (
          <Fact name="Program size">
            {programSize.toLocaleString("en-US")} bytes
          </Fact>
        )}
        <Fact name="When">{new Date(latest.at).toLocaleString()}</Fact>
      </dl>
      {latest.path === "kora" && (
        <p className="m-0 type-body-xs text-subtle">
          {p.closesOn ? `${CLOSES_RULE} · ${p.closesOn}` : CLOSES_RULE}
        </p>
      )}
      <div className="flex flex-wrap gap-2xs">
        <Button size="sm" variant="tertiary" onClick={p.onInteract}>
          Interact
        </Button>
        {programUrl && (
          <ExplorerLink
            href={programUrl}
            label={`View latest deployment (${latest.programId}) on Explorer (${network})`}
          >
            View on Explorer ({network})
          </ExplorerLink>
        )}
        {txUrl && (
          <ExplorerLink
            href={txUrl}
            label={`View latest deployment transaction (${latest.signature}) on Explorer (${network})`}
          >
            Transaction ({network})
          </ExplorerLink>
        )}
      </div>
      {p.view.kind === "idle" && p.view.backup && (
        <BaseBackupLine
          cluster={latest.cluster}
          save={p.backupSave}
          onDismiss={p.onDismissBackup}
        />
      )}
    </div>
  );
};

/** A history row's Explorer link, left out when the explorer cannot open its network */
const HistoryLink = ({ p, r }: { p: BaseDeployProps; r: DeployRecord }) => {
  const href = p.addressUrl(r.programId, r.cluster);
  // eslint-disable-next-line unicorn/no-null -- a React component renders nothing with null
  if (!href) return null;
  const network = networkName(r.cluster);
  return (
    <ExplorerLink
      href={href}
      className="-me-2"
      label={`View deployment (${r.programId}) on Explorer (${network})`}
    >
      Explorer<span className="max-md:hidden"> ({network})</span>
    </ExplorerLink>
  );
};

/**
 * Every deployment on any network, newest first, each row under its own
 * network; drawn whenever one exists, even while the network picked has none,
 * so a deployment elsewhere is never hidden
 */
const History = ({ p }: { p: BaseDeployProps }) => (
  // A card of rows like the summary's, read from the left: the network, the
  // program and when, its Explorer link at the end
  <section
    aria-label="History"
    className="flex w-full max-w-[28rem] shrink-0 flex-col gap-xs text-start"
  >
    <h3 className="m-0 px-1 type-body-xs-strong text-subtle">History</h3>
    <ul className="m-0 flex list-none flex-col divide-y divide-separator overflow-hidden rounded-card bg-elevated p-0">
      {p.history.map((r) => (
        <li
          key={r.id}
          className="flex min-h-10 items-center gap-md px-lg py-row type-body-xs"
        >
          <Badge className="shrink-0">{networkName(r.cluster)}</Badge>
          {/* The id over its time, so neither is cut to a stray mark in a
              narrow stage; the Explorer link keeps the row's end */}
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="truncate type-mono-xs" title={r.programId}>
              {r.programId.slice(0, 8)}&hellip;{r.programId.slice(-4)}
            </span>
            <span className="truncate text-subtle">
              {new Date(r.at).toLocaleString(undefined, {
                dateStyle: "short",
                timeStyle: "short",
              })}
            </span>
          </span>
          <HistoryLink p={p} r={r} />
        </li>
      ))}
    </ul>
  </section>
);

/** A row of the summary: what, then its value at the right */
const SummaryRow = ({
  name,
  label,
  children,
}: {
  name: string;
  label?: string;
  children: ReactNode;
}) => (
  <div
    aria-label={label}
    className="flex min-h-10 items-center justify-between gap-lg px-lg py-xs"
  >
    <dt className="shrink-0 type-body-xs text-subtle">{name}</dt>
    <dd className="flex min-w-0 items-center gap-2xs type-body-xs text-strong">
      {children}
    </dd>
  </div>
);

/** The IDL in use, by its program's name, as a row of a facts card */
const IdlRow = ({ name }: { name: string }) => (
  <SummaryRow name="IDL">
    <code className="min-w-0 truncate type-mono-xs">{name}</code>
  </SummaryRow>
);

/**
 * Before the first deploy on the network picked (Spec 08's EMPTY-03, Spec
 * 03's "Deploy stage before a deploy"): the facts of the deploy in one card of
 * rows, as review screens set them (PayPal, Remote, v0), not a stack of
 * centred lines. The network row carries Change; the IDL in use is a fact
 * here, not a note beside its button; who pays follows the facts in Spec 03's
 * words, and the program id closes the card.
 */
const BeforeDeploySummary = ({
  p,
  running,
}: {
  p: BaseDeployProps;
  running: boolean;
}) => (
  // 24 px under the title and its line (the stage's 16 and 8 more): the
  // facts are a group of their own
  <div className="mt-xs w-full max-w-[28rem] shrink-0 overflow-hidden rounded-card bg-elevated text-start">
    <dl className="m-0 divide-y divide-separator">
      {p.cluster && (
        <SummaryRow name="Network" label="Network">
          <StatusDot />
          {networkName(p.cluster)}
          {/* The value's own type and line, on the row's baseline; the
              link's colour, so the action reads apart from the fact */}
          <Link
            className="ms-xs"
            render={
              <button
                type="button"
                // A deploy keeps the network it started on
                disabled={running}
                className="disabled:cursor-not-allowed disabled:text-disabled"
              />
            }
            onClick={p.onChangeNetwork}
          >
            Change
          </Link>
        </SummaryRow>
      )}
      {p.idlName && <IdlRow name={p.idlName} />}
    </dl>
    {p.built && !running && !isDeployBlocked(p.cluster) && (
      <p
        aria-label="Who pays"
        className="m-0 border-t border-separator px-lg py-sm type-body-xs text-subtle"
      >
        {payerLine(p)}
        <BasePayerChange
          view={getShownPath(p.deployPath)}
          ownCost={p.ownCost}
          onPick={p.onPickPath}
          onOpen={() => p.onOpenPathMenu?.()}
        />
        <PayerNote p={p} />
      </p>
    )}
    {/* The last row: the program id, which unfolds into its keypair */}
    <div className="border-t border-separator">{p.programKeypair}</div>
  </div>
);

/**
 * The stage's one way on: the CLI guide on mainnet, where deploys are refused
 * in the beta (HOO-2728); Go to Build until there is a build; then the deploy.
 * A faded Deploy beside a link read as three kinds of button for two steps.
 */
const DeployPill = ({
  p,
  isBlocked,
  redeploy,
}: {
  p: BaseDeployProps;
  isBlocked: boolean;
  redeploy: boolean;
}) => {
  const running = p.view.kind === "running";
  if (isBlocked) {
    return (
      <Button
        data-slot="brand-button"
        size={STAGE_ACTION}
        onClick={() => p.onOpenCliGuide("mainnet-blocked")}
      >
        Deploy from your machine
      </Button>
    );
  }
  if (!p.built) {
    return (
      <Button
        data-slot="brand-button"
        size={STAGE_ACTION}
        onClick={p.onGoToBuild}
      >
        Go to Build
      </Button>
    );
  }
  return (
    <Button
      data-slot="brand-button"
      size={STAGE_ACTION}
      disabled={deployBlockedReason(p) !== undefined}
      aria-busy={running || undefined}
      title={deployBlockedReason(p)}
      onClick={p.onDeploy}
    >
      {deployLabel(p, redeploy)}
    </Button>
  );
};

/**
 * The Deploy stage, drawn from props alone; `Deploy` connects it. It reads
 * the network picked now: before the first deploy there it is the
 * prototype's empty stage, centred: the summary, then History when other
 * networks have deployments, then the pill, Go to Build until there is a
 * build. "Upload IDL" and "Deploy with the CLI" follow the pill on a desk and
 * sit above the pinned foot on a phone. After a deploy it shows the result
 * and the history, read from the left. The CLI guide's button shows on every
 * cluster but mainnet, where deploys are refused in the beta (HOO-2728) and
 * the pill itself opens the guide.
 */
const BaseDeploy = (p: BaseDeployProps) => {
  // Each network keeps its own deployments: the stage reads only the
  // network picked now, so a program deployed elsewhere leaves it empty here.
  // History still lists every network, each row under its own.
  const onNetwork = p.history.filter((r) => r.cluster === p.cluster);
  const latest = onNetwork[0];
  const n = onNetwork.length;
  // Before the first deploy here the summary's Network row names the
  // network, with Change; after one the meta line names it and counts the
  // deployments
  const meta = latest
    ? [
        p.cluster && networkName(p.cluster),
        `${n} deployment${n === 1 ? "" : "s"}`,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  const elsewhere = p.built ? deployedElsewhere(p, latest) : undefined;
  const { view } = p;
  const running = view.kind === "running";
  const isBlocked = isDeployBlocked(p.cluster);

  return (
    <div data-ds className={STAGE_FRAME}>
      <StageEmpty className={cn(STAGE_BODY, latest && STAGE_REPORT)}>
        {latest && (
          <StageEmptyMedia>
            <RocketIcon aria-hidden />
          </StageEmptyMedia>
        )}
        <StageEmptyTitle>{title(p, latest)}</StageEmptyTitle>
        {meta && <StageEmptyMeta>{meta}</StageEmptyMeta>}
        {elsewhere ? (
          <ElsewhereLine p={p} elsewhere={elsewhere} />
        ) : (
          <StageEmptyDescription>
            {description(p, latest)}
          </StageEmptyDescription>
        )}
        {!latest && <BeforeDeploySummary p={p} running={running} />}
        {latest && p.built && !running && !isBlocked && (
          <p aria-label="Who pays" className="type-body-xs text-subtle">
            {payerLine(p)}
            <BasePayerChange
              view={getShownPath(p.deployPath)}
              ownCost={p.ownCost}
              onPick={p.onPickPath}
              onOpen={() => p.onOpenPathMenu?.()}
            />
            <PayerNote p={p} />
          </p>
        )}

        {view.kind === "funding" && (
          <BaseNotEnoughSol
            cluster={p.cluster ?? undefined}
            reason={view.stop.reason}
            balance={view.stop.balance}
            needed={view.stop.needed}
            address={view.stop.address}
            cause={view.stop.cause}
            onRetry={p.onDeploy}
            onAirdrop={p.onAirdrop}
            onSignIn={p.onSignIn}
            onFund={p.fundFor?.(view.stop.address)}
          />
        )}
        {view.kind === "rebuild" && (
          <Alert.Root
            tone="warning"
            data-slot="callout"
            role="alert"
            className="w-full text-start"
          >
            <Alert.Description className="type-body-sm flex min-w-0 flex-1 flex-col items-start gap-sm">
              <span>{view.message}</span>
              <Button size="sm" variant="tertiary" onClick={p.onGoToBuild}>
                Go to Build
              </Button>
            </Alert.Description>
          </Alert.Root>
        )}
        {p.closingWarning && (
          <Alert.Root
            tone="warning"
            data-slot="callout"
            role="alert"
            className="w-full text-start"
          >
            <Alert.Description className="type-body-sm">
              {`This program closes on ${p.closingWarning}. After that, deploying gets a new program id. Send it a transaction to keep it.`}
            </Alert.Description>
          </Alert.Root>
        )}
        {view.kind === "failed" && (
          <Alert.Root
            tone="danger"
            data-slot="callout"
            role="alert"
            className="w-full text-start"
          >
            <Alert.Description className="type-body-sm">
              Could not deploy. The full log has the details.
            </Alert.Description>
          </Alert.Root>
        )}
        {latest && <DeployResult latest={latest} p={p} />}
        {p.history.length > 0 && <History p={p} />}
        {latest && (
          // After a deploy the summary's card keeps what can still change:
          // the IDL, replaceable from this stage, and the id
          <div className="w-full max-w-[28rem] shrink-0 overflow-hidden rounded-card bg-elevated text-start">
            {p.idlName && (
              <dl className="m-0 border-b border-separator">
                <IdlRow name={p.idlName} />
              </dl>
            )}
            {p.programKeypair}
          </div>
        )}
        <BaseStaleBuildDialog
          open={view.kind === "running" && view.askingStaleBuild}
          onAnswer={p.onStaleBuildAnswer}
        />
        <StageEmptyActions
          // On a phone the foot is solid, so the history scrolling under it
          // never shows through; no rule, which over an empty stage only
          // cut the pill off from the page
          className={cn(STAGE_FOOT, "max-md:order-last")}
        >
          {running && p.run.step && <BaseDeployProgress state={p.run} />}
          <DeployPill
            p={p}
            isBlocked={isBlocked}
            redeploy={latest !== undefined}
          />
        </StageEmptyActions>
        {/* The other ways on, one kind of button: outlines in the
            pill's height and shape. They follow the pill in the page, so
            focus reaches the pill first; on a desk they are drawn after it,
            on a phone above the foot (the foot's `order-last`, which must
            stay the last child drawn), and only the pill is pinned, as review
            screens pin their one action. There focus still meets the pill
            first: it is the stage's one way on */}
        <div
          data-slot="deploy-outlines"
          className="flex flex-wrap items-center justify-center gap-2xs max-md:grid max-md:w-full max-md:grid-cols-2 max-md:[&_[data-variant=secondary]]:w-full max-md:[&>span]:w-full max-md:[&>span>div]:w-full"
        >
          {offersRetry(p) && (
            <Button
              variant="secondary"
              size={STAGE_ACTION}
              onClick={p.onShowLog}
            >
              Show full log
            </Button>
          )}
          {p.idlUpload}
          {p.idlGuide}
          {!isBlocked && (
            <Button
              variant="secondary"
              size={STAGE_ACTION}
              onClick={() => p.onOpenCliGuide("deploy-stage")}
            >
              Deploy with the CLI
            </Button>
          )}
        </div>
      </StageEmpty>
    </div>
  );
};

export default BaseDeploy;
