import { RiAlertFill, RiCloseLine } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { Button } from "@solana/ui/button";

import { AsyncButton } from "@/shared/ds/async-button";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import type { StageNoticeView } from "../model/notice";

export interface BaseStageNoticeProps {
  notice: StageNoticeView | undefined;
  /** Asks the cluster again; the button is busy until it resolves */
  onRetry: () => Promise<unknown>;
  /** Opens the settings with the network field focused */
  onChangeNetwork: () => void;
  /** Puts the notice away until its condition ends and comes back */
  onDismiss: () => void;
}

/**
 * The line over the stage that says why work waits (Spec 08 NET-01, NET-02).
 * A warning alert, announced as one; it clears by itself when its condition
 * ends. It can also be put away: on a phone it takes three lines of the code
 * for as long as the condition lasts, and the status chip and row keep
 * saying it meanwhile.
 */
const BaseStageNotice = ({
  notice,
  onRetry,
  onChangeNetwork,
  onDismiss,
}: BaseStageNoticeProps) => {
  // eslint-disable-next-line unicorn/no-null -- a component renders nothing with null: this React version's JSX types reject undefined
  if (!notice) return null;
  return (
    <div data-ds className="shrink-0 px-lg py-md" data-testid="stage-notice">
      <Alert.Root tone="warning" role="alert">
        <RiAlertFill aria-hidden />
        <div className="flex min-w-0 flex-1 flex-col gap-md">
          <Alert.Description className="type-body-sm text-pretty text-strong">
            {notice.text}
          </Alert.Description>
          {/* Under the text, as the sync banner's */}
          {notice.kind === "cluster-down" && (
            <div className="flex flex-wrap gap-2xs">
              <AsyncButton
                variant="raised"
                size="sm"
                loadingText="Trying…"
                onClick={onRetry}
                onError={reportButtonFailure("reach the network")}
              >
                Try again
              </AsyncButton>
              <Button variant="ghost" size="sm" onClick={onChangeNetwork}>
                Change network
              </Button>
            </div>
          )}
        </div>
        {/* At the end of the first line, where a toast has its own; pulled
            into the padding so it does not make the alert taller */}
        <Button
          variant="ghost"
          size="xs"
          icon={<RiCloseLine />}
          aria-label="Dismiss"
          className="-my-1 -me-1.5 shrink-0 pointer-coarse:-my-2.5 pointer-coarse:size-11"
          onClick={onDismiss}
        />
      </Alert.Root>
    </div>
  );
};

export default BaseStageNotice;
