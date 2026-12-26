/**
 * An open Radix layer that floats over the page: a menu, a popover, a select
 * or a tooltip. A layer playing its exit animation is still mounted but no
 * longer `open`, so the state is what tells them apart.
 */
const OPEN_RADIX_LAYER = ["open", "delayed-open", "instant-open"]
  .map((s) => `[data-radix-popper-content-wrapper] > [data-state="${s}"]`)
  .join(", ");

/**
 * A layer of the Solana design system (Base UI) that floats over the page: a
 * menu, a popover, a select, a tooltip, a combobox. Each sits in a positioner
 * (`role="presentation"`, placed on a `data-side`) inside Base UI's portal.
 * The positioner is `data-open` while its popup is, and loses it as the popup
 * starts its exit animation. A dialog's viewport and backdrop are
 * `presentation` too, but have no side: dialogs are not closed here.
 */
const BASE_UI_LAYER = '[data-base-ui-portal] [role="presentation"][data-side]';
const OPEN_BASE_UI_LAYER = `${BASE_UI_LAYER}[data-open]`;

/** Every open layer of either kit, in document order: the last is the topmost */
const OPEN_LAYER = `${OPEN_RADIX_LAYER}, ${OPEN_BASE_UI_LAYER}`;

/** A layer of either kit, open or closing */
const LAYER = `[data-radix-popper-content-wrapper], ${BASE_UI_LAYER}`;

/** The most layers a stack can hold before we stop pressing Escape */
const MAX_LAYERS = 5;

const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * Closes every menu, popover, select or tooltip that is open, of the old kit
 * (Radix) and of the Solana design system (Base UI). They portal to `body`, so a full-window page drawn over the app would not hide
 * them, and a modal menu's focus trap would pull focus back from it. Each
 * closes on an Escape seen on the document, but only the topmost layer does,
 * and only after React renders, so one Escape is sent per frame, from that
 * layer, while a layer is still open. With none open nothing is sent: Escape
 * would then reach the next layer down, such as the assistant's Sheet.
 *
 * A tooltip open over a design-system dialog, with focus elsewhere in the
 * dialog, is the one case this cannot close alone: Base UI gives that Escape
 * to the dialog, as it does a real key press.
 *
 * Resolves with the trigger of the layer focus was in, when there was one, as
 * the control to give focus back to: the item focus was on unmounts with it.
 */
export const closeOpenLayers = async (): Promise<HTMLElement | undefined> => {
  const trigger = triggerOf(document.activeElement);
  for (let i = 0; i < MAX_LAYERS; i++) {
    const open = document.querySelectorAll(OPEN_LAYER);
    if (open.length === 0) break;
    const top = open[open.length - 1];
    // From the topmost layer, not from a focus outside it: a field being
    // typed in (a project's rename) would read the Escape as a cancel. From
    // the focus when it is in that layer: inside a design-system dialog, Base
    // UI hands an Escape from a menu's or popover's own positioner to the
    // dialog, which closes, while the layer stays open
    const focused = document.activeElement;
    const from =
      focused && top.closest(LAYER)?.contains(focused) ? focused : top;
    from.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      })
    );
    await nextFrame();
  }
  return trigger;
};

/**
 * The control that opened the layer `el` sits in: the one whose
 * `aria-controls` names an element in that layer (Radix names the content,
 * Base UI the popup or its list), from outside it.
 */
const triggerOf = (el: Element | null): HTMLElement | undefined => {
  const layer = el?.closest(LAYER);
  if (!layer) return undefined;
  // Looked up by id, not put in a selector: Radix's and Base UI's ids carry colons
  const triggers = document.querySelectorAll<HTMLElement>("[aria-controls]");
  return [...triggers].find((t) => {
    const id = t.getAttribute("aria-controls");
    if (!id) return false;
    const controlled = document.getElementById(id);
    return (
      controlled !== null && layer.contains(controlled) && !layer.contains(t)
    );
  });
};

