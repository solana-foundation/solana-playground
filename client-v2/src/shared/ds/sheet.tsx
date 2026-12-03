import { Drawer } from "@solana/ui/drawer";
import type { CSSProperties, ReactNode } from "react";

export interface DsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The edge the sheet comes in from */
  side: "left" | "right";
  /** The sheet's name; a screen reader's only, unless `titleShown` */
  title: string;
  /** Draws the title as a header row with the sheet's Close */
  titleShown?: boolean;
  /** The sheet's width; the design system's side-sheet width when left out */
  width?: string;
  /** Marks the popup, for what finds the sheet by it */
  popupAttributes?: Record<`data-${string}`, string>;
  /** Set on the popup: the font a sheet's content is set in */
  style?: CSSProperties;
  children: ReactNode;
}

/**
 * A side sheet on the design system's Drawer (Base UI), in place of the old
 * kit's Radix `Sheet`. Radix hides the rest of the page with `pointer-events:
 * none` on `<body>` and traps focus in its content, and a design-system menu
 * or popover opened inside it portals to `<body>`, outside the content: it
 * drew, but a press fell through it and a focus into it was pulled back. A
 * Base UI sheet knows its own popups.
 *
 * Closes as the old Sheet did: Escape, a press outside, or the caller. A
 * swipe is ignored (the Drawer reports one as a reason of its own, which
 * the old Sheet never had; swipe-to-dismiss stays off).
 */
export const DsSheet = ({
  open,
  onOpenChange,
  side,
  title,
  titleShown = false,
  width,
  popupAttributes,
  style,
  children,
}: DsSheetProps) => (
  <Drawer.Root
    open={open}
    swipeDirection={side}
    onOpenChange={(next, details) => {
      const reason: string = details.reason;
      if (reason === "swipe") return;
      onOpenChange(next);
    }}
  >
    <Drawer.Portal>
      <Drawer.Backdrop data-slot="sheet-overlay" />
      <Drawer.Viewport>
        <Drawer.Popup
          data-slot="sheet-content"
          data-side={side}
          aria-describedby={undefined}
          className="p-0"
          style={width ? { ...style, width } : style}
          {...popupAttributes}
        >
          {titleShown ? (
            <Drawer.Header className="shrink-0 border-b border-separator px-(--overlay-padding) py-md">
              <Drawer.Title>{title}</Drawer.Title>
            </Drawer.Header>
          ) : (
            <Drawer.Title className="sr-only">{title}</Drawer.Title>
          )}
          {children}
        </Drawer.Popup>
      </Drawer.Viewport>
    </Drawer.Portal>
  </Drawer.Root>
);
