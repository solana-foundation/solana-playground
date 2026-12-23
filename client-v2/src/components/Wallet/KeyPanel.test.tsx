import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  initLogger,
  memoryProvider as logMemory,
  resetLogger,
} from "@/shared/lib/logger";

import { KeyFrameUnavailable } from "../../utils/wallet/key-origin/client";
import type { ThemeTokens } from "../../utils/wallet/key-origin/protocol";
import {
  BaseKeyPanel,
  type BaseKeyPanelProps,
  KEY_PANEL_UNAVAILABLE,
  readThemeTokens,
} from "./KeyPanel";

const ORIGIN = "http://127.0.0.1:3006";
const PUBLIC_KEY = "11111111111111111111111111111111";

/** Tokens that follow the page's dark class, as the real computed ones do */
const readTokens = (): ThemeTokens => ({
  bg: document.documentElement.classList.contains("dark") ? "black" : "white",
});

/** A key page that answers at once, and what it is sent */
const fakePanel = () => {
  const channel = new MessageChannel();
  const received: unknown[] = [];
  channel.port2.onmessage = (event) => received.push(event.data);
  const srcs: string[] = [];
  const connect: BaseKeyPanelProps["connect"] = (origin) => () => (src) => {
    expect(origin).toBe(ORIGIN);
    srcs.push(src);
    return Promise.resolve(channel.port1);
  };
  return { connect, received, srcs, panel: channel.port2 };
};

afterEach(() => {
  document.documentElement.classList.remove("dark");
  // Drops reports kept for the first `initLogger`, so a test's log provider
  // sees only its own
  resetLogger();
});

