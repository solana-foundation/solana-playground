import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RAIL_WIDTH } from "@/shared/lib/hooks/use-viewport";
import { storageLostErrorFor } from "@/shared/lib/indexeddb-retry";
import {
  initLogger,
  memoryProvider as logMemory,
  resetLogger,
} from "@/shared/lib/logger";
import {
  recoverFromStaleRelease,
  STALE_RELEASE_MESSAGE,
} from "@/shared/lib/stale-release";
import {
  noticeStorageLost,
  resetStorageLost,
  setStorageLostReload,
  STORAGE_LOST_MESSAGE,
  STORAGE_LOST_SYNCED_MESSAGE,
} from "@/shared/lib/storage-lost";
import {
  initTelemetry,
  memoryProvider,
  resetTelemetry,
} from "@/shared/lib/telemetry";
import { requireFor } from "@/test-utils/require-for";
import { PgCommon } from "@/utils/common";
import type { ToastChildProps } from "@/utils/view";
import { DEFAULT_TOAST_DURATION, PgView } from "@/utils/view";

import { ToastHost } from "./ToastHost";

// The page's recovery, on a tab that reloaded for a removed chunk a moment
// ago; a fresh page per test (`newPage`), so a notice one test showed does
// not stay shown for the next
const { reload, stale } = vi.hoisted(() => ({
  reload: vi.fn<() => void>(),
  stale: {} as {
    page?: { recover: () => unknown; setNotice: (show: never) => () => void };
    newPage?: () => void;
  },
}));
vi.mock("@/shared/lib/stale-release", async (importOriginal) => {
  const { createStaleRelease, STALE_RELEASE_MESSAGE: message } =
    await importOriginal<typeof import("@/shared/lib/stale-release")>();
  stale.newPage = () => {
    stale.page = createStaleRelease({
      storage: () => ({
        getItem: () => String(Date.now()),
        setItem: () => {},
      }),
      reload,
      now: () => Date.now(),
      isOnline: () => true,
      isLeaving: () => false,
      isBusy: () => false,
      isUnsavedProject: () => false,
    }) as typeof stale.page;
  };
  stale.newPage();
  return {
    STALE_RELEASE_MESSAGE: message,
    recoverFromStaleRelease: () => stale.page?.recover(),
    setStaleReleaseNotice: (show: never) => stale.page?.setNotice(show),
  };
});

/** The page's reload, as the storage-lost notice's Reload calls it */
const pageReload = vi.fn<() => void>();

// Signed out unless a test says otherwise
const { signedIn } = vi.hoisted(() => ({
  signedIn: { value: false as boolean | undefined },
}));
// The real slice, with only the signed-in answer replaced
vi.mock("@/features/auth", async (importOriginal) =>
  Object.assign({}, await importOriginal<typeof import("@/features/auth")>(), {
    useSignedIn: () => signedIn.value,
  })
);

let sent: ReturnType<typeof memoryProvider>;
let logs: ReturnType<typeof logMemory>;
beforeEach(() => {
  stale.newPage?.();
  pageReload.mockClear();
  resetStorageLost();
  setStorageLostReload(pageReload);
  signedIn.value = false;
  vi.useFakeTimers();
  // jsdom has no matchMedia, which the host's width check listens on
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
  sent = memoryProvider();
  initTelemetry({ providers: [sent] });
  logs = logMemory();
  initLogger({ providers: [logs] });
});
afterEach(() => {
  act(() => {
    PgView.closeToast();
    vi.advanceTimersByTime(1000);
  });
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetTelemetry();
  resetLogger();
});

const Message = ({ id }: ToastChildProps) => <span>message {String(id)}</span>;

const show = (options: Parameters<typeof PgView.setToast>[1]["options"]) => {
  act(() => {
    PgView.setToast(Message, { options });
  });
  // Let the toast mount and settle its starting style
  act(() => {
    vi.advanceTimersByTime(50);
  });
};

