import { Button } from "@/shared/ui/button";

export interface StaleReleaseToastProps {
  /** Reloads the page */
  reload: () => void;
}

/** The words `CrashFallback`'s stale screen says too */
const STALE_RELEASE_MESSAGE =
  "A new version of Playground is out. Reload to get it.";

/**
 * Shown when a chunk of the release this tab runs is gone and the one
 * automatic reload did not bring it back (HOO-3026). It stays until the user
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
