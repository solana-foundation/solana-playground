import type { RemixiconComponentType } from "@remixicon/react";
import {
  RiAddLine,
  RiApps2Line,
  RiFlaskLine,
  RiGraduationCapLine,
  RiPlayLine,
} from "@remixicon/react";
import { Spinner } from "@solana/ui/spinner";
import { useState } from "react";

import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { LogoLockupMark } from "@/shared/ui/logo";

import type { HomeQuickstart } from "../model/telemetry";
import { RetryLine } from "./BaseHome";
import HomeComposer from "./HomeComposer";

/** What a quick start opens, with what it needs to open it */
export type QuickstartTarget =
  | { id: "example" }
  | { id: "continue"; workspace: string }
  | { id: "new"; framework: FrameworkName }
  | { id: "tutorial"; name: string; framework?: FrameworkName };

export type PhoneQuickstart = QuickstartTarget & {
  title: string;
  description: string;
};

export interface BasePhoneHomeProps {
  /**
   * At most three, in order: one lead (`example` on a first visit, see
   * `visitOf`, else `continue` when a project is open), then the rest
   */
  quickstarts: readonly PhoneQuickstart[];
  tutorialCount: number;
  /** `null` while loading */
  programCount: number | null;
  /** A rejection is the connected component's to report */
  onQuickstart: (quickstart: PhoneQuickstart) => Promise<void>;
  onBrowse: () => void;
  /** The question typed in the ask box */
  onAsk: (text: string) => void;
  /** What a send needs while no model can answer, said beside Send (`HomeComposer`) */
  sendHint?: string;
  /** Set once the account check has spent its automatic re-reads */
  onRetrySession?: () => Promise<void>;
}

/** One small line icon per quick start, all in the text colour */
const ICONS: Record<HomeQuickstart, RemixiconComponentType> = {
  example: RiFlaskLine,
  continue: RiPlayLine,
  new: RiAddLine,
  tutorial: RiGraduationCapLine,
};

/** A tutorial's row says what it does with it, as the other rows do */
const labelOf = (q: PhoneQuickstart) =>
  q.id === "tutorial" ? `Follow the ${q.title} tutorial` : q.title;

/**
 * A row of the quick-start list: a small icon and one strong line, set apart
 * from the next by a separator. The wait is kept here: a second press while
 * the first runs does nothing, and the spinner shows meanwhile.
 */
const Row = ({
  Icon,
  title,
  onPress,
}: {
  Icon: RemixiconComponentType;
  title: string;
  onPress: () => Promise<void> | void;
}) => {
  const [busy, setBusy] = useState(false);
  return (
    <li className="border-b border-separator last:border-b-0">
      <button
        type="button"
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={() => {
          setBusy(true);
          // Called at once, inside an executor, so a synchronous throw is
          // caught as well
          new Promise<void>((resolve) => resolve(onPress()))
            .catch(reportButtonFailure("open the quick start"))
            .finally(() => setBusy(false));
        }}
        className="flex min-h-12 w-full items-center gap-md py-md text-start type-body-sm-strong text-strong"
      >
        <Icon aria-hidden className="size-icon-md shrink-0" />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {busy && <Spinner />}
      </button>
    </li>
  );
};

const BasePhoneHome = ({
  quickstarts,
  onQuickstart,
  onBrowse,
  onAsk,
  sendHint,
  onRetrySession,
}: BasePhoneHomeProps) => (
  <section
    data-ds
    aria-label="Home"
    className="flex min-h-0 w-full flex-1 flex-col gap-md bg-page px-lg pt-0 pb-lg"
  >
    <div className="flex flex-1 flex-col items-center justify-center gap-xl">
      <LogoLockupMark aria-hidden="true" className="w-16 text-strong" />
      <h1 className="text-center type-heading-xl">Where should we begin?</h1>
    </div>

    {onRetrySession && <RetryLine onRetry={onRetrySession} />}
    <nav aria-label="Quick start">
      <ul className="m-0 flex list-none flex-col p-0">
        {quickstarts.map((q) => (
          <Row
            key={q.id}
            Icon={ICONS[q.id]}
            title={labelOf(q)}
            onPress={() => onQuickstart(q)}
          />
        ))}
        {/* The library, a row of its own, not a strip on the composer */}
        <Row Icon={RiApps2Line} title="Browse tutorials" onPress={onBrowse} />
      </ul>
    </nav>

    <HomeComposer onAsk={onAsk} sendHint={sendHint} />
  </section>
);

export default BasePhoneHome;
