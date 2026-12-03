import { Button } from "@solana/ui/button";
import { Dialog } from "@solana/ui/dialog";
import type {
  ComponentProps,
  KeyboardEvent,
  ReactNode,
  SyntheticEvent,
} from "react";
import { useEffect, useId, useRef } from "react";

import { createLogger } from "@/shared/lib/logger";
import { isInsideToast } from "@/shared/lib/toast-layer";

import { AsyncButton } from "./async-button";

const log = createLogger("ds:modal-frame");

/** The design system's dialog widths: `sm` 400, `md` 560, `lg` 720, `xl` 960 */
type DialogSize = NonNullable<ComponentProps<typeof Dialog.Popup>["size"]>;

/**
 * What has the focus when the dialog opens: the body's first field (or the
 * submit, when there is none); the dialog itself, for one that should open
 * with no field ringed; or Cancel, for a destructive dialog, where Enter must
 * not confirm
 */
type OpenFocus = "field" | "dialog" | "cancel";

/**
 * Whether the submit can be pressed, and why not: `busy` while it runs,
 * `held` while another part of the dialog works (Cancel waits with it, as
 * closing would drop that work), `disabled` otherwise
 */
type SubmitStatus = "ready" | "disabled" | "held" | "busy";

type SubmitVariant = NonNullable<ComponentProps<typeof Button>["variant"]>;

type BaseModalFrameProps = {
  /** The heading; `hidden` keeps it as the dialog's name only */
  title: { text: string; hidden: boolean };
  /** A line under the title, read with it as the dialog's description */
  description?: ReactNode;
  /** Why the last submit failed */
  error?: string;
  /** The footer; a dialog without one has only the header's Close */
  submit?: {
    text: string;
    status: SubmitStatus;
    variant: SubmitVariant;
    /** Settles once the work has; never rejects, the caller shows a failure as `error` */
    onSubmit: () => Promise<void>;
    /** Drawn before the label; the spinner takes its place while busy */
    icon?: ReactNode;
    /** Shown as a Cancel button before the submit */
    onCancel?: () => void;
  };
  size: DialogSize;
  /** Where the focus lands on open; `field` when left out */
  openFocus?: OpenFocus;
  /**
   * Below the phone line, where the dialog is a sheet: the header's Close is
   * the way out, so there is no Cancel, and `openFocus` `cancel` focuses the
   * dialog itself
   */
  phone?: boolean;
  /**
   * Escape, a press outside or the header's Close asked to close. The dialog
   * is open while it is rendered: the caller decides
   */
  onDismiss: () => void;
  /** Where focus goes once the dialog is gone; nowhere when it is `undefined` */
  getReturnTarget: () => HTMLElement | undefined;
  children?: ReactNode;
};

/**
 * What a field needs to be one the user can reach: enabled and in the tab
 * order, not a native control a widget keeps hidden beside itself
 */
const REACHABLE =
  ':not(:disabled):not([aria-hidden="true"]):not([tabindex="-1"])';

/** A field of the body that takes focus when the dialog opens */
const FIRST_FIELD = [
  `input:not([type="hidden"]):not([type="file"])${REACHABLE}`,
  `textarea${REACHABLE}`,
  `select${REACHABLE}`,
].join(", ");

/**
 * Where Enter already means something else: a button presses itself, a
 * textarea breaks the line, a select or a list moves its choice, a link
 * follows itself.
 */
const OWNS_ENTER =
  'button, textarea, select, a[href], [contenteditable="true"], [role="combobox"], [role="listbox"], [role="option"], [role="menu"], [role="menuitem"]';

/** Whether `target` is a field of the body, where Enter means "done typing" */
const isField = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest('input, textarea, select, [contenteditable="true"]') !== null;

/**
 * The design system's frame of a dialog: its heading, the last error, the
 * body and the buttons, in the DS's `Dialog` (a bottom sheet on phones). It
 * is the DS twin of the old kit's `BaseModalFrame`, with the same rules:
 * Enter anywhere in the dialog submits, except on a control that owns Enter
 * (`OWNS_ENTER`), and with `openFocus` set to `cancel` only from a field. The
 * submit is an `AsyncButton`, busy while its work runs, whether a press or
 * an Enter started it.
 *
 * It is open for as long as it is rendered: closing is the caller's, through
 * `onDismiss`, and a press on a toast (`isInsideToast`) is not one away from
 * the dialog. Focus moves in as `openFocus` says and, once the dialog is
 * gone, to `getReturnTarget()`.
 */
