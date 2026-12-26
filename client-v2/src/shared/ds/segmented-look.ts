/**
 * The segmented control of the settings page and New project's framework
 * choice, drawn on `Segmented`: each choice its own outlined item, the chosen
 * one marked by the selected border alone, as Connect a model marks its
 * choice (the designer, 3 Dec). `Segmented` stays because it is a radio group
 * that picks on the arrow keys, which the network chips and the specs that
 * drive them rely on; the design system's toggle group moves focus only.
 * The `!` wins over `Segmented`'s own legacy classes, which are on the same
 * elements.
 */
export const SEGMENTED_TRACK =
  "flex-wrap gap-xs rounded-none! border-0! bg-transparent! p-0!";

export const SEGMENTED_ITEM =
  "h-7 rounded-control-sm! border border-default! bg-transparent! px-3 type-control-sm text-subtle! transition-colors hover:border-default-hover! hover:text-strong! data-[state=on]:border-default-selected! data-[state=on]:bg-transparent! data-[state=on]:text-strong!";
