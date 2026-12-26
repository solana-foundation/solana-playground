/*
 * A DS `Card.Title` or `List.Title` that opens its card or row by script, not
 * by URL, so it renders as a `button`. The DS stretches a title over its card
 * or row only when it is an `a` (its classes match `:is(a)`); these classes do
 * the same for a button, with the DS's own tokens: the whole card or row is
 * the one target, and the focus ring draws round it.
 *
 *   <Card.Root render={<div />}>
 *     <Card.Title render={<button type="button" className={CARD_TITLE_BUTTON} />}>
 */

const STRETCH =
  "cursor-pointer text-start outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:focus-ring";

/** On a `Card.Title` rendered as a button, in a `Card.Root` rendered as a `div` */
export const CARD_TITLE_BUTTON = `${STRETCH} after:rounded-card`;

/** On a `List.Title` rendered as a button; its `List.Item` takes `LIST_ITEM_BUTTON` */
export const LIST_TITLE_BUTTON = `${STRETCH} after:rounded-item`;

/**
 * On a `List.Item` whose title is a button: the row's hover fill, and the
 * lines either side of a filled row hidden, as the DS keys them to an `a`
 */
export const LIST_ITEM_BUTTON =
  "has-[button[data-list-title]:hover]:before:bg-emphasized-hover has-[button[data-list-title]:hover]:after:opacity-0 has-[+li_button[data-list-title]:hover]:after:opacity-0";

/**
 * On a `List.Item` whose hover fill should be as round as a card's (Home's
 * Recent, New project's rows), after `LIST_ITEM_BUTTON`. The DS's own row
 * radius is smaller, and the setup list keeps it.
 */
export const LIST_ITEM_ROUND = "before:rounded-card!";

/** On the `List.Title` button of a `LIST_ITEM_ROUND` row, after `LIST_TITLE_BUTTON`: the focus ring follows the fill */
export const LIST_TITLE_ROUND = "after:rounded-card!";