export const BaseModalFrame = ({
  title,
  description,
  error,
  submit,
  size,
  openFocus = "field",
  phone = false,
  onDismiss,
  getReturnTarget,
  children,
}: BaseModalFrameProps) => {
  const formId = useId();
  const popupRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const status = submit?.status;
  const isLocked = status === "busy" || status === "held";
  const hasBody =
    children !== undefined && children !== null && children !== false;

  const runSubmit = () => {
    if (submit?.status !== "ready") return undefined;
    return submit.onSubmit();
  };

  // Base UI focuses the first tabbable element, the header's Close, where
  // Enter would close the dialog; Enter must submit, so focus the body's
  // first field or the submit, the dialog itself or Cancel when asked
  const getInitialFocus = () => {
    if (openFocus === "cancel" && cancelRef.current) return cancelRef.current;
    if (openFocus === "dialog" || openFocus === "cancel") {
      return popupRef.current ?? true;
    }
    const target =
      bodyRef.current?.querySelector<HTMLElement>(FIRST_FIELD) ??
      submitRef.current;
    if (!target || (target as HTMLButtonElement).disabled) return true;
    return target;
  };

  // The control focus was last on inside the dialog
  const lastFocused = useRef<HTMLElement | undefined>(undefined);
  // Base UI keeps Tab inside the dialog, but not a focus moved by script: an
  // old-kit menu that opened this dialog closes after it and hands focus back
  // to its trigger, under the backdrop. As the old kit's trapped focus scope
  // did, a focus that lands outside goes back in. A design-system popup the
  // dialog opens (Base UI's portal) and a toast are not outside
  useEffect(() => {
    const handleFocusIn = (ev: FocusEvent) => {
      const popup = popupRef.current;
      if (!popup || !(ev.target instanceof Element)) return;
      if (popup.contains(ev.target)) {
        if (ev.target instanceof HTMLElement) lastFocused.current = ev.target;
        return;
      }
      if (ev.target.closest("[data-base-ui-portal]")) return;
      if (isInsideToast(ev.target)) return;
      if (lastFocused.current?.isConnected) {
        lastFocused.current.focus();
        return;
      }
      const initial = getInitialFocus();
      if (initial === true) popup.focus();
      else initial.focus();
    };
    // The old kit closes its topmost layer on an Escape it hears first, in
    // the capture phase, unless the Escape is already handled: an old-kit
    // panel this dialog opened from (the Files dropdown) would close with
    // the dialog, and take the control focus returns to with it. An Escape
    // from inside a design-system layer is the design system's: marked as
    // handled before the old kit hears it, it still closes the dialog, as
    // Base UI does not read the mark
    const handleEscape = (ev: globalThis.KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      if (!(ev.target instanceof Element)) return;
      if (ev.target.closest("[data-base-ui-portal]")) ev.preventDefault();
    };
    document.addEventListener("focusin", handleFocusIn);
    window.addEventListener("keydown", handleEscape, { capture: true });
    return () => {
      document.removeEventListener("focusin", handleFocusIn);
      window.removeEventListener("keydown", handleEscape, { capture: true });
    };
  });

  // On the popup, not the form: a click on a part of the body that takes no
  // focus leaves the focus on the popup itself
  const handleKeyDown = (ev: KeyboardEvent<HTMLDivElement>) => {
    if (ev.key !== "Enter" || ev.defaultPrevented) return;
    if (ev.nativeEvent.isComposing) return;
    if (ev.target instanceof Element && ev.target.closest(OWNS_ENTER)) return;
    // A destructive dialog confirms only by its button
    if (openFocus === "cancel" && !isField(ev.target)) return;
    // The browser's own Enter in an input would submit the form
    ev.preventDefault();
    void runSubmit();
  };

  // The footer's submit does its work on click; any other submit of the form
  // (a bare `<button>` in the body) does nothing
  const handleFormSubmit = (ev: SyntheticEvent<HTMLFormElement>) => {
    ev.preventDefault();
  };

  return (
    <Dialog.Root
      open
      onOpenChange={(open, details) => {
        if (open) return;
        // The phone's sheet is a Base UI Drawer, which also reports a swipe
        // down, a way to close the dialog has never had; the Dialog's types
        // leave it out
        const reason: string = details.reason;
        if (reason === "swipe") return;
        // Toasts sit over dialogs; using one is not a press away from the dialog
        if (
          details.reason === "outside-press" &&
          isInsideToast(details.event.target)
        ) {
          return;
        }
        onDismiss();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop />
        <Dialog.Popup
          ref={popupRef}
          size={size}
          initialFocus={getInitialFocus}
          finalFocus={() => getReturnTarget() ?? false}
          onKeyDown={handleKeyDown}
        >
          <div>
            <Dialog.Header>
              {/* A title can carry a user's name with no spaces: it wraps
                  anywhere rather than widen the dialog past a phone */}
              <Dialog.Title
                className={
                  title.hidden ? "sr-only" : "[overflow-wrap:anywhere]"
                }
              >
                {title.text}
              </Dialog.Title>
              {description && (
                <Dialog.Description>{description}</Dialog.Description>
              )}
            </Dialog.Header>
            {/* `contents`, so an empty form adds no gap under the header */}
            <form id={formId} className="contents" onSubmit={handleFormSubmit}>
              {error && (
                <p role="alert" className="type-body-sm text-danger">
                  {error}
                </p>
              )}
              {hasBody && (
                <div ref={bodyRef} data-slot="modal-frame-body">
                  {children}
                </div>
              )}
            </form>
          </div>
          {submit && (
            <Dialog.Footer layout="end">
              {submit.onCancel && !phone && (
                <Button
                  ref={cancelRef}
                  type="button"
                  variant="secondary"
                  disabled={isLocked}
                  onClick={submit.onCancel}
                >
                  Cancel
                </Button>
              )}
              <AsyncButton
                ref={submitRef}
                type="submit"
                form={formId}
                variant={submit.variant}
                startIcon={status === "busy" ? undefined : submit.icon}
                loading={status === "busy"}
                disabled={status === "disabled" || status === "held"}
                onClick={(ev) => {
                  // The work runs here, so the button waits on it
                  ev.preventDefault();
                  return runSubmit();
                }}
                onError={(e) => log.error(e, { report: true })}
              >
                {submit.text}
              </AsyncButton>
            </Dialog.Footer>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

export type {
  BaseModalFrameProps,
  DialogSize,
  OpenFocus,
  SubmitStatus,
  SubmitVariant,
};
