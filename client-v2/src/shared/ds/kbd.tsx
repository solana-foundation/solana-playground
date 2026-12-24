import { mergeClass } from "@solana/ui/class-name";
import type * as React from "react";

/**
 * A key or a shortcut: `⌘K`, `Esc`, a menu row's shortcut at its end. A
 * grey well in the mono face, a badge's height. Touch screens have no
 * keyboard to press it on, so it hides there.
 */
function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={mergeClass(
        "pointer-events-none inline-flex h-control-2xs w-fit min-w-control-2xs items-center justify-center gap-1 rounded-xs bg-emphasized px-1 type-mono-xs text-subtle select-none pointer-coarse:hidden [&_svg]:size-icon-xs",
        className
      )}
      {...props}
    />
  );
}

/** Keys pressed together, side by side: `⌘` `⇧` `P` */
function KbdGroup({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd-group"
      className={mergeClass("inline-flex items-center gap-1", className)}
      {...props}
    />
  );
}

export { Kbd, KbdGroup };
