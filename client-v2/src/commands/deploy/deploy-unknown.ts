/**
 * The final transaction was sent or tried, and the chain did not tell whether the
 * program was deployed. The buffer may still hold SOL, so whoever catches this
 * sends no close and keeps the buffer's record; the message names the buffer.
 */
export class DeployUnknownError extends Error {
  override name = "DeployUnknownError";
}
