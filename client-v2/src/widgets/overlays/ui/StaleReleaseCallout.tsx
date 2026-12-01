import { STALE_RELEASE_MESSAGE } from "@/shared/lib/stale-release";
import { Button } from "@/shared/ui/button";
import { Callout, CalloutDescription } from "@/shared/ui/callout";
import { Icon } from "@/shared/ui/icon";

export interface BaseStaleReleaseCalloutProps {
  /** What Reload page does */
  reload: () => void;
}

/**
 * Shown in place of a view whose chunk a deploy removed (HOO-3026). The
 * view's own Refresh cannot bring the chunk back, a page reload can. The
 * toast says the same, but under `AppLazy` its host is in the failed tree,
 * so the view's place says it too.
 */
export const BaseStaleReleaseCallout = ({
  reload,
}: BaseStaleReleaseCalloutProps) => (
  <div className="flex flex-col items-center justify-center gap-4">
    <Callout>
      <CalloutDescription>{STALE_RELEASE_MESSAGE}</CalloutDescription>
    </Callout>
    <Button variant="ghost" onClick={reload}>
      <Icon name="refresh" data-icon="inline-start" />
      Reload page
    </Button>
  </div>
);

/** `BaseStaleReleaseCallout` whose Reload page reloads this page */
export const StaleReleaseCallout = () => (
  <BaseStaleReleaseCallout reload={() => window.location.reload()} />
);
