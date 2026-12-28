import { RiExternalLinkLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Collapsible } from "@solana/ui/collapsible";

import { CopyButton } from "@/shared/ds/copy-button";
import { StatusDot } from "@/shared/ds/status-dot";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import type { CallOutcome } from "./call-outcome";

export interface BaseCallResultProps {
  outcome: CallOutcome;
  /** The network the call went to, named in the Explorer link */
  cluster: string;
  txUrl: (signature: string) => string;
  /** Asks the assistant why a failed call failed (Spec 04's "Explain this failure") */
  onExplain: (outcome: CallOutcome) => void;
}

/** The last call's result under the form: how it went, its signature, its logs */
const BaseCallResult = ({
  outcome,
  cluster,
  txUrl,
  onExplain,
}: BaseCallResultProps) => (
  <section
    aria-label="Call result"
    aria-live="polite"
    className="flex flex-col gap-md rounded-card border border-default bg-elevated p-lg"
  >
    <div className="flex flex-wrap items-center gap-xs type-body-sm">
      <StatusDot variant={outcome.ok ? "success" : "error"} size="lg" />
      <span className="type-body-sm-strong text-strong">
        {outcome.ok ? "Succeeded" : "Failed"}
      </span>
      <span className="type-mono-xs text-subtle">{outcome.instruction}</span>
    </div>

    {!outcome.ok && outcome.failingLine && (
      <p className="m-0 rounded-control bg-danger-muted px-md py-xs type-mono-xs break-words text-strong">
        {outcome.failingLine}
      </p>
    )}

    {!outcome.ok && (
      <div>
        <Button size="sm" variant="tertiary" onClick={() => onExplain(outcome)}>
          Explain this failure
        </Button>
      </div>
    )}

    {outcome.signature && (
      <div className="flex flex-wrap items-center gap-xs rounded-control bg-emphasized px-md py-xs">
        <span className="shrink-0 type-body-xs text-subtle">Signature</span>
        <code
          className="min-w-0 flex-1 truncate type-mono-sm text-strong"
          title={outcome.signature}
        >
          {outcome.signature}
        </code>
        <CopyButton
          value={outcome.signature}
          label="Copy signature"
          onError={reportButtonFailure("copy the signature")}
        />
        <Button
          size="sm"
          variant="ghost"
          nativeButton={false}
          role="link"
          endIcon={<RiExternalLinkLine />}
          render={
            // eslint-disable-next-line jsx-a11y/anchor-has-content -- the Button gives the link its label
            <a
              href={txUrl(outcome.signature)}
              target="_blank"
              rel="noopener noreferrer"
            />
          }
        >
          View on Explorer ({cluster})
        </Button>
      </div>
    )}

    {outcome.logs.length > 0 && (
      <Collapsible.Root>
        <Collapsible.Trigger>Show all logs</Collapsible.Trigger>
        <Collapsible.Panel>
          <pre className="m-0 mt-xs max-h-72 overflow-auto rounded-control bg-emphasized p-md type-mono-xs whitespace-pre-wrap text-subtle">
            {outcome.logs.join("\n")}
          </pre>
        </Collapsible.Panel>
      </Collapsible.Root>
    )}
  </section>
);

export default BaseCallResult;
