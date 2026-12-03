/** The attribute `ToastHost` puts on its toasts' viewport */
export const TOASTER_ATTRIBUTE = "data-pg-toaster";

/** The attribute `ToastHost` puts on each toast; the browser suite finds toasts by it */
export const TOAST_ATTRIBUTE = "data-pg-toast";

/**
 * The element the toasts render into. The dialogs and `useOnClickOutside`
 * read it, so a press on a toast is not "outside".
 */
export const TOASTER_SELECTOR = `[${TOASTER_ATTRIBUTE}]`;

/**
 * Whether a pointer or focus event came from inside a toast. A toast sits
 * over an open dialog, so a click on it is outside the dialog and would
 * close it.
 */
export const isInsideToast = (target: EventTarget | null) =>
  target instanceof Element && target.closest(TOASTER_SELECTOR) !== null;
