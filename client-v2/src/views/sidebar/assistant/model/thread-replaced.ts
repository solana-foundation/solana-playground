/**
 * Above a conversation that sync put in place of the one this device held,
 * which the account had deleted (HOO-1921). Not "tutorial": a delete of any
 * live project's conversation reads the same here.
 *
 * A leaf, because `e2e/` imports it and the store does not load under Node.
 */
export const THREAD_REPLACED =
  "This conversation was started again on another device, so this one now " +
  "shows that conversation.";
