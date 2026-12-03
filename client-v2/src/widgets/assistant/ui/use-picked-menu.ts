import { useRef, useState } from "react";

/**
 * A menu whose items open something (Sources in place of the chat, Connect a
 * model over it), shared by the head's More and the composer's +.
 *
 * Once the menu has closed on a pick, focus goes to what the pick opened
 * (`focusPicked`), not back to the trigger, which
 * would blur whatever the user reached in the meantime: a select opened in
 * that window shut. A dismissal (Escape, a click outside) still returns focus
 * to the trigger.
 *
 * The items carry no letter shortcuts: a key that worked only while the menu
 * was open read as a global shortcut that did not work (HOO-2828).
 */
export const usePickedMenu = (focusPicked: () => boolean) => {
  const [open, setOpenState] = useState(false);
  // Set by a pick, cleared as the menu opens again: Base UI asks
  // `finalFocus` as the popup unmounts, after the pick
  const picked = useRef(false);

  const setOpen = (next: boolean) => {
    if (next) picked.current = false;
    setOpenState(next);
  };

  /** The menu's trigger, which takes focus back when a pick opened nothing that took it */
  const trigger = useRef<HTMLButtonElement>(null);

  /**
   * Runs the item's action, then hands focus to what it opened. The hand-off
   * waits a task, for the view the pick opened to render; focus still on the
   * closing menu's item counts as nowhere. It runs from here, not from the
   * menu's close, since a pick may take the menu off the page with its view
   * (the composer's +, under Sources and tools).
   */
  const pick = (action: () => void) => {
    picked.current = true;
    setOpenState(false);
    action();
    setTimeout(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest('[role="menu"]')) {
        active.blur();
      }
      if (!focusPicked()) trigger.current?.focus();
    });
  };

  /** The popup's `finalFocus`: after a pick, focus is not sent back to the trigger */
  const finalFocus = () => !picked.current;

  return { open, setOpen, pick, finalFocus, trigger };
};
