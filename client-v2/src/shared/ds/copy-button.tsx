import { RiCheckboxCircleFill, RiFileCopyLine } from "@remixicon/react";
import { Button, type ButtonProps } from "@solana/ui/button";
import { Tooltip } from "@solana/ui/tooltip";
import * as React from "react";

/** How long the success check stays, as the DS's own copy buttons hold it (`useCopy`) */
const COPIED_MS = 1500;

type CopyButtonProps = Omit<
  ButtonProps,
  "value" | "onClick" | "onError" | "aria-label" | "icon" | "children"
> & {
  value: string;
  /** Its accessible name and its tooltip */
  label?: string;
  /** Where a refused copy goes; without it the failure is rethrown */
  onError?: (error: unknown) => void;
  /** Runs once the clipboard holds the value, never after a refused copy */
  onCopied?: () => void;
};

/**
 * Copies one value: a program id, a signature, a command. An icon-only
 * ghost `Button` with a DS tooltip. A copy that lands turns the copy icon
 * into the success check and the tooltip into "Copied" for a moment, and a
 * live region says "Copied" to a screen reader, as the DS's `CopySwap` does
 * (the local `solana-ds` source; 0.2.1 does not export it). The button's
 * name stays its label. A clipboard that refuses, or a browser with none,
 * goes to `onError`, rethrown without one so it surfaces as an unhandled
 * rejection, and never shows the check.
 */
function CopyButton({
  value,
  label = "Copy",
  onError,
  onCopied,
  variant = "ghost",
  size = "xs",
  ...props
}: CopyButtonProps) {
  const [isOpen, setIsOpen] = React.useState(false);
  const [isCopied, setIsCopied] = React.useState(false);
  const timer = React.useRef<number | undefined>(undefined);
  React.useEffect(() => () => window.clearTimeout(timer.current), []);

  const handleClick = async () => {
    try {
      if (!navigator.clipboard) throw new Error("No clipboard in this browser");
      await navigator.clipboard.writeText(value);
    } catch (error) {
      if (!onError) throw error;
      onError(error);
      return;
    }
    setIsCopied(true);
    onCopied?.();
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setIsCopied(false), COPIED_MS);
  };

  return (
    <>
      <Tooltip.Root open={isOpen || isCopied} onOpenChange={setIsOpen}>
        <Tooltip.Trigger
          render={
            <Button
              data-slot="copy-button"
              variant={variant}
              size={size}
              aria-label={label}
              icon={
                isCopied ? (
                  <RiCheckboxCircleFill aria-hidden className="text-success" />
                ) : (
                  <RiFileCopyLine aria-hidden />
                )
              }
              onClick={() => void handleClick()}
              {...props}
            />
          }
        />
        <Tooltip.Portal>
          <Tooltip.Positioner>
            <Tooltip.Popup>{isCopied ? "Copied" : label}</Tooltip.Popup>
          </Tooltip.Positioner>
        </Tooltip.Portal>
      </Tooltip.Root>
      <span className="sr-only" aria-live="polite">
        {isCopied ? "Copied" : ""}
      </span>
    </>
  );
}

export { CopyButton, type CopyButtonProps };
