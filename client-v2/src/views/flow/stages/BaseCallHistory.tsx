import { RiExternalLinkLine } from "@remixicon/react";
import { mergeClass } from "@solana/ui/class-name";

import { StatusDot } from "@/shared/ds/status-dot";

import type { CallRecord } from "../state/call-history";

export interface BaseCallHistoryProps {
  /** Newest first, already filtered to this program and network */
  records: CallRecord[];
  cluster: string;
  txUrl: (signature: string) => string;
  /** Opens the row's instruction card and brings it into view */
  onOpen: (instruction: string) => void;
  /**
   * Keep the heading and an empty line before the first call, for a layout
   * that holds a column for the history; otherwise nothing renders until then
   */
  showEmpty?: boolean;
  className?: string;
}

const shortSig = (sig: string) => `${sig.slice(0, 4)}…${sig.slice(-4)}`;

/** The calls made to this program on this network, newest first */
const BaseCallHistory = ({
  records,
  cluster,
  txUrl,
  onOpen,
  showEmpty,
  className,
}: BaseCallHistoryProps) => {
  // eslint-disable-next-line unicorn/no-null -- a React component renders nothing with null
  if (records.length === 0 && !showEmpty) return null;
  return (
    <section
      aria-label="Call history"
      className={mergeClass(
        "@container/history flex flex-col gap-xs",
        className
      )}
    >
      <h3 className="m-0 type-caption text-subtle">Call history</h3>
      {records.length === 0 ? (
        // Spec 08's EMPTY-05: a quiet note in the list's own frame, so the
        // column keeps its shape when the first call lands; the title a
        // step above its line, as the nav's empty project list sets them
        <div className="flex flex-col gap-1 rounded-card border border-default bg-elevated p-md">
          <p className="m-0 type-body-sm-strong text-strong">No calls yet</p>
          <p className="m-0 type-body-xs text-subtle">
            Calls you make here show with their result.
          </p>
        </div>
      ) : (
        <ul className="m-0 flex min-h-0 list-none flex-col divide-y divide-separator overflow-y-auto rounded-card border border-default p-0">
          {records.map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-center gap-x-md gap-y-1 px-md py-xs type-body-xs"
            >
              <StatusDot variant={r.ok ? "success" : "error"} />
              {/* In a narrow column the name takes its own line, so every row
                  breaks at the same place: its basis is the row less the dot
                  (size-1.5) and the gap after it (gap-x-3), 1.125rem, rounded up */}
              <button
                type="button"
                aria-label={`Open ${r.instruction}`}
                onClick={() => onOpen(r.instruction)}
                className="cursor-pointer rounded-item text-start type-mono-xs text-strong hover:underline focus-visible:focus-ring @max-[24rem]/history:basis-[calc(100%-1.25rem)]"
              >
                {r.instruction}
              </button>
              <span className="text-subtle">
                {r.ok ? "Succeeded" : "Failed"}
              </span>
              <time
                dateTime={new Date(r.at).toISOString()}
                className="text-subtle tabular-nums"
              >
                {new Date(r.at).toLocaleTimeString()}
              </time>
              {r.signature && (
                <a
                  href={txUrl(r.signature)}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`View ${r.signature} on Explorer (${cluster})`}
                  className="ms-auto inline-flex items-center gap-1 rounded-item type-mono-xs text-subtle transition-colors hover:text-strong focus-visible:focus-ring"
                >
                  {shortSig(r.signature)}
                  <RiExternalLinkLine
                    className="size-icon-xs"
                    aria-hidden="true"
                  />
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

export default BaseCallHistory;
