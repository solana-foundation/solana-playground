/**
 * A card's actions, whatever their variant: the design system's `lg` button
 * (40 px), so a filled button and a grey one beside it line up. Pass these
 * with `size={ACTION_SIZE}` and the variant below.
 */
export const ACTION_SIZE = "lg" as const;

/** The card's main action: the design system's primary button */
export const ACTION_FILL = "primary" as const;

/** The action beside it: the design system's secondary button, a grey fill */
export const ACTION_SOFT = "secondary" as const;

/** A card's action under a finger, 44 px, as the old kit had it */
export const ACTION = "pointer-coarse:h-11";

/**
 * A card's action on a phone, 48 px under the thumb. The coarse pointer height
 * is named again because `ACTION`'s 44 px would otherwise win over it.
 */
export const PHONE_CTA = "max-md:h-12 max-md:pointer-coarse:h-12";
