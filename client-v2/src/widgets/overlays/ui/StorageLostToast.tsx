import { useSignedIn } from "@/features/auth";
import {
  STORAGE_LOST_MESSAGE,
  STORAGE_LOST_SYNCED_MESSAGE,
} from "@/shared/lib/storage-lost";
import { Button } from "@/shared/ui/button";

export interface StorageLostToastProps {
  /** Reloads the page */
  reload: () => void;
}

/**
 * Shown once a page's files database is gone under it (HOO-3087): nothing
 * the page writes is saved until a reload, so it stays until the user
 * reloads or closes it. Signed in, it also says the account's copy is safe:
 * a reload brings back what last synced.
 */
const StorageLostToast = ({ reload }: StorageLostToastProps) => {
  const signedIn = useSignedIn();
  return (
    <span className="flex flex-col gap-1">
      <span>{STORAGE_LOST_MESSAGE}</span>
      {signedIn && <span>{STORAGE_LOST_SYNCED_MESSAGE}</span>}
      <Button
        variant="link"
        className="h-auto w-fit p-0 font-label text-foreground underline underline-offset-2"
        onClick={reload}
      >
        Reload
      </Button>
    </span>
  );
};

export default StorageLostToast;
