import {
  RiCheckLine,
  RiCloseCircleFill,
  RiCloseCircleLine,
  RiExternalLinkLine,
  RiFileCopyLine,
  RiPlayFill,
  RiPlayLine,
  RiSendPlaneFill,
  RiSendPlaneLine,
  RiTimeFill,
  RiTimeLine,
} from "@remixicon/react";
import { Badge } from "@solana/ui/badge";
import { Button } from "@solana/ui/button";
import { Collapsible } from "@solana/ui/collapsible";
import { icon } from "@solana/ui/icon";
import { Input } from "@solana/ui/input";
import { Spinner } from "@solana/ui/spinner";
import type { FC, KeyboardEvent } from "react";
import { useEffect, useState } from "react";

import type {
  CallPanelTab,
  CallView,
  RunResult,
} from "@/features/tutorial-conversation";
import { CopyButton } from "@/shared/ds/copy-button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/shared/ds/empty";
import { devnetExplorerUrl } from "@/shared/lib/devnet-explorer";
import { PROGRAM_LOG, programLogText } from "@/shared/lib/program-log";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { cn } from "@/shared/lib/utils";
// Old kit: the DS's Toggle Group, Tabs and Chips are toggle buttons, and
// this panel's tests (and its readers) take the views and the instructions
// as a radio group
import { Segmented, SegmentedItem } from "@/shared/ui/segmented";

const CloseCircleIcon = icon(RiCloseCircleLine, RiCloseCircleFill);
const PlayIcon = icon(RiPlayLine, RiPlayFill);
const SendIcon = icon(RiSendPlaneLine, RiSendPlaneFill);
const TimeIcon = icon(RiTimeLine, RiTimeFill);

/** Every band's content stops here, on one left edge */
const CAP = "w-full max-w-[720px]";
/**
 * The result's quiet controls and its sentence, in one size and grey: text
 * that turns strong on hover, as the DS's Collapsible trigger beside them
 */
const QUIET =
  "inline-flex items-center gap-2xs rounded-item type-body-sm text-subtle outline-none transition-colors hover:text-strong focus-visible:focus-ring [&_svg]:size-icon-sm [&_svg]:shrink-0";

type TxResult = Extract<RunResult, { act: "run" | "call" }>;

/** One quiet sentence of how the call went */
const sentenceOf = (result: Extract<TxResult, { ok: true }>) => {
  const { computeUnits, fee } = result.receipt ?? {};
  const parts: string[] = [];
  if (computeUnits !== undefined) {
    parts.push(`used ${computeUnits.toLocaleString("en-US")} compute units`);
  }
  if (fee !== undefined) {
    parts.push(`the fee was ${fee / 1e9} test SOL from your wallet`);
  }
  if (parts.length === 2) return `The call ${parts[0]}, and ${parts[1]}.`;
  if (computeUnits !== undefined) return `The call ${parts[0]}.`;
  if (fee !== undefined) return `The ${parts[0].slice(4)}.`;
  return undefined;
};

/**
 * A call devnet has not read back yet (HOO-2675): sent, not failed, so muted
 * and not red, as the act card shows it. Check again reads what it sent; Call
 * stays off, since sending again would repeat the call and its fee
 */
const UnconfirmedResult: FC<{
  result: Extract<TxResult, { reason: "unconfirmed" }>;
  onRecheck: (() => void) | undefined;
}> = ({ result, onRecheck }) => {
  const last = result.unconfirmed[result.unconfirmed.length - 1];
  return (
    <div className="flex flex-col gap-md">
      <div className="flex items-center gap-xs">
        <TimeIcon
          aria-hidden="true"
          className="size-icon-sm shrink-0 text-subtle"
        />
        <span className="type-heading-md text-strong">Not confirmed yet</span>
      </div>
      <p className="type-body-sm text-subtle">{result.message}</p>
      <div className="flex flex-wrap items-center gap-lg">
        {onRecheck && (
          <Button variant="secondary" onClick={onRecheck}>
            Check again
          </Button>
        )}
        {last && (
          <a
            href={devnetExplorerUrl({ kind: "tx", value: last.signature })}
            target="_blank"
            rel="noreferrer"
            className={QUIET}
          >
            <RiExternalLinkLine aria-hidden="true" />
            Explorer
          </a>
        )}
      </div>
    </div>
  );
};

/**
 * A finished call as the prototype's `Confirmed` sets it: the status alone
 * (the request right above names the call), what came back on a well, and
 * the sentence with one row of quiet controls under it.
 */
