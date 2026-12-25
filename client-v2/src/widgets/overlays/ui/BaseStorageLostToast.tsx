import type { StorageLostCause } from "@/shared/lib/indexeddb-retry";
import {
  STORAGE_LOST_MESSAGE,
  STORAGE_LOST_SYNCED_MESSAGE,
} from "@/shared/lib/storage-lost";
import { Button } from "@/shared/ui/button";

export interface BaseStorageLostToastProps {
  /** Why nothing is saved, which the message names */
  cause: StorageLostCause;
  /** Whether someone is signed in: the account then keeps what last synced */
  isSignedIn: boolean;
  /** Reloads the page */
  onReload: () => void;
}

/**
 * The notice that the page's files are not saved, their database gone
 * (HOO-3087) or out of room (HOO-3109), drawn from
 * its props alone; `StorageLostToast` connects the session.
 */
const BaseStorageLostToast = ({
  cause,
  isSignedIn,
  onReload,
}: BaseStorageLostToastProps) => (
  <span className="flex flex-col gap-1">
    <span>{STORAGE_LOST_MESSAGE[cause]}</span>
    {isSignedIn && <span>{STORAGE_LOST_SYNCED_MESSAGE}</span>}
    <Button
      variant="link"
      className="h-auto w-fit p-0 font-label text-foreground underline underline-offset-2"
      onClick={onReload}
    >
      Reload
    </Button>
  </span>
);

export default BaseStorageLostToast;
