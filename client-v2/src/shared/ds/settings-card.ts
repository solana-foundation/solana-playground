/**
 * The Settings page's card: a filled surface with no border, and a hairline
 * under each row but the last, inset like the design system's list draws it.
 * `Grounding` (the assistant's sources) draws the same card on that page.
 */
export const SETTINGS_CARD =
  "flex flex-col overflow-hidden rounded-card bg-emphasized [&>:not(:last-child)]:relative [&>:not(:last-child)]:after:pointer-events-none [&>:not(:last-child)]:after:absolute [&>:not(:last-child)]:after:inset-x-(--padding-lg) [&>:not(:last-child)]:after:bottom-0 [&>:not(:last-child)]:after:h-(--border-width-hairline) [&>:not(:last-child)]:after:bg-border-separator [&>:not(:last-child)]:after:content-['']";

/** A small title over a card: quiet next to the section's own title */
export const SETTINGS_CARD_TITLE = "px-1 type-body-xs-strong text-strong";
