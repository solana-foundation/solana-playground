/**
 * The account left the wallet's list, but not every record that could bring
 * it back was stored without it. "May": a save that lands later, or an account
 * no record ever held, leaves nothing to bring back
 */
export class RemovalNotSavedError extends Error {
  /** Shown as it is; `PgWallet.remove` logs it, the storage its own failure */
  readonly isPlain = true;

  constructor() {
    super(
      "The removal could not be saved. The account may be back when you reload the page."
    );
    this.name = "RemovalNotSavedError";
  }
}