const CallResult: FC<{
  result: RunResult;
  /** The line for an account the goal creates that was already there */
  exists: string | undefined;
}> = ({ result, exists }) => {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  // eslint-disable-next-line unicorn/no-null -- React.FC takes null, not undefined
  if (result.act !== "call") return null;
  // An account the goal creates, already there, passes: no red
  const failed = !result.ok && exists === undefined;
  const signature = result.ok
    ? result.signatures[result.signatures.length - 1]
    : undefined;
  const said = result.ok && result.line !== null;
  let words = result.ok
    ? said && `${PROGRAM_LOG}${programLogText(result.line ?? "")}`
    : result.message;
  if (exists !== undefined) words = exists.replaceAll("`", "");
  let status = failed ? "Failed" : "Confirmed";
  if (exists !== undefined) status = "Already exists";
  const failedLog = !result.ok && result.log ? result.log.split("\n") : [];
  const log = result.ok ? result.receipt?.log ?? [] : failedLog;
  const sentence = result.ok ? sentenceOf(result) : undefined;
  const handleCopy = () =>
    signature &&
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(signature))
      .then(() => setCopied(true))
      .catch(reportButtonFailure("copy the signature"));
  return (
    <div className="flex flex-col gap-md">
      <div className="flex items-center gap-xs">
        {failed ? (
          <CloseCircleIcon
            aria-hidden="true"
            className="size-icon-sm shrink-0 text-danger"
          />
        ) : (
          <RiCheckLine
            aria-hidden="true"
            className="size-icon-sm shrink-0 text-success"
          />
        )}
        <span className="type-heading-md text-strong">{status}</span>
      </div>
      {words && (
        <p
          className={cn(
            "rounded-control bg-sunken px-md py-sm type-mono-code break-words",
            failed ? "text-danger" : "text-strong"
          )}
        >
          {words}
        </p>
      )}
      {sentence && <p className="type-body-sm text-subtle">{sentence}</p>}
      <Collapsible.Root>
        <div className="flex flex-wrap items-center gap-lg">
          {signature && (
            <>
              <button type="button" className={QUIET} onClick={handleCopy}>
                {copied ? (
                  <RiCheckLine aria-hidden="true" />
                ) : (
                  <RiFileCopyLine aria-hidden="true" />
                )}
                <span aria-live="polite">
                  {copied ? "Copied" : "Copy signature"}
                </span>
              </button>
              <a
                href={devnetExplorerUrl({ kind: "tx", value: signature })}
                target="_blank"
                rel="noreferrer"
                className={QUIET}
              >
                <RiExternalLinkLine aria-hidden="true" />
                Explorer
              </a>
            </>
          )}
          {log.length > 0 && (
            <Collapsible.Trigger className="ms-auto">Log</Collapsible.Trigger>
          )}
        </div>
        <Collapsible.Panel>
          <pre className="mt-md max-h-48 overflow-auto rounded-control bg-sunken p-md type-mono-code text-subtle">
            {log.join("\n")}
          </pre>
        </Collapsible.Panel>
      </Collapsible.Root>
    </div>
  );
};

export interface BaseCallPanelProps {
  /** Undefined before any deploy: "Nothing to call yet" */
  view: CallView | undefined;
  tab: CallPanelTab;
  onTab: (tab: CallPanelTab) => void;
  onPick: (instruction: string) => void;
  onType: (arg: string, value: string) => void;
  onCall: () => void;
  /** Check again on a call devnet has not read back */
  onRecheck: () => void;
}

/**
 * The Call panel, over the editor (prototype `TestForm`): Form | IDL, the
 * request, and under it the latest call's answer. Built from the deployed
 * IDL, and only what the learner fills in is asked: no accounts.
 */