if (import.meta.vitest) {
  const { describe, it, expect, afterEach } = import.meta.vitest;

  describe("shared/lib/close-open-layers", () => {
    afterEach(() => {
      document.body.innerHTML = "";
    });

    /** A layer as Radix renders it: a wrapper around content with a state */
    const layer = (id: string, state: string) => {
      const wrapper = document.createElement("div");
      wrapper.setAttribute("data-radix-popper-content-wrapper", "");
      const content = document.createElement("div");
      content.id = id;
      content.tabIndex = -1;
      content.setAttribute("data-state", state);
      wrapper.append(content);
      document.body.append(wrapper);
      return content;
    };

    /**
     * A layer as Base UI renders it: a portal, a positioner placed on a side,
     * and a popup with an id
     */
    const baseUiLayer = (id: string, isOpen: boolean) => {
      const portal = document.createElement("div");
      portal.setAttribute("data-base-ui-portal", "");
      const positioner = document.createElement("div");
      positioner.setAttribute("role", "presentation");
      positioner.setAttribute("data-side", "bottom");
      positioner.setAttribute(isOpen ? "data-open" : "data-closed", "");
      const popup = document.createElement("div");
      popup.id = id;
      popup.tabIndex = -1;
      positioner.append(popup);
      portal.append(positioner);
      document.body.append(portal);
      return popup;
    };

    /**
     * Escape closes the topmost open layer, as Radix's layer stack and Base
     * UI's floating tree do
     */
    const closesTopmostOnEscape = () => {
      const listener = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape") return;
        const top = Array.from(document.querySelectorAll(OPEN_LAYER)).at(-1);
        if (top?.hasAttribute("data-open")) {
          top.removeAttribute("data-open");
          top.setAttribute("data-closed", "");
        } else top?.setAttribute("data-state", "closed");
      };
      document.addEventListener("keydown", listener);
      return () => document.removeEventListener("keydown", listener);
    };

    it("closes a stack of two layers, one Escape each", async () => {
      layer("popover", "open");
      layer("tooltip", "delayed-open");
      let sent = 0;
      const count = () => sent++;
      document.addEventListener("keydown", count);
      const stop = closesTopmostOnEscape();
      await closeOpenLayers();
      stop();
      document.removeEventListener("keydown", count);
      expect(document.querySelector(OPEN_LAYER)).toBeNull();
      expect(sent).toBe(2);
    });

    it("sends nothing when no layer is open, a closing one included", async () => {
      layer("menu", "closed");
      let sent = 0;
      const count = () => sent++;
      document.addEventListener("keydown", count);
      await closeOpenLayers();
      document.removeEventListener("keydown", count);
      expect(sent).toBe(0);
    });

    it("sends Escape from the layer, never from a field the user is typing in", async () => {
      const rename = document.createElement("input");
      document.body.append(rename);
      rename.focus();
      let cancelled = false;
      rename.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") cancelled = true;
      });
      layer("tooltip", "delayed-open");
      const stop = closesTopmostOnEscape();
      await closeOpenLayers();
      stop();
      expect(cancelled).toBe(false);
      expect(document.querySelector(OPEN_LAYER)).toBeNull();
    });

    it("closes an open Base UI popup", async () => {
      baseUiLayer("ds-menu", true);
      const stop = closesTopmostOnEscape();
      await closeOpenLayers();
      stop();
      expect(document.querySelector(OPEN_LAYER)).toBeNull();
    });

    it("closes a Base UI tooltip over a Radix popover, topmost first", async () => {
      layer("popover", "open");
      baseUiLayer("ds-tooltip", true);
      const closed: string[] = [];
      const record = (ev: KeyboardEvent) => {
        const target = ev.target as Element;
        closed.push(target.id || (target.firstElementChild?.id ?? ""));
      };
      document.addEventListener("keydown", record);
      const stop = closesTopmostOnEscape();
      await closeOpenLayers();
      stop();
      document.removeEventListener("keydown", record);
      expect(closed).toEqual(["ds-tooltip", "popover"]);
      expect(document.querySelector(OPEN_LAYER)).toBeNull();
    });

    it("leaves a Base UI dialog and a closing popup alone", async () => {
      const portal = document.createElement("div");
      portal.setAttribute("data-base-ui-portal", "");
      const viewport = document.createElement("div");
      viewport.setAttribute("role", "presentation");
      viewport.setAttribute("data-open", "");
      portal.append(viewport);
      document.body.append(portal);
      baseUiLayer("ds-closing-menu", false);
      let sent = 0;
      const count = () => sent++;
      document.addEventListener("keydown", count);
      await closeOpenLayers();
      document.removeEventListener("keydown", count);
      expect(sent).toBe(0);
    });

    it("names the trigger of the Base UI popup focus was in", async () => {
      const trigger = document.createElement("button");
      trigger.setAttribute("aria-controls", "base-ui-:r1:");
      document.body.append(trigger);
      const popup = baseUiLayer("base-ui-:r1:", false);
      popup.focus();
      expect(await closeOpenLayers()).toBe(trigger);
    });

    it("names the trigger of the layer focus was in", async () => {
      const trigger = document.createElement("button");
      trigger.setAttribute("aria-controls", "account-menu");
      document.body.append(trigger);
      const menu = layer("account-menu", "closed");
      menu.focus();
      expect(await closeOpenLayers()).toBe(trigger);
    });
  });
}