it("should show the component with the toast's id in its props", () => {
  render(<ToastHost />);

  show({ name: "demo", id: "demo-id" });

  expect(screen.getByText("message demo-id")).toBeTruthy();
});

it("should keep a persistent toast past any timeout", () => {
  render(<ToastHost />);
  show({ name: "demo", id: "p", duration: "persistent" });

  act(() => {
    vi.advanceTimersByTime(10_000);
  });

  expect(screen.getByText("message p")).toBeTruthy();
});

it("should remove the toast after 5000 ms by default", () => {
  render(<ToastHost />);
  show({ name: "demo", id: "d" });

  act(() => {
    vi.advanceTimersByTime(4000);
  });
  expect(screen.getByText("message d")).toBeTruthy();

  act(() => {
    vi.advanceTimersByTime(2000);
  });
  expect(screen.queryByText("message d")).toBeNull();
});

it("should replace a toast shown again by its id, and restart its timer", () => {
  render(<ToastHost />);
  const Old = () => <span>old text</span>;
  const New = () => <span>new text</span>;
  act(() => {
    PgView.setToast(Old, { options: { name: "demo", id: "r" } });
  });
  act(() => {
    vi.advanceTimersByTime(4000);
  });
  act(() => {
    PgView.setToast(New, { options: { name: "demo", id: "r" } });
  });
  act(() => {
    vi.advanceTimersByTime(50);
  });
  expect(screen.queryByText("old text")).toBeNull();
  expect(screen.getByText("new text")).toBeTruthy();

  // 4 s after the second show, past the first one's 5 s, it still shows
  act(() => {
    vi.advanceTimersByTime(4000);
  });
  expect(screen.getByText("new text")).toBeTruthy();

  act(() => {
    vi.advanceTimersByTime(2000);
  });
  expect(screen.queryByText("new text")).toBeNull();
});

it("should remove the toast when it is closed by id", () => {
  render(<ToastHost />);
  show({ name: "demo", id: "c", duration: "persistent" });

  act(() => {
    PgView.closeToast("c");
  });
  // The toast ends, then is removed after its exit; each step needs a render
  // of its own
  act(() => {
    vi.advanceTimersByTime(50);
  });
  act(() => {
    vi.advanceTimersByTime(1000);
  });

  expect(screen.queryByText("message c")).toBeNull();
});

it("should send overlay_toast_shown with the toast's name", () => {
  render(<ToastHost />);

  show({ name: "cluster-unreachable", id: "t" });

  expect(
    sent.events
      .filter((event) => event.name === "overlay_toast_shown")
      .map((event) => event.params)
  ).toEqual([{ name: "cluster-unreachable" }]);
});

it("should still show a raw event with no options, and warn", () => {
  render(<ToastHost />);

  act(() => {
    document.dispatchEvent(
      new CustomEvent(PgView.events.TOAST_SET, {
        detail: {
          elementable: "div",
          props: { componentProps: { children: "raw" } },
        },
      })
    );
  });
  act(() => {
    vi.advanceTimersByTime(50);
  });

  expect(screen.getByText("raw")).toBeTruthy();
  expect(
    logs.entries.map((entry) => ({ ns: entry.ns, level: entry.level }))
  ).toEqual([{ ns: "overlays:toast-host", level: "warn" }]);
  expect(
    sent.events.filter((event) => event.name === "overlay_toast_shown")
  ).toHaveLength(1);
});

/** A length as the browser writes it back once set on a style */
const asStyled = (length: string) => {
  const probe = document.createElement("div");
  probe.style.insetInlineStart = length;
  return probe.style.insetInlineStart;
};

const toaster = () =>
  requireFor("the toaster")(
    document.querySelector<HTMLElement>("[data-pg-toaster]")
  );

it("should keep clear of the rail on a wide window", () => {
  vi.spyOn(window, "innerWidth", "get").mockReturnValue(1280);
  render(<ToastHost />);
  show({ name: "demo", id: "o", duration: "persistent" });

  expect(toaster().style.insetInlineStart).toBe(
    asStyled(`calc(${RAIL_WIDTH} + 1rem)`)
  );
});

