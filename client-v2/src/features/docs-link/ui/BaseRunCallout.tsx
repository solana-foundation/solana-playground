import {
  RiCheckboxCircleFill,
  RiErrorWarningFill,
  RiInformationFill,
  RiWallet3Fill,
} from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { Button } from "@solana/ui/button";
import { Link } from "@solana/ui/link";
import type { FC, ReactNode } from "react";

import { CopyButton } from "@/shared/ds/copy-button";
import { faucetUrlFor } from "@/shared/lib/faucet";

import { restingOf } from "../model/resting";
import type { RunState } from "../model/run";

/** Where the open project came from, when a docs link opened it */
export interface RunSourceInfo {
  title: string;
  /** The page the link came from, already checked to be an `https:` Solana page */
  from?: string;
}

export interface BaseRunCalloutProps {
  state: RunState;
  /** Absent when no docs link opened the project */
  source?: RunSourceInfo;
  onRunAgain: () => void;
  onCheckAgain: () => void;
  onNotNow: () => void;
  onCopyError: (error: unknown) => void;
}

const hostOf = (from: string) => new URL(from).hostname;

const sol = (amount: number) => `${Number(amount.toFixed(4))} SOL`;

interface NoteProps {
  /** The callout's `data-state`, which the tests and the stand read */
  state: string;
  tone: "info" | "success" | "danger";
  icon: ReactNode;
  title: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
}

/** The row of an alert's actions, under its words: the first raised, the rest ghost */
const Actions = ({ children }: { children: ReactNode }) => (
  <div className="mt-xs flex flex-wrap gap-2xs">{children}</div>
);

/** One of the callout's plain states: an icon, a title, a line, buttons */
const Note: FC<NoteProps> = ({
  state,
  tone,
  icon,
  title,
  children,
  actions,
}) => (
  <Alert.Root
    id="client-run-callout"
    data-slot="callout"
    data-state={state}
    tone={tone}
    role={tone === "danger" ? "alert" : "note"}
    className="mb-xs"
  >
    {icon}
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <Alert.Title>{title}</Alert.Title>
      <Alert.Description>{children}</Alert.Description>
      {actions && <Actions>{actions}</Actions>}
    </div>
  </Alert.Root>
);

/**
 * The one note above the code of a project with no program: where it came
 * from before a run, how the run ended after it, or what it needs to run.
 */
const BaseRunCallout: FC<BaseRunCalloutProps> = ({
  state,
  source,
  onRunAgain,
  onCheckAgain,
  onNotNow,
  onCopyError,
}) => {
  const again = (
    <Button size="sm" variant="raised" onClick={onRunAgain}>
      Run again
    </Button>
  );

  // Under any other overlay (a run going, the question before a link's first
  // Run) the callout keeps what was there; the funding card is its own
  const shown = state.kind === "funding" ? state : restingOf(state);
  switch (shown.kind) {
    case "idle": {
      // eslint-disable-next-line unicorn/no-null -- a component that draws nothing returns `null`; React's types refuse `undefined`
      if (!source) return null;
      // The source is what the link says, and anyone can write a link: it is
      // shown as the link's claim, never as where the code came from
      return (
        <Note
          state="source"
          tone="info"
          icon={<RiInformationFill aria-hidden />}
          title={`Opened from a link: ${source.title}`}
        >
          {source.from
            ? `The link says it comes from ${hostOf(
                source.from
              )}. Playground can't check that, so read the code before you run it with your Playground wallet.`
            : "Playground can't check where this code came from, so read the code before you run it with your Playground wallet."}{" "}
          {source.from && (
            <Link href={source.from} target="_blank" rel="noopener noreferrer">
              View the docs page
            </Link>
          )}
        </Note>
      );
    }

    case "done":
      return (
        <Note
          state="done"
          tone="success"
          icon={<RiCheckboxCircleFill aria-hidden />}
          title={`Ran in ${Math.round(shown.ms / 1000)} s`}
          actions={again}
        >
          Signatures and Explorer links are in the terminal.
        </Note>
      );

    case "failed":
      return (
        <Note
          state="failed"
          tone="danger"
          icon={<RiErrorWarningFill aria-hidden />}
          title="Run failed"
          actions={again}
        >
          {shown.message}
        </Note>
      );

    case "missing-package":
      return (
        <Note
          state="missing-package"
          tone="danger"
          icon={<RiErrorWarningFill aria-hidden />}
          title={
            <>
              Playground can't load{" "}
              <code className="type-mono-sm">{shown.pkg}</code> yet
            </>
          }
        >
          This script imports it, so nothing ran.
        </Note>
      );

    case "funding":
      return (
        <Alert.Root
          id="client-run-callout"
          data-slot="callout"
          data-state="funding"
          tone="warning"
          role="alert"
          className="mb-xs"
        >
          <RiWallet3Fill aria-hidden />
          {/* The card holds the words and the actions together, but draws no
              box: both sit in the alert's column, the actions a row of their
              own, out of the description's link underline */}
          <div
            id="client-run-funding"
            className="flex min-w-0 flex-1 flex-col gap-1"
          >
            <Alert.Title>Not enough SOL on devnet</Alert.Title>
            <Alert.Description render={<div />}>
              <p>
                This script pays a few small fees. Your Playground wallet needs
                about {sol(shown.needed)}.
              </p>
              <dl className="mt-xs grid grid-cols-[auto_1fr] gap-x-md type-mono-xs">
                <dt>Wallet</dt>
                <dd className="truncate">{shown.address}</dd>
                <dt>Balance</dt>
                <dd>{sol(shown.balance)}</dd>
                <dt>Needed</dt>
                <dd>{sol(shown.needed)}</dd>
              </dl>
            </Alert.Description>
            <Actions>
              <Button
                size="sm"
                variant="raised"
                nativeButton={false}
                // A link that looks like a button: it opens a page, so it keeps a link's role
                role="link"
                render={
                  // eslint-disable-next-line jsx-a11y/anchor-has-content -- the Button gives the link its label
                  <a
                    href={faucetUrlFor("devnet")(shown.address)}
                    target="_blank"
                    rel="noopener noreferrer"
                  />
                }
              >
                Get devnet SOL
              </Button>
              <CopyButton
                value={shown.address}
                label="Copy address"
                size="sm"
                onError={onCopyError}
              />
              <Button size="sm" variant="raised" onClick={onCheckAgain}>
                Check again
              </Button>
              <Button size="sm" variant="ghost" onClick={onNotNow}>
                Not now
              </Button>
            </Actions>
          </div>
        </Alert.Root>
      );
  }
};

export default BaseRunCallout;
