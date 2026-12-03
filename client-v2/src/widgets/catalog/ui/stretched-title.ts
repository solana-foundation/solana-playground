/**
 * A `Card.Title` rendered as a button. The DS stretches only an anchor over
 * its card (and rings the card on focus); a button title takes the same
 * classes by hand, so the whole card is the one target.
 */
export const STRETCHED_TITLE =
  "text-start outline-none after:absolute after:inset-0 after:rounded-card after:content-[''] focus-visible:after:focus-ring";
