import { screen, waitFor } from "@testing-library/react";

/**
 * The design system's tooltips are Base UI's, whose popup has no `tooltip`
 * role: an open one is the element holding `text` inside Base UI's portal
 * (`data-base-ui-portal`), where every DS popup renders.
 */
const inPortal = (text: string) =>
  screen
    .queryAllByText(text)
    .find((element) => element.closest("[data-base-ui-portal]"));

/** Waits for a DS popup holding `text` to open, and returns it */
export const findPopupText = (text: string) =>
  waitFor(() => {
    const popup = inPortal(text);
    if (!popup) throw new Error(`Expected a popup that says "${text}"`);
    return popup;
  });

/** The open DS popup holding `text`, or `undefined` while none is open */
export const queryPopupText = (text: string) => inPortal(text);
