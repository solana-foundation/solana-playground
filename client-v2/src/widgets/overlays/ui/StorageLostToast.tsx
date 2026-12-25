import { useSignedIn } from "@/features/auth";

import type { BaseStorageLostToastProps } from "./BaseStorageLostToast";
import BaseStorageLostToast from "./BaseStorageLostToast";

export type StorageLostToastProps = Omit<
  BaseStorageLostToastProps,
  "isSignedIn"
>;

/**
 * Shown once a page's files database is gone under it (HOO-3087) or out of
 * room (HOO-3109): nothing the page writes is saved until a reload, so it stays
 * until the user reloads or closes it, and shows again on a later write that
 * is not saved (`noticeStorageLost`). Signed in, it also says the account's copy is safe:
 * a reload brings back what last synced.
 */
const StorageLostToast = ({ cause, onReload }: StorageLostToastProps) => (
  <BaseStorageLostToast
    cause={cause}
    isSignedIn={useSignedIn() === true}
    onReload={onReload}
  />
);

export default StorageLostToast;