it("should not reserve the rail below 768 px, where the pager shows", () => {
  vi.spyOn(window, "innerWidth", "get").mockReturnValue(700);
  render(<ToastHost />);
  show({ name: "demo", id: "o", duration: "persistent" });

  expect(toaster().style.insetInlineStart).toBe("1rem");
});

it("should keep two toasts with no id apart, whatever the random draw", () => {
  // A random int in 0..4096 as the id could draw the same number twice and
  // silently replace a live toast
  vi.spyOn(PgCommon, "generateRandomInt").mockReturnValue(7);
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  render(<ToastHost />);

  show({ name: "first", duration: "persistent" });
  show({ name: "second", duration: "persistent" });

  expect(screen.getAllByText(/^message /)).toHaveLength(2);
});

it("should report a toast that throws while rendering, close it and keep the app", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const Broken = (): never => {
    throw new Error("render failed");
  };
  render(
    <>
      <p>the app</p>
      <ToastHost />
    </>
  );

  act(() => {
    PgView.setToast(Broken, { options: { name: "broken" } });
  });
  act(() => {
    vi.advanceTimersByTime(50);
  });

  expect(screen.getByText("the app")).toBeTruthy();
  expect(
    logs.entries
      .filter((entry) => entry.level === "error")
      .map((entry) => ({
        ns: entry.ns,
        report: entry.report,
        name: entry.context?.name,
      }))
  ).toEqual([{ ns: "overlays:toast-host", report: true, name: "broken" }]);
});

it("should close a toast with no id from inside, by the id it was given", () => {
  const Closable = ({ id }: ToastChildProps) => (
    <button onClick={() => PgView.closeToast(id)}>close me</button>
  );
  render(<ToastHost />);
  act(() => {
    PgView.setToast(Closable, {
      options: { name: "closable", duration: "persistent" },
    });
  });
  act(() => {
    vi.advanceTimersByTime(50);
  });

  act(() => {
    screen.getByRole("button", { name: "close me" }).click();
  });
  act(() => {
    vi.advanceTimersByTime(50);
  });
  act(() => {
    vi.advanceTimersByTime(1000);
  });

  expect(screen.queryByRole("button", { name: "close me" })).toBeNull();
});

it("should take the default duration for one that is not a positive number, and warn", () => {
  render(<ToastHost />);
  show({ name: "demo", id: "d", duration: -1 });

  act(() => {
    vi.advanceTimersByTime(DEFAULT_TOAST_DURATION + 1000);
  });

  expect(screen.queryByText("message d")).toBeNull();
  expect(
    logs.entries.map((entry) => ({
      level: entry.level,
      message: entry.message,
    }))
  ).toEqual([
    { level: "warn", message: "toast duration is not a positive number" },
  ]);
});

describe("the tone", () => {
  it("should draw no icon for a toast without a tone", () => {
    render(<ToastHost />);
    show({ name: "demo", id: "n", duration: "persistent" });

    const toast = screen.getByText("message n").closest("[data-pg-toast]");
    // The tone's icon leads the content; the Close's sits in its button
    expect(toast?.querySelector(":scope > div > svg")).toBeNull();
  });

  it("should draw the tone's icon, hidden from assistive technology", () => {
    render(<ToastHost />);
    show({ name: "demo", id: "s", tone: "success", duration: "persistent" });

    const toast = screen.getByText("message s").closest("[data-pg-toast]");
    const icon = toast?.querySelector(':scope > div > svg[aria-hidden="true"]');
    expect(icon?.getAttribute("class")).toContain("text-success");
  });
});

it("should close a toast from its Close button", () => {
  render(<ToastHost />);
  show({ name: "demo", id: "x", duration: "persistent" });

  act(() => {
    screen.getByLabelText("Close").click();
  });
  act(() => {
    vi.advanceTimersByTime(1000);
  });

  expect(screen.queryByText("message x")).toBeNull();
});

