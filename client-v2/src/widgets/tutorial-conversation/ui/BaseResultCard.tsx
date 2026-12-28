/* eslint-disable unicorn/no-null -- tutorial flow v2 predates this rule; cleanup tracked from SF#94 */
import {
  RiArrowDownSLine,
  RiCheckboxCircleFill,
  RiCheckboxCircleLine,
  RiCloseCircleFill,
  RiCloseCircleLine,
  RiLoginBoxLine,
  RiTimeLine,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { useEffect, useState } from "react";

import type { Text } from "@/entities/tutorial";
import type {
  AccountOnCard,
  RunResult,
} from "@/features/tutorial-conversation";
import { AsyncButton } from "@/shared/ds/async-button";
import { Kbd } from "@/shared/ds/kbd";
import { busyBuildTitle, busyWaitLeft } from "@/shared/lib/busy-wait";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { cn } from "@/shared/lib/utils";

import BaseStoppedCard, { STOPPED_TITLE } from "./BaseStoppedCard";
import BaseTxResultCard from "./BaseTxResultCard";
import {
  ACTION,
  ACTION_FILL,
  ACTION_SIZE,
  ACTION_SOFT,
  PHONE_CTA,
} from "./card-action";
import { phoneCtaWidth, usePhone } from "./phone";
import { formatSeconds, Prose, READ } from "./Prose";

const CircleCheck = icon(RiCheckboxCircleLine, RiCheckboxCircleFill);
const CircleX = icon(RiCloseCircleLine, RiCloseCircleFill);

export interface BaseResultCardProps {
  result: RunResult;
  /** The account the run left, for a run or a call */
  account?: AccountOnCard;
  /** The line for an account the goal creates that was already there; the card then reads as a pass */
  exists?: string;
  /** The definition's line for the failure it plans, when this is it */
  planned: Text | null;
  /** A failure still waiting for Explain or "I'll fix it myself" */
  open: boolean;
  onExplain: () => void;
  onFixMyself: () => void;
  /** Open a file at a line: the compiler's location */
  onShowLine: (file: string, line: number) => void;
  /** Run the act again: a build whose server never answered, or one refused for sign-in once someone is signed in */
  onRetry: () => void;
  /** Read an unconfirmed run's or call's transactions again, sending nothing */
  onRecheck: () => void;
  /** Someone is signed in: a build refused for sign-in can run again */
  signedIn: boolean;
  /** Sign in with GitHub, for a build refused for sign-in */
  onSignIn: () => Promise<unknown>;
  /** Open the Fund dialog from a run's or call's short-wallet card */
  onFund?: () => void;
  /** Make the Playground wallet a run or call found missing, then run it again */
  onCreateWallet: () => Promise<unknown> | void;
}

/** The unreachable build server's line (HOO-2355, designers' BUILD-04) */
export const UNREACHABLE =
  "Build couldn't start. The Playground server didn't answer. Your code is unchanged.";

/** A build refused for sign-in: the card's head (HOO-2661, Design alignment 6 Nov) */
export const SIGN_IN_TO_BUILD = "Sign in to build";

/** That card's line */
export const SIGN_IN_LINE =
  "Builds run on Playground's build server, which needs a GitHub sign-in. Your code stays in this browser.";

/** lamports to devnet SOL, as the card prints it */
const sol = (lamports: number) =>
  `${Math.round((lamports / 1e9) * 10000) / 10000} devnet SOL from your wallet`;

type TxResult = Extract<RunResult, { act: "run" | "call" }>;

const isTxResult = (r: RunResult): r is TxResult =>
  r.act === "run" || r.act === "call";

type BuildFailed = Extract<RunResult, { act: "build"; ok: false }>;

/**
 * The compiler's code and line: "E0412 · line 9" on a card that is live or
 * opened, "E0412 on line 9" on a folded record (the prototype's `errorMeta`,
 * f7d42bf2e)
 */
const errorMeta = (r: BuildFailed, expanded: boolean): string =>
  [r.error?.code, r.error?.line != null ? `line ${r.error.line}` : null]
    .filter(Boolean)
    .join(expanded ? " · " : " on ");

/** The head's title and meta for a build's or a deploy's result */
const headOf = (
  r: Exclude<RunResult, TxResult>,
  expanded: boolean
): { title: string; meta: string } => {
  if (r.act === "build") {
    if (r.ok) {
      const count = r.instructions.length;
      const names = r.instructions.join(", ");
      return {
        title: "Build successful",
        meta: `IDL: ${count} ${count === 1 ? "instruction" : "instructions"}${
          names ? ` · ${names}` : ""
        } · ${formatSeconds(r.seconds)}`,
      };
    }
    if (r.reason === "unreachable") {
      return { title: "Build server unreachable", meta: "" };
    }
    if (r.reason === "signed_out") return { title: SIGN_IN_TO_BUILD, meta: "" };
    return { title: "Build failed", meta: errorMeta(r, expanded) };
  }
  // The view posts no card for a landed airdrop: its act card's record says
  // what it did (`airdropRecord`)
  if (r.act === "airdrop" && r.ok)
    return { title: "Funded your wallet", meta: "" };
  // A deploy or a build-and-deploy, or an airdrop that did not land
  if (r.ok) {
    return {
      title: r.upgraded ? `Upgraded ${r.programId}` : "Deployed",
      // A deploy recognised after a reload has no known cost
      meta: r.lamports === null ? "" : sol(r.lamports),
    };
  }
  const titles = {
    no_funds: "Not enough devnet SOL",
    no_wallet: "No wallet",
    immutable: "Not upgradable",
    not_authority: "Not your program",
    failed: r.act === "airdrop" ? "Airdrop failed" : "Deploy failed",
    stopped: STOPPED_TITLE[r.act],
  } as const;
  return { title: titles[r.reason], meta: r.message };
};

/**
 * The head's icon. A build the server refused never reached the compiler,
 * so it gets an icon of its own, never the failure's cross (HOO-2920)
 */
const iconOf = (result: RunResult) => {
  if (result.ok) return CircleCheck;
  if (result.act !== "build") return CircleX;
  if (result.reason === "signed_out") return RiLoginBoxLine;
  if (result.reason === "busy") return RiTimeLine;
  return CircleX;
};

/**
 * A busy refusal's wait, for its card to count down; `undefined` for any
 * other result, and for a busy one saved before the refusal's time was kept,
 * whose wait is then taken as over
 */
const busyWaitOf = (result: RunResult) =>
  result.act === "build" &&
  !result.ok &&
  result.reason === "busy" &&
  result.refusedAt !== undefined
    ? { seconds: result.retryAfterSeconds ?? 0, refusedAt: result.refusedAt }
    : undefined;

/** The seconds left now of a wait of `seconds` from `refusedAt` */
const busyWaitLeftNow = (seconds: number, refusedAt: number | undefined) =>
  refusedAt === undefined ? 0 : busyWaitLeft(seconds, Date.now() - refusedAt);

/**
 * The seconds left of a wait of `seconds` from `refusedAt`, ticking once a
 * second until it is over. The timer stops at zero: a past card stays mounted
 * in the feed, and would otherwise redraw every second for good
 */
const useBusyWaitLeft = (seconds: number, refusedAt: number | undefined) => {
  const [left, setLeft] = useState(() => busyWaitLeftNow(seconds, refusedAt));
  useEffect(() => {
    const now = busyWaitLeftNow(seconds, refusedAt);
    setLeft(now);
    if (now === 0) return;
    const tick = setInterval(() => {
      const next = busyWaitLeftNow(seconds, refusedAt);
      setLeft(next);
      if (next === 0) clearInterval(tick);
    }, 1000);
    return () => clearInterval(tick);
  }, [seconds, refusedAt]);
  return left;
};

/** The icon's colour: a refusal for sign-in or a busy server is not a failure */
const iconTone = (ok: boolean, isRefused: boolean) => {
  if (ok) return "text-success";
  return isRefused ? "text-subtle" : "text-danger";
};

/**
 * What a run came back with, one shape for build, deploy, run and call. This
 * is the shell: the head, and for a failed build the compiler's line, its
 * location as a link, the definition's line when it plans the failure, and
 * Explain and "I'll fix it myself" while it is open. A build that never ran
 * has one way on instead: Try again when its server did not answer or was
 * busy (the head says how long to wait, HOO-2920), and
 * "Sign in with GitHub", then Build, when the server asked for a sign-in.
 * The run tickets (4.1 to 4.3) fill the bodies each result carries.
 *
 * A run's or call's result is `BaseTxResultCard`'s; a deploy's is
 * `BaseDeployResultCard`'s, which `TurnView` picks for it. An act the
 * learner stopped is `BaseStoppedCard`'s, whatever the act (HOO-2822).
 */
const BaseResultCard = ({
  result,
  account,
  exists,
  planned,
  open,
  onExplain,
  onFixMyself,
  onShowLine,
  onRetry,
  onRecheck,
  signedIn,
  onSignIn,
  onFund,
  onCreateWallet,
}: BaseResultCardProps) => {
  // A folded failed build opens again from its head, to read, never to act
  const [reopened, setReopened] = useState(false);
  const layout = usePhone();
  const { phone } = layout;
  // A busy refusal's wait counts down from its own time (HOO-2920)
  const busyWait = busyWaitOf(result);
  const busyLeft = useBusyWaitLeft(busyWait?.seconds ?? 0, busyWait?.refusedAt);
  // A Base component takes types only from the feature, so not `isStoppedRun`
  if (!result.ok && "reason" in result && result.reason === "stopped") {
    return <BaseStoppedCard act={result.act} />;
  }
  if (isTxResult(result)) {
    return (
      <BaseTxResultCard
        result={result}
        account={account}
        exists={exists}
        onRecheck={open ? onRecheck : undefined}
        onFund={onFund}
        onCreateWallet={open ? onCreateWallet : undefined}
      />
    );
  }
  const failedBuild = result.act === "build" && !result.ok ? result : null;
  const error = failedBuild?.error ?? null;
  // A Base component takes types only from the feature: the slice's entry
  // would load its store
  const unreachable = failedBuild?.reason === "unreachable";
  // Not a failure: nothing is wrong with the code (Design alignment, 6 Nov)
  const signedOut = failedBuild?.reason === "signed_out";
  // The build never ran: one way on, nothing of the compiler's to read
  const isBusy = failedBuild?.reason === "busy";
  const hasNotRun = unreachable || signedOut || isBusy;
  const Icon = iconOf(result);
  // Folded, it opens again only when there is something to read
  const foldable =
    !!failedBuild &&
    !hasNotRun &&
    !open &&
    (failedBuild.error !== null || failedBuild.log !== "");
  const expanded = open || (foldable && reopened);
  const { title, meta } = isBusy
    ? { title: busyBuildTitle(busyLeft), meta: "" }
    : headOf(result, expanded);
  // The one action of a build that never ran, and its key: ⌘↵ presses it
  const primary = cn(ACTION, PHONE_CTA, phoneCtaWidth(layout) ?? "w-fit");
  // On the primary fill: a translucent well, the fill's own text colour
  const keyHint = !phone && (
    <Kbd aria-hidden="true" className="bg-glass text-on-primary">
      ⌘↵
    </Kbd>
  );
  const headParts = (
    <>
      <Icon
        aria-hidden="true"
        className={cn(
          "size-icon-sm shrink-0",
          iconTone(result.ok, signedOut || isBusy)
        )}
      />
      {/* One line: the meta beside it gives way, truncated */}
      <span className="shrink-0 type-label-sm whitespace-nowrap text-strong">
        {title}
      </span>
      {meta && (
        <span className="truncate type-body-xs text-subtle">{meta}</span>
      )}
    </>
  );

  return (
    <div
      role="status"
      className={cn(
        "overflow-hidden rounded-control border bg-elevated",
        result.ok || signedOut || isBusy ? "border-default" : "border-danger"
      )}
    >
      {foldable ? (
        // The head as a row, as the other result cards' heads: a full-width
        // hover, not a button's box
        <button
          type="button"
          aria-expanded={reopened}
          onClick={() => setReopened(!reopened)}
          className="flex h-9 w-full items-center justify-start gap-xs px-md text-start transition-colors hover:bg-elevated-hover focus-visible:focus-ring-inset"
        >
          {headParts}
          <RiArrowDownSLine
            aria-hidden="true"
            className={cn(
              "ms-auto size-3.5 shrink-0 text-subtle transition-transform motion-reduce:transition-none",
              reopened && "rotate-180"
            )}
          />
        </button>
      ) : (
        <div className="flex h-9 items-center gap-xs px-md">{headParts}</div>
      )}
      {open && unreachable && (
        <div className="flex flex-col gap-md border-t border-separator p-md">
          <p className={READ}>{UNREACHABLE}</p>
          <Button
            size={ACTION_SIZE}
            variant={ACTION_FILL}
            className={primary}
            onClick={onRetry}
          >
            Try again
            {keyHint}
          </Button>
        </div>
      )}
      {open && isBusy && (
        <div className="flex flex-col gap-md border-t border-separator p-md">
          <p className={READ}>
            {failedBuild?.log ? `${failedBuild.log} ` : ""}Your code is
            unchanged.
          </p>
          <Button
            size={ACTION_SIZE}
            variant={ACTION_FILL}
            className={primary}
            onClick={onRetry}
          >
            Try again
            {keyHint}
          </Button>
        </div>
      )}
      {open && signedOut && (
        <div className="flex flex-col gap-md border-t border-separator p-md">
          <p className={READ}>{SIGN_IN_LINE}</p>
          {signedIn ? (
            <Button
              size={ACTION_SIZE}
              variant={ACTION_FILL}
              className={primary}
              onClick={onRetry}
            >
              Build
              {keyHint}
            </Button>
          ) : (
            <AsyncButton
              size={ACTION_SIZE}
              variant={ACTION_FILL}
              className={primary}
              onClick={() => onSignIn()}
              onError={reportButtonFailure("sign in")}
            >
              Sign in with GitHub
              {keyHint}
            </AsyncButton>
          )}
        </div>
      )}
      {expanded && failedBuild && !hasNotRun && (
        <div className="flex flex-col gap-md border-t border-separator p-md">
          {/* The compiler's words on a red rule, a quote of its output with
              no well (the prototype's ResultCard, f7d42bf2e) */}
          {error && (
            <div className="border-s-2 border-danger ps-md type-mono-code">
              <p className="break-words text-strong">{error.message}</p>
              {error.file && error.line !== null && (
                // A link in the quote's own face, dotted: it opens the line
                <button
                  type="button"
                  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- the guard above narrows both; a closure loses it
                  onClick={() => onShowLine(error.file!, error.line!)}
                  className="w-fit rounded-item text-start type-mono-code text-subtle underline decoration-dotted underline-offset-4 transition-colors hover:text-strong focus-visible:focus-ring"
                >
                  {`--> ${error.file}:${error.line}${
                    error.column !== null ? `:${error.column}` : ""
                  }`}
                </button>
              )}
            </div>
          )}
          {/* No line to link: the log is all the learner has to go on */}
          {!(error?.file && error.line !== null) && failedBuild.log && (
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap type-mono-xs text-subtle">
              {failedBuild.log}
            </pre>
          )}
          {planned && (
            <p className={READ}>
              <Prose text={planned} />
            </p>
          )}
          {open && (
            // One width for both, in one row from `md` up: in a narrow column
            // they give up padding, not the row. On the phone layout, Explain
            // alone: the full width and 48 px on a phone, its label's on a
            // tablet. No key hint (Design alignment, 5 Nov), though ⌘↵ still
            // presses Explain
            <div
              className={cn(
                "grid gap-2xs",
                !phone && "md:w-fit md:auto-cols-fr md:grid-flow-col",
                layout.tablet && "w-fit"
              )}
            >
              <Button
                size={ACTION_SIZE}
                variant={ACTION_FILL}
                className={cn(ACTION, PHONE_CTA, phoneCtaWidth(layout))}
                onClick={onExplain}
              >
                Explain the error
              </Button>
              {/* A phone can't type the fix, so it isn't offered there:
                  Explain leads to the lines instead (the prototype's) */}
              {!phone && (
                <Button
                  size={ACTION_SIZE}
                  variant={ACTION_SOFT}
                  className={ACTION}
                  onClick={onFixMyself}
                >
                  I&apos;ll fix it myself
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default BaseResultCard;
