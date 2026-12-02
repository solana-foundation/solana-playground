import { STALE_RELEASE_MESSAGE } from "@/shared/lib/stale-release";
import { Button } from "@/shared/ui/button";

export interface StaleReleaseToastProps {
  /** Reloads the page */
  reload: () => void;
}

/**
 * Shown when a chunk of the release this tab runs is gone and the page will
 * not reload by itself: the one automatic reload did not bring it back, or
 * session storage, which guards against a reload loop, is unavailable
 * (HOO-3026). It stays until the user
 * reloads or closes it: the part that failed to load will not come back
 * without a reload.
 */
const StaleReleaseToast = ({ reload }: StaleReleaseToastProps) => (
  <span className="flex flex-col gap-1">
    <span>{STALE_RELEASE_MESSAGE}</span>
    <Button
      variant="link"
      className="h-auto w-fit p-0 font-label text-foreground underline underline-offset-2"
      onClick={reload}
    >
      Reload
    </Button>
  </span>
);

export default StaleReleaseToast;