it("should put the toaster on the page's body, above any dialog", () => {
  // The app's frame is its own stacking context, so a toaster left inside it
  // stays under a dialog, which portals to the body, whatever its z-index
  const { container } = render(
    <div style={{ isolation: "isolate" }}>
      <ToastHost />
    </div>
  );
  show({ name: "demo", id: "b", duration: "persistent" });

  expect(container.contains(toaster())).toBe(false);
  // Base UI's portal node, a design-system scope root, is the body's child
  expect(toaster().closest("[data-base-ui-portal]")?.parentElement).toBe(
    document.body
  );
});

it("should offer a reload in a toast that stays, after the one reload for a removed chunk", () => {
  render(<ToastHost />);
  act(() => {
    recoverFromStaleRelease();
  });
  act(() => {
    vi.advanceTimersByTime(60_000);
  });

  expect(reload).not.toHaveBeenCalled();
  expect(screen.getByText(STALE_RELEASE_MESSAGE)).toBeTruthy();
  act(() => screen.getByRole("button", { name: "Reload" }).click());
  expect(reload).toHaveBeenCalledOnce();
});

it("should show a notice that came due before the toast host was up", () => {
  act(() => {
    recoverFromStaleRelease();
  });
  render(<ToastHost />);
  act(() => {
    vi.advanceTimersByTime(0);
  });

  expect(reload).not.toHaveBeenCalled();
  expect(screen.getByText(STALE_RELEASE_MESSAGE)).toBeTruthy();
});

describe("a files database gone under the page", () => {
  const gone = () =>
    storageLostErrorFor("replaced")("solana-playground was recreated");

  const lose = () => {
    act(() => {
      noticeStorageLost(gone());
      noticeStorageLost(gone());
    });
    act(() => {
      vi.advanceTimersByTime(50);
    });
  };

  it("should say the files are not saved, in a toast that stays", () => {
    render(<ToastHost />);
    lose();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(screen.getAllByText(STORAGE_LOST_MESSAGE.replaced)).toHaveLength(1);
    expect(screen.queryByText(STORAGE_LOST_SYNCED_MESSAGE)).toBeNull();
    act(() => screen.getByRole("button", { name: "Reload" }).click());
    expect(pageReload).toHaveBeenCalledOnce();
  });

  it("should add that synced work is safe for someone signed in", () => {
    signedIn.value = true;
    render(<ToastHost />);
    lose();

    expect(screen.getByText(STORAGE_LOST_SYNCED_MESSAGE)).toBeTruthy();
  });

  it("should name a database it cannot verify, not a cleared one", () => {
    render(<ToastHost />);
    act(() => {
      noticeStorageLost(storageLostErrorFor("unverified")("no marker"));
    });
    act(() => {
      vi.advanceTimersByTime(50);
    });

    expect(screen.getByText(STORAGE_LOST_MESSAGE.unverified)).toBeTruthy();
  });

  it("should name a full disk, not a cleared database", () => {
    render(<ToastHost />);
    act(() => {
      noticeStorageLost(storageLostErrorFor("full")("no room"));
    });
    act(() => {
      vi.advanceTimersByTime(50);
    });

    expect(screen.getByText(STORAGE_LOST_MESSAGE.full)).toBeTruthy();
  });

  it("should show the notice again on a failed save a minute after it was closed", () => {
    render(<ToastHost />);
    lose();
    act(() => {
      screen.getByLabelText("Close").click();
    });
    // The host removes a closed toast after its exit animation
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    act(() => {
      vi.advanceTimersByTime(59_000);
    });
    expect(screen.queryByText(STORAGE_LOST_MESSAGE.replaced)).toBeNull();

    lose();

    expect(screen.getAllByText(STORAGE_LOST_MESSAGE.replaced)).toHaveLength(1);
  });

  it("should show the notice that came due before the toast host was up", () => {
    lose();
    render(<ToastHost />);
    act(() => {
      vi.advanceTimersByTime(50);
    });

    expect(screen.getByText(STORAGE_LOST_MESSAGE.replaced)).toBeTruthy();
  });
});