const BaseCallPanel: FC<BaseCallPanelProps> = ({
  view,
  tab,
  onTab,
  onPick,
  onType,
  onCall,
  onRecheck,
}) => {
  if (!view) {
    return (
      <div
        data-testid="tutorial-call-panel"
        data-ds
        className="absolute inset-0 z-10 flex min-h-0 flex-col bg-canvas"
      >
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SendIcon aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>Nothing to call yet</EmptyTitle>
            <EmptyDescription>
              Deploy the program first. Once it is on devnet, its instructions
              show up here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }
  const { instruction } = view;
  const handleEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (view.canCall) onCall();
  };
  return (
    <div
      data-testid="tutorial-call-panel"
      data-ds
      className="absolute inset-0 z-10 flex min-h-0 flex-col bg-canvas"
    >
      <div className="flex shrink-0 px-2xl pt-lg">
        <Segmented
          variant="boxed"
          value={tab}
          onValueChange={(v) => onTab(v as CallPanelTab)}
          aria-label="Call panel view"
          className="gap-0.5 rounded-[10px] bg-emphasized p-[3px]"
        >
          {(["form", "idl"] as const).map((v) => (
            <SegmentedItem
              key={v}
              value={v}
              className="h-control-xs rounded-[7px] type-control-xs-strong text-subtle hover:text-strong data-[state=on]:bg-emphasized-selected data-[state=on]:text-strong"
            >
              {v === "form" ? "Form" : "IDL"}
            </SegmentedItem>
          ))}
        </Segmented>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
        {tab === "idl" ? (
          <div
            className={cn("flex min-h-0 flex-1 flex-col gap-xs px-2xl py-lg")}
          >
            <p className="type-body-xs text-subtle">
              The form is built from this IDL, so a new deploy changes both.
            </p>
            <div className={cn("relative flex min-h-0 flex-1 flex-col", CAP)}>
              <pre
                tabIndex={0}
                aria-label="IDL JSON, read only"
                className="min-h-0 flex-1 overflow-auto overscroll-contain rounded-control border border-default bg-sunken px-md py-xs type-mono-code text-strong outline-none focus-visible:focus-ring"
              >
                {view.json}
              </pre>
              <CopyButton
                value={view.json}
                label="Copy IDL"
                onError={reportButtonFailure("copy the IDL")}
                className="absolute top-1.5 end-1.5 bg-canvas"
              />
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3xl px-2xl pt-lg pb-3xl">
            <section
              aria-label="Request"
              className={cn("flex flex-col gap-lg", CAP)}
            >
              {view.chips.length > 0 && (
                <Segmented
                  variant="chips"
                  value={instruction}
                  onValueChange={onPick}
                  aria-label="Instruction"
                >
                  {view.chips.map((chip) => (
                    <SegmentedItem
                      key={chip.name}
                      value={chip.name}
                      className="rounded-[7px] border-default type-mono-code text-subtle hover:border-default-hover hover:text-strong data-[state=on]:border-default-hover data-[state=on]:bg-emphasized-selected data-[state=on]:text-strong"
                    >
                      {chip.name}
                      {chip.isNew && (
                        <Badge tone="neutral" className="ms-2xs">
                          New
                        </Badge>
                      )}
                    </SegmentedItem>
                  ))}
                </Segmented>
              )}
              <div className="mb-xs flex flex-col gap-1">
                <h3 className="type-mono-sm-strong break-words">
                  <span className="type-mono-sm text-subtle">
                    {view.program}.
                  </span>
                  {/* The editor's colour for a function: the code's, F4's */}
                  <span className="text-syntax-function">{instruction}</span>
                  <span className="text-strong">{view.signature}</span>
                </h3>
                <p className="type-body-xs text-subtle">
                  In code{" "}
                  <code className="ms-1 type-mono-code break-words text-strong">
                    {view.code}
                  </code>
                </p>
              </div>
              {view.fields.map((field) => (
                // A native label round the field, not `Field.Label`: Field
                // names the input by `aria-labelledby`, over the field's own
                // name and type in `aria-label`
                <label
                  key={field.name}
                  className={cn(
                    "flex flex-col gap-xs",
                    field.isNew && "animate-rise motion-reduce:animate-none",
                    view.calling && "pointer-events-none opacity-60"
                  )}
                >
                  <span className="flex items-center gap-xs">
                    <span className="type-mono-code text-strong">
                      {field.name}
                    </span>
                    {field.isNew && <Badge tone="neutral">New</Badge>}
                  </span>
                  <Input
                    value={field.value}
                    placeholder={field.type}
                    aria-label={`${field.name}, ${field.type}`}
                    inputMode={field.numeric ? "numeric" : undefined}
                    maxLength={field.max}
                    readOnly={view.calling}
                    autoComplete="off"
                    data-1p-ignore
                    data-lpignore="true"
                    data-bwignore
                    data-form-type="other"
                    onChange={(e) => onType(field.name, e.target.value)}
                    onKeyDown={handleEnter}
                    size="lg"
                    className="max-w-[360px] type-mono-code"
                  />
                </label>
              ))}
              <div className="mt-xs flex flex-col items-start gap-xs">
                {view.note && (
                  <p
                    id="call-note"
                    className="max-w-[64ch] type-body-xs text-subtle"
                  >
                    {view.note}
                  </p>
                )}
                <Button
                  variant="primary"
                  disabled={!view.canCall}
                  loading={view.calling}
                  aria-describedby={view.note ? "call-note" : undefined}
                  onClick={onCall}
                  startIcon={<PlayIcon aria-hidden="true" />}
                >
                  {view.calling ? "Calling" : `Call ${instruction}`}
                </Button>
              </div>
            </section>
            <section
              aria-label="Response"
              aria-live="polite"
              className="flex w-full max-w-[560px] flex-col gap-xs"
            >
              {view.calling ? (
                <div className="flex items-center gap-xs">
                  <Spinner className="size-icon-sm text-subtle" />
                  <span className="type-heading-sm text-strong">Sending</span>
                </div>
              ) : (
                view.result && (
                  <>
                    {view.stale && (
                      <p className="type-body-xs text-subtle">{view.stale}</p>
                    )}
                    <div className={cn(view.stale && "opacity-60")}>
                      {view.result.act === "call" &&
                      !view.result.ok &&
                      view.result.reason === "unconfirmed" ? (
                        <UnconfirmedResult
                          result={view.result}
                          onRecheck={view.canRecheck ? onRecheck : undefined}
                        />
                      ) : (
                        <CallResult result={view.result} exists={view.exists} />
                      )}
                    </div>
                  </>
                )
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
};

export default BaseCallPanel;
