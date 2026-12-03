/**
 * Where a Build, Deploy or Interact stage's action sits. The action row is drawn
 * last in the stage (Deploy puts its outline buttons after it in the page, for
 * focus order, and draws its foot last on a phone with `order-last`); below `md` the stage is at least as tall as its
 * frame and the row is pushed to the foot (`mt-auto`), where
 * `StageEmptyActions`' own `sticky bottom-0` keeps it when the content is
 * taller than the screen. The stage drops its own bottom padding there: the
 * row carries its own, and the thumb reaches the foot. On a desk the row
 * follows the content.
 */

/**
 * The stage's scroll container: the stage router gives it the full height. Its
 * scrollbar gutter is kept whether or not the stage overflows, so content
 * that grows past the frame (a deploy's progress, say) does not move the
 * centred stage sideways when the scrollbar appears; on both edges, because a
 * gutter on one side would set the centred stage off centre (HOO-2795).
 */
export const STAGE_FRAME =
  "flex h-full flex-col overflow-y-auto [scrollbar-gutter:stable_both-edges]";

/**
 * The stage itself, on `StageEmpty`, wider than its own 36rem: a diagnostic's
 * source lines and the deploy result's program id need the room. Below `md`
 * the words sit in the middle of what the action row leaves, as the
 * prototype's phone stage sets them; a report (`STAGE_REPORT`) starts at the
 * top.
 */
export const STAGE_BODY =
  "max-w-[42rem] max-md:min-h-full max-md:flex-1 max-md:pb-0 max-md:[&>:first-child]:mt-auto";

/** A stage that reports results rather than an empty state: read from the left, from the top */
export const STAGE_REPORT =
  "my-0 items-start text-start max-md:[&>:first-child]:mt-0";

/**
 * The action row, on `StageEmptyActions`: below `md` it is pushed to the
 * stage's foot. Its buttons are the design system's `lg` (`STAGE_ACTION`),
 * which set their own height and type, stepping up on a phone.
 */
export const STAGE_FOOT = "max-md:mt-auto";

/** The size of a stage's action-row buttons: the pill, and the outlines beside it */
export const STAGE_ACTION = "lg" as const;
