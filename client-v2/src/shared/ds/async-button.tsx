import { RiLoader4Line } from "@remixicon/react";
import { Button, type ButtonProps } from "@solana/ui/button";
import { Spinner } from "@solana/ui/spinner";
import * as React from "react";

type AsyncButtonProps = Omit<ButtonProps, "onClick" | "onError"> & {
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => unknown;
  /** Where a failed click goes; without it the failure is rethrown */
  onError?: (error: unknown) => void;
  /** A wait known elsewhere; it adds to the button's own, never replaces it */
  loading?: boolean;
  /** What the button says while it waits, e.g. "Building" */
  loadingText?: React.ReactNode;
};

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as PromiseLike<unknown> | undefined)?.then === "function";

/**
 * The design system's `Button` that waits for its own work, with the
 * contract of the old kit's `AsyncButton` (`@/shared/ui/async-button`).
 * Give it an `onClick` that returns a promise or any thenable and it shows
 * the DS's `loading` until that settles: busy, not unavailable, so it keeps
 * its fill and its focus, and a second press does nothing meanwhile.
 * `loading` adds a wait known elsewhere: the button is busy while either
 * holds, and `loading={false}` never switches its own wait off. A rejection
 * or a throw goes to `onError`; with no `onError` it is rethrown, so it
 * surfaces as an unhandled rejection. Its busy state is its own: a caller's
 * `aria-busy` or `data-loading` does not override it.
 *
 * With a `loadingText`, both labels share one grid cell and the hidden one
 * keeps its room, so the button is as wide busy as idle and nothing beside
 * it moves while it waits (HOO-2795). The DS button's own spinner would sit
 * outside that cell, so in this form the button is made busy by hand, with
 * the same attributes the DS's `loading` sets, and the spinner sits in the
 * busy label.
 */
function AsyncButton({
  onClick,
  onError,
  loading: loadingProp,
  loadingText,
  disabled,
  focusableWhenDisabled,
  startIcon,
  children,
  ...props
}: AsyncButtonProps) {
  const [isPending, setIsPending] = React.useState(false);
  // A second press before React renders the busy state is ignored too
  const inFlight = React.useRef(false);
  const loading = Boolean(loadingProp) || isPending;
  const busy = loading && !disabled;

  const handleClick = async (event: React.MouseEvent<HTMLButtonElement>) => {
    if (inFlight.current) return;
    try {
      const result = onClick?.(event);
      if (isThenable(result)) {
        inFlight.current = true;
        setIsPending(true);
        await result;
      }
    } catch (error) {
      if (!onError) throw error;
      onError(error);
    } finally {
      inFlight.current = false;
      setIsPending(false);
    }
  };

  const busyAttributes = {
    "aria-busy": loading || undefined,
    "data-loading": busy || undefined,
  };

  if (loadingText === undefined) {
    return (
      <Button
        {...props}
        {...busyAttributes}
        loading={loading}
        disabled={disabled}
        focusableWhenDisabled={focusableWhenDisabled}
        startIcon={startIcon}
        onClick={(event) => void handleClick(event)}
      >
        {children}
      </Button>
    );
  }

  return (
    <Button
      {...props}
      {...busyAttributes}
      disabled={disabled || loading}
      focusableWhenDisabled={focusableWhenDisabled || busy}
      onClick={(event) => void handleClick(event)}
    >
      <AsyncLabel
        isLoading={loading}
        idle={
          <>
            {startIcon}
            <span className="cap-trim px-control-slot">{children}</span>
          </>
        }
        busy={
          <>
            {/* Idle, the hidden spinner stands still: a card of Send
                buttons would otherwise animate every one of them */}
            {loading ? <Spinner /> : <RiLoader4Line aria-hidden />}
            <span className="cap-trim px-control-slot">{loadingText}</span>
          </>
        }
      />
    </Button>
  );
}

/** One of the two labels: both sit in one cell, aligned as the button aligns its content */
const LABEL_LAYER =
  "col-start-1 row-start-1 inline-flex items-center gap-1 [justify-content:inherit]";

/**
 * The idle and busy labels in one grid cell. A component, not a bare
 * `span`: the DS `Button` wraps a `span` child in its own label slot, and
 * each layer here brings its slot already.
 */
function AsyncLabel({
  isLoading,
  idle,
  busy,
}: {
  isLoading: boolean;
  idle: React.ReactNode;
  busy: React.ReactNode;
}) {
  return (
    <span
      data-slot="async-button-label"
      className="inline-grid [justify-content:inherit]"
    >
      {/* aria-hidden on the one not shown: the name is the label shown
          ("Sending…"), and aria-busy says it waits */}
      <span
        aria-hidden={isLoading || undefined}
        className={`${LABEL_LAYER} ${isLoading ? "invisible" : ""}`}
      >
        {idle}
      </span>
      <span
        aria-hidden={!isLoading || undefined}
        className={`${LABEL_LAYER} ${isLoading ? "" : "invisible"}`}
      >
        {busy}
      </span>
    </span>
  );
}

export { AsyncButton, type AsyncButtonProps };