describe("components/Wallet/KeyPanel", () => {
  it("frames the key page's panel, sandboxed, named, over the button's place", async () => {
    const { connect, srcs } = fakePanel();
    const { container } = render(
      <BaseKeyPanel
        action="export"
        onExported={() => {}}
        publicKey={PUBLIC_KEY}
        name="Wallet 1"
        origin={ORIGIN}
        connect={connect}
        readTokens={readTokens}
        onError={() => {}}
      />
    );

    const frame = screen.getByTitle("Save keypair");
    expect(frame.tagName).toBe("IFRAME");
    expect(frame.getAttribute("sandbox")).toBe(
      "allow-scripts allow-same-origin allow-downloads"
    );
    expect(frame.getAttribute("scrolling")).toBe("no");
    // The hidden button holds the layout and is out of the tab order
    const placeholder = container.querySelector(
      "[data-slot=key-panel] > button"
    );
    expect(placeholder?.getAttribute("tabindex")).toBe("-1");
    expect(placeholder?.getAttribute("aria-hidden")).toBe("true");
    await waitFor(() => expect(srcs).toHaveLength(1));
    expect(srcs[0]).toContain(`#panel/export/${PUBLIC_KEY}?name=Wallet+1`);
  });

  it("sends the theme again when it changes, and the name when it is edited", async () => {
    const { connect, received } = fakePanel();
    const props = {
      action: "export" as const,
      publicKey: PUBLIC_KEY,
      origin: ORIGIN,
      connect,
      readTokens,
      onExported: () => {},
      onError: () => {},
    };
    const { rerender } = render(<BaseKeyPanel {...props} name="Wallet 1" />);
    await waitFor(() =>
      expect(received).toEqual([{ type: "theme", tokens: { bg: "white" } }])
    );

    document.documentElement.classList.add("dark");
    await waitFor(() =>
      expect(received).toContainEqual({
        type: "theme",
        tokens: { bg: "black" },
      })
    );

    rerender(<BaseKeyPanel {...props} name="Mine" />);
    await waitFor(() =>
      expect(received).toContainEqual({ type: "name", name: "Mine" })
    );
  });

  it("hands the panel's results to the dialog", async () => {
    const { connect, panel, srcs } = fakePanel();
    const onImported = vi.fn();
    const onError = vi.fn();
    render(
      <BaseKeyPanel
        action="import"
        origin={ORIGIN}
        connect={connect}
        readTokens={readTokens}
        onImported={onImported}
        onError={onError}
      />
    );
    await waitFor(() => expect(srcs).toHaveLength(1));
    expect(srcs[0]).toContain("#panel/import?");

    panel.postMessage({ type: "imported", publicKey: PUBLIC_KEY, isNew: true });
    panel.postMessage({ type: "error", message: "not a keypair" });
    panel.postMessage({ type: "imported" });
    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(onImported).toHaveBeenCalledExactlyOnceWith(PUBLIC_KEY, true);
    expect(onError).toHaveBeenCalledWith("not a keypair");
  });

  it("says when the panel is busy, and that it is not once it goes", async () => {
    const { connect, panel, srcs } = fakePanel();
    const onBusy = vi.fn();
    const { unmount } = render(
      <BaseKeyPanel
        action="import"
        onImported={() => {}}
        origin={ORIGIN}
        connect={connect}
        readTokens={readTokens}
        onBusy={onBusy}
        onError={() => {}}
      />
    );
    await waitFor(() => expect(srcs).toHaveLength(1));

    panel.postMessage({ type: "busy", busy: true });
    panel.postMessage({ type: "busy", busy: true });
    await waitFor(() => expect(onBusy).toHaveBeenCalledWith(true));
    panel.postMessage({ type: "busy", busy: false });
    await waitFor(() => expect(onBusy).toHaveBeenCalledWith(false));
    // Each change once, so a dialog can count its busy panels
    expect(onBusy.mock.calls).toEqual([[true], [false]]);

    panel.postMessage({ type: "busy", busy: true });
    await waitFor(() => expect(onBusy).toHaveBeenCalledTimes(3));
    // Gone mid-task, its "not busy" never arrives: the panel says it itself
    unmount();
    expect(onBusy.mock.calls).toEqual([[true], [false], [true], [false]]);
  });

  it("tells of a save only once the browser has had time to take the file", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { connect, panel, srcs } = fakePanel();
      const onExported = vi.fn();
      render(
        <BaseKeyPanel
          action="export"
          publicKey={PUBLIC_KEY}
          name="Wallet 1"
          origin={ORIGIN}
          connect={connect}
          readTokens={readTokens}
          onExported={onExported}
          onError={() => {}}
        />
      );
      await waitFor(() => expect(srcs).toHaveLength(1));
      panel.postMessage({ type: "exported" });
      // The message is taken, but the caller (which may unmount the frame
      // and cancel the download with it) is not told yet
      await vi.advanceTimersByTimeAsync(50);
      expect(onExported).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1_000);

      expect(onExported).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up on a panel that stays busy, and says so", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { connect, panel, srcs } = fakePanel();
      const onBusy = vi.fn();
      const onError = vi.fn();
      render(
        <BaseKeyPanel
          action="import"
          onImported={() => {}}
          origin={ORIGIN}
          connect={connect}
          readTokens={readTokens}
          onBusy={onBusy}
          onError={onError}
        />
      );
      await waitFor(() => expect(srcs).toHaveLength(1));
      panel.postMessage({ type: "busy", busy: true });
      await waitFor(() => expect(onBusy).toHaveBeenCalledWith(true));

      vi.advanceTimersByTime(60_000);

      expect(onBusy.mock.calls).toEqual([[true], [false]]);
      expect(onError).toHaveBeenCalledWith(
        "The key page stopped answering. Try again."
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes Escape pressed in the panel on to the dialog", async () => {
    const { connect, panel, srcs } = fakePanel();
    const keys: string[] = [];
    const onKeyDown = (event: KeyboardEvent) => keys.push(event.key);
    document.addEventListener("keydown", onKeyDown);
    try {
      render(
        <BaseKeyPanel
          action="import"
          onImported={() => {}}
          origin={ORIGIN}
          connect={connect}
          readTokens={readTokens}
          onError={() => {}}
        />
      );
      await waitFor(() => expect(srcs).toHaveLength(1));

      panel.postMessage({ type: "escape" });
      await waitFor(() => expect(keys).toEqual(["Escape"]));
    } finally {
      document.removeEventListener("keydown", onKeyDown);
    }
  });

  it("says the key storage did not load in place of the button", async () => {
    render(
      <BaseKeyPanel
        action="import"
        onImported={() => {}}
        origin={ORIGIN}
        connect={() => () => () =>
          Promise.reject(new KeyFrameUnavailable("timeout"))}
        readTokens={readTokens}
        onError={() => {}}
      />
    );

    expect(await screen.findByText(KEY_PANEL_UNAVAILABLE)).toBeTruthy();
    expect(KEY_PANEL_UNAVAILABLE).toBe(
      "Key storage didn't load. Reload the page and try again."
    );
    expect(screen.queryByTitle("Import keypair")).toBeNull();
  });

  it("reports a key page that did not load, by its reason only", async () => {
    const logs = logMemory();
    initLogger({ providers: [logs] });
    try {
      render(
        <BaseKeyPanel
          action="import"
          onImported={() => {}}
          origin={ORIGIN}
          connect={() => () => () =>
            Promise.reject(new KeyFrameUnavailable("timeout"))}
          readTokens={readTokens}
          onError={() => {}}
        />
      );

      await screen.findByText(KEY_PANEL_UNAVAILABLE);
      expect(logs.entries).toHaveLength(1);
      expect(logs.entries[0]).toMatchObject({
        level: "warn",
        message: "key panel did not load",
        report: true,
        context: { reason: "timeout" },
      });
      expect(logs.entries[0].error).toBeUndefined();
    } finally {
      resetLogger();
    }
  });

  it("says so at once when the build names no key origin", () => {
    render(
      <BaseKeyPanel
        action="import"
        onImported={() => {}}
        // eslint-disable-next-line unicorn/no-null -- the origin lookup's "none"
        origin={null}
        connect={fakePanel().connect}
        readTokens={readTokens}
        onError={() => {}}
      />
    );
    expect(screen.getByText(KEY_PANEL_UNAVAILABLE)).toBeTruthy();
  });

  it("takes its look from a callout's action, or a dialog's primary button, when asked", () => {
    const placeholderFor = (look: "callout" | "primary") => {
      const { container, unmount } = render(
        <BaseKeyPanel
          action="export"
          onExported={() => {}}
          look={look}
          publicKey={PUBLIC_KEY}
          name="Wallet 1"
          origin={ORIGIN}
          connect={fakePanel().connect}
          readTokens={readTokens}
          onError={() => {}}
        />
      );
      // The probe is the hidden design-system button the panel copies
      const found = container.querySelector("button[aria-hidden]");
      const variant = found?.getAttribute("data-variant") ?? undefined;
      const hidden = found?.getAttribute("aria-hidden");
      unmount();
      return { variant, hidden };
    };

    expect(placeholderFor("callout")).toEqual({
      variant: "raised",
      hidden: "true",
    });
    expect(placeholderFor("primary")).toEqual({
      variant: "primary",
      hidden: "true",
    });
  });

  it("reads a callout action's hover from a probe holding only the hover fill", () => {
    const { container } = render(
      <BaseKeyPanel
        action="export"
        onExported={() => {}}
        look="callout"
        publicKey={PUBLIC_KEY}
        name="Wallet 1"
        origin={ORIGIN}
        connect={fakePanel().connect}
        readTokens={readTokens}
        onError={() => {}}
      />
    );
    // The hover probe holds the raised button's hover fill alone
    const probes = Array.from(container.querySelectorAll("span[aria-hidden]"));
    const hover = probes
      .map((probe) => probe.className.split(" "))
      .find((classes) => classes.includes("bg-raised-hover"));

    expect(hover).toBeDefined();
    expect(hover).not.toContain("bg-raised");
  });

  it("sends no border colour for a button with no edge", () => {
    const probe = (border: string) => {
      const element = document.createElement("span");
      element.style.border = border;
      document.body.append(element);
      return element;
    };
    const hover = probe("0");
    const ring = probe("1px solid red");

    expect(
      readThemeTokens({ button: probe("0 solid white"), hover, ring }).border
    ).toBe("transparent");
    // An edged button sends its edge's colour as the browser computes it
    const edged = probe("1px solid white");
    expect(readThemeTokens({ button: edged, hover, ring }).border).toBe(
      getComputedStyle(edged).borderTopColor
    );
    expect(getComputedStyle(edged).borderTopColor).not.toBe("transparent");
  });

  it("sends the look again when the window's width changes it", async () => {
    const { connect, received } = fakePanel();
    let height = "32px";
    render(
      <BaseKeyPanel
        action="export"
        onExported={() => {}}
        look="callout"
        publicKey={PUBLIC_KEY}
        name="Wallet 1"
        origin={ORIGIN}
        connect={connect}
        readTokens={() => ({ height })}
        onError={() => {}}
      />
    );
    await waitFor(() =>
      expect(received).toContainEqual({
        type: "theme",
        tokens: { height: "32px" },
      })
    );

    height = "44px";
    window.dispatchEvent(new Event("resize"));
    await waitFor(() =>
      expect(received).toContainEqual({
        type: "theme",
        tokens: { height: "44px" },
      })
    );
  });

  it("connects again when the key page restarts in its frame, as a moved frame does", async () => {
    const { connect, srcs } = fakePanel();
    render(
      <BaseKeyPanel
        action="export"
        onExported={() => {}}
        publicKey={PUBLIC_KEY}
        name="Wallet 1"
        origin={ORIGIN}
        connect={connect}
        readTokens={readTokens}
        onError={() => {}}
      />
    );
    await waitFor(() => expect(srcs).toHaveLength(1));
    const frame = screen.getByTitle("Save keypair") as HTMLIFrameElement;
    const ready = (from: { origin: string; source: Window | null }) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "pg-wallet-keys:ready", version: 1 },
          origin: from.origin,
          source: from.source,
        })
      );

    // Another window, or another origin, is not this panel's key page
    ready({ origin: "https://elsewhere.test", source: frame.contentWindow });
    ready({ origin: ORIGIN, source: window });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(srcs).toHaveLength(1);

    ready({ origin: ORIGIN, source: frame.contentWindow });
    await waitFor(() => expect(srcs).toHaveLength(2));
  });
  describe("when the key page restarts", () => {
    const readyFrom = (source: Window | null) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "pg-wallet-keys:ready", version: 1 },
          origin: ORIGIN,
          source,
        })
      );
    const frameOf = () =>
      screen.getByTitle("Save keypair") as HTMLIFrameElement;
    const exportPanel = (
      connect: BaseKeyPanelProps["connect"],
      results: { onError?: (m: string) => void; onBusy?: (b: boolean) => void }
    ) =>
      render(
        <BaseKeyPanel
          action="export"
          publicKey={PUBLIC_KEY}
          name="Wallet 1"
          origin={ORIGIN}
          connect={connect}
          readTokens={readTokens}
          onExported={() => {}}
          onError={results.onError ?? (() => {})}
          onBusy={results.onBusy}
        />
      );

    it("says a save it was in the middle of did not finish", async () => {
      const { connect, panel, srcs } = fakePanel();
      const onError = vi.fn();
      const onBusy = vi.fn();
      exportPanel(connect, { onError, onBusy });
      await waitFor(() => expect(srcs).toHaveLength(1));

      panel.postMessage({ type: "busy", busy: true });
      await waitFor(() => expect(onBusy).toHaveBeenCalledWith(true));
      readyFrom(frameOf().contentWindow);

      await waitFor(() => expect(srcs).toHaveLength(2));
      expect(onError).toHaveBeenCalledWith(
        "The key page restarted before it finished. Try again."
      );
      expect(onBusy.mock.calls).toEqual([[true], [false]]);
    });

    it("says nothing when it was not in the middle of a task", async () => {
      const { connect, srcs } = fakePanel();
      const onError = vi.fn();
      exportPanel(connect, { onError });
      await waitFor(() => expect(srcs).toHaveLength(1));

      readyFrom(frameOf().contentWindow);
      await waitFor(() => expect(srcs).toHaveLength(2));
      expect(onError).not.toHaveBeenCalled();
    });

    it("connects once for a ready the key page sends twice", async () => {
      const { connect, srcs } = fakePanel();
      exportPanel(connect, {});
      await waitFor(() => expect(srcs).toHaveLength(1));

      const frame = frameOf().contentWindow;
      readyFrom(frame);
      readyFrom(frame);
      await waitFor(() => expect(srcs).toHaveLength(2));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(srcs).toHaveLength(2);
    });

    it("says a dropped task once for a ready the key page sends twice", async () => {
      const { connect, panel, srcs } = fakePanel();
      const onError = vi.fn();
      const onBusy = vi.fn();
      exportPanel(connect, { onError, onBusy });
      await waitFor(() => expect(srcs).toHaveLength(1));

      panel.postMessage({ type: "busy", busy: true });
      await waitFor(() => expect(onBusy).toHaveBeenCalledWith(true));
      const frame = frameOf().contentWindow;
      readyFrom(frame);
      readyFrom(frame);

      await waitFor(() => expect(srcs).toHaveLength(2));
      expect(onError).toHaveBeenCalledOnce();
      expect(onBusy.mock.calls).toEqual([[true], [false]]);
    });

    it("leaves a ready that comes before the first connection to it", async () => {
      const channel = new MessageChannel();
      const srcs: string[] = [];
      let connected: (port: MessagePort) => void = () => {};
      const connect: BaseKeyPanelProps["connect"] = () => () => (src) => {
        srcs.push(src);
        return new Promise((resolve) => (connected = resolve));
      };
      exportPanel(connect, {});
      await waitFor(() => expect(srcs).toHaveLength(1));

      // The key page's first ready answers the connection under way
      readyFrom(frameOf().contentWindow);
      connected(channel.port1);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(srcs).toHaveLength(1);
    });

    it("hears no ready once it is gone", async () => {
      const { connect, srcs } = fakePanel();
      const onError = vi.fn();
      const { unmount } = exportPanel(connect, { onError });
      await waitFor(() => expect(srcs).toHaveLength(1));
      const frame = frameOf().contentWindow;

      unmount();
      readyFrom(frame);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(srcs).toHaveLength(1);
      expect(onError).not.toHaveBeenCalled();
    });
  });
});
