/**
 * The account left the wallet's list, but no record that could bring it back
 * was stored without it, so the next load lists it again
 */
export class RemovalNotSavedError extends Error {
  /** Shown as it is; the storage has reported the failure behind it */
  readonly isPlain = true;

  constructor() {
    super(
      "The removal could not be saved. The account will be back when you reload the page."
    );
    this.name = "RemovalNotSavedError";
  }
}
