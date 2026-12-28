import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SETUP_REJECTED } from "@/commands/connect/setup-rejected";
import { PgSession } from "@/features/auth";
import {
  initLogger,
  memoryProvider as logMemory,
  resetLogger,
} from "@/shared/lib/logger";
import {
  initTelemetry,
  memoryProvider,
  resetTelemetry,
} from "@/shared/lib/telemetry";

import { SETUP_LIST_KEY, setupMarks } from "../model/storage";
import SetupList from "./SetupList";

const cluster = vi.hoisted(() => ({ name: "devnet" as string | null }));
// Whether the cluster answers and whether its slot stalls, as the connection
// derives them; `undefined` while not yet asked
const health = vi.hoisted(() => ({
  isConnected: true as boolean | undefined,
  slotStalled: false as boolean | null | undefined,
}));
const connection = vi.hoisted(() => {
  const subscription = () => ({ dispose: () => {} });
  return {
    onDidChangeCluster: vi.fn(subscription),
    onDidChangeIsConnected: vi.fn(subscription),
    onDidChangeIsClusterDown: vi.fn(subscription),
  };
});
const wallet = vi.hoisted(() => ({
  current: null as null | undefined | { publicKey: { toBase58: () => string } },
  state: "setup" as string,
  refresh: vi.fn(),
}));
const assistant = vi.hoisted(() => ({ connected: false }));
const connectWallet = vi.hoisted(() => vi.fn());
const setToast = vi.hoisted(() => vi.fn());

// The hooks and utils barrels read generated globals that exist only in the built app
vi.mock("@/hooks", () => ({
  // The connection's subscriptions return their values; the others re-render
  useRenderOnChange: (subscribe: unknown) => {
    if (subscribe === connection.onDidChangeCluster) return cluster.name;
    if (subscribe === connection.onDidChangeIsConnected) {
      return health.isConnected;
    }
    if (subscribe === connection.onDidChangeIsClusterDown) {
      return health.slotStalled;
    }
    return undefined;
  },
  useWallet: () => wallet.current,
}));
vi.mock("@/commands/connect/connect-wallet", () => ({ connectWallet }));
vi.mock("@/utils", () => ({
  PgConnection: connection,
  PgView: { setToast },
  PgWallet: {
    get state() {
      return wallet.state;
    },
    onDidChangeState: () => ({ dispose: () => {} }),
    refresh: () => wallet.refresh(),
  },
}));
vi.mock("@/views/sidebar/assistant/store", () => ({
  PgAssistant: {
    get isConnected() {
      return assistant.connected;
    },
    onDidChange: () => ({ dispose: () => {} }),
  },
}));

const ADDRESS = "7Hq5aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaXk2P";

let sent: ReturnType<typeof memoryProvider>;
let logged: ReturnType<typeof logMemory>;
beforeEach(() => {
  sent = memoryProvider();
  initTelemetry({ providers: [sent] });
  logged = logMemory();
  initLogger({ providers: [logged] });
  connectWallet.mockResolvedValue(undefined);
});
afterEach(() => {
  resetTelemetry();
  resetLogger();
  vi.restoreAllMocks();
  connectWallet.mockReset();
  setToast.mockReset();
  wallet.current = null;
  wallet.state = "setup";
  wallet.refresh.mockReset();
  assistant.connected = false;
  health.isConnected = true;
  health.slotStalled = false;
  localStorage.clear();
  // What another tab clearing the site's storage looks like: marks start over.
  // In `act`: the list is still mounted, RTL's own cleanup runs after this hook
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
  });
  PgSession.reset();
});

const draw = (defaultFolded?: boolean) => {
  const onConnectAssistant = vi.fn();
  const view = render(
    <SetupList
      onConnectAssistant={onConnectAssistant}
      defaultFolded={defaultFolded}
    />
  );
  return { onConnectAssistant, view };
};

/** A reload: the page's memory goes, and storage is read again */
const reload = (view: ReturnType<typeof render>) => {
  view.unmount();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
};

/** Whether the steps show: the card is unfolded */
const listShown = () =>
  screen.queryByRole("button", { name: "Connect a wallet" }) !== null;

/** The card's title, which folds and unfolds it */
const foldButton = () => screen.getByRole("button", { name: /^Get set up/ });

/** The card, by its title; gone once dismissed or complete */
const title = () => screen.queryByText("Get set up");
/** The steps that count as done */
const countedSteps = () =>
  document.querySelectorAll('[data-slot="setup-list-item"][data-status="done"]')
    .length;

/** What this widget logged, without what `PgSession` logs of its own */
const ours = () =>
  logged.entries.filter((entry) => entry.ns === "setup-list:actions");

const eventsNamed = (name: string) =>
  sent.events.filter((event) => event.name === name).map((e) => e.params);

const signInAsTester = () =>
  PgSession.refreshWith({
    id: "u1",
    name: "Tester",
    image: undefined,
    login: "t",
  });

const doAllFour = async () => {
  assistant.connected = true;
  wallet.current = { publicKey: { toBase58: () => ADDRESS } };
  await signInAsTester();
};

it("starts with no step done on a fresh device, and offers all three", () => {
  draw();
  expect(countedSteps()).toBe(0);
  for (const name of [
    "Connect the assistant",
    "Sign in with GitHub",
    "Connect a wallet",
  ]) {
    expect(screen.getByRole("button", { name })).toBeTruthy();
  }
  expect(screen.queryByText("Choose a network")).toBeNull();
});

it("stays folded after a reload", async () => {
  const { view } = draw();
  await userEvent.click(foldButton());
  expect(listShown()).toBe(false);
  reload(view);
  draw();
  expect(listShown()).toBe(false);
});

it("stays unfolded after a reload once unfolded again", async () => {
  const { view } = draw();
  await userEvent.click(foldButton());
  await userEvent.click(foldButton());
  reload(view);
  draw();
  expect(listShown()).toBe(true);
});

it("keeps a fold from elsewhere on the device over the phone's default", () => {
  localStorage.setItem(
    SETUP_LIST_KEY,
    '{"dismissed":false,"completed":false,"folded":false}'
  );
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  draw(true);
  expect(listShown()).toBe(true);
});

it("starts folded on a phone's menu until the user unfolds it there", async () => {
  const { view } = draw(true);
  expect(listShown()).toBe(false);
  await userEvent.click(foldButton());
  reload(view);
  draw(true);
  expect(listShown()).toBe(true);
});

it("ticks the GitHub step with the login once signed in", async () => {
  await signInAsTester();
  draw();
  expect(countedSteps()).toBe(1);
  expect(screen.getByText("t")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Sign in with GitHub" })
  ).toBeNull();
});

it("leaves the wallet step to do before the wallet store has answered", () => {
  // `useRenderOnChange` holds `undefined` until the first change
  wallet.current = undefined;
  draw();
  expect(screen.getByRole("button", { name: "Connect a wallet" })).toBeTruthy();
});

it("ticks the wallet step with the short address", () => {
  wallet.current = { publicKey: { toBase58: () => ADDRESS } };
  draw();
  expect(screen.getByText("7Hq5…Xk2P")).toBeTruthy();
});

it("warns that the wallet is unavailable instead of offering a new one", () => {
  wallet.state = "unavailable";
  draw();
  expect(screen.queryByRole("button", { name: "Connect a wallet" })).toBeNull();
  const step = screen.getByText("Wallet unavailable").closest("li");
  expect(step?.getAttribute("data-status")).toBe("warn");
});

const TRY_AGAIN = { name: "Wallet unavailable, try again" };

it("reads the wallet again from its warning, and counts it loaded", async () => {
  wallet.state = "unavailable";
  wallet.refresh.mockImplementation(async () => {
    wallet.state = "pg";
  });
  draw();

  await userEvent.click(screen.getByRole("button", TRY_AGAIN));

  expect(wallet.refresh).toHaveBeenCalledTimes(1);
  expect(connectWallet).not.toHaveBeenCalled();
  await vi.waitFor(() =>
    expect(eventsNamed("setup_wallet_retried")).toEqual([{ outcome: "loaded" }])
  );
  expect(eventsNamed("setup_item_picked")).toEqual([]);
});

it("counts a try again that still cannot read the wallet", async () => {
  wallet.state = "unavailable";
  wallet.refresh.mockResolvedValue(undefined);
  draw();

  await userEvent.click(screen.getByRole("button", TRY_AGAIN));

  await vi.waitFor(() =>
    expect(eventsNamed("setup_wallet_retried")).toEqual([
      { outcome: "unavailable" },
    ])
  );
});

it("reports a try again that throws, counted as unavailable", async () => {
  wallet.state = "unavailable";
  wallet.refresh.mockRejectedValue(new Error("boom"));
  draw();

  await userEvent.click(screen.getByRole("button", TRY_AGAIN));

  await vi.waitFor(() =>
    expect(eventsNamed("setup_wallet_retried")).toEqual([
      { outcome: "unavailable" },
    ])
  );
  expect(ours()).toHaveLength(1);
  expect(ours()[0].report).toBe(true);
});

it("starts a sign-in from its step", async () => {
  const signIn = vi.spyOn(PgSession, "signIn").mockResolvedValue();
  draw();
  await userEvent.click(
    screen.getByRole("button", { name: "Sign in with GitHub" })
  );
  expect(signIn).toHaveBeenCalledOnce();
  expect(eventsNamed("setup_item_picked")).toEqual([{ item: "github" }]);
});

it("logs a failed sign-in at info, with no report", async () => {
  // A refused start is a known failure (`isSignInFailure`)
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(null, { status: 500 })
  );
  draw();
  await userEvent.click(
    screen.getByRole("button", { name: "Sign in with GitHub" })
  );
  await vi.waitFor(() =>
    expect(ours()).toEqual([expect.objectContaining({ level: "info" })])
  );
});

it("reports a sign-in that throws for another reason", async () => {
  vi.spyOn(PgSession, "signIn").mockRejectedValue(new Error("boom"));
  draw();
  await userEvent.click(
    screen.getByRole("button", { name: "Sign in with GitHub" })
  );
  await vi.waitFor(() =>
    expect(ours()).toEqual([
      expect.objectContaining({ level: "error", report: true }),
    ])
  );
});

it("logs a closed wallet setup at info, with no toast", async () => {
  connectWallet.mockRejectedValue(new Error(SETUP_REJECTED));
  draw();
  await userEvent.click(
    screen.getByRole("button", { name: "Connect a wallet" })
  );
  await vi.waitFor(() =>
    expect(logged.entries).toEqual([
      expect.objectContaining({ ns: "setup-list:actions", level: "info" }),
    ])
  );
  expect(setToast).not.toHaveBeenCalled();
});

it("reports a wallet connection that fails, and tells the user", async () => {
  connectWallet.mockRejectedValue(new Error("boom"));
  draw();
  await userEvent.click(
    screen.getByRole("button", { name: "Connect a wallet" })
  );
  await vi.waitFor(() => expect(setToast).toHaveBeenCalledOnce());
  expect(ours()).toEqual([
    expect.objectContaining({ level: "error", report: true }),
  ]);
});

it("hands the assistant step to its prop, counted", async () => {
  const { onConnectAssistant } = draw();
  await userEvent.click(
    screen.getByRole("button", { name: "Connect the assistant" })
  );
  expect(onConnectAssistant).toHaveBeenCalledOnce();
  expect(eventsNamed("setup_item_picked")).toEqual([{ item: "assistant" }]);
});

it("goes for good once dismissed", async () => {
  wallet.current = { publicKey: { toBase58: () => ADDRESS } };
  draw();
  await userEvent.click(
    screen.getByRole("button", { name: "More for Get set up" })
  );
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "Dismiss" })
  );
  expect(title()).toBeNull();
  expect(eventsNamed("setup_dismissed")).toEqual([{ done: 1 }]);
  expect(JSON.parse(localStorage.getItem(SETUP_LIST_KEY) ?? "{}")).toEqual({
    dismissed: true,
    completed: false,
  });
});

it("never shows with all three done, and counts the completion once", async () => {
  await doAllFour();
  const { view } = draw();
  expect(title()).toBeNull();
  view.rerender(<SetupList onConnectAssistant={vi.fn()} />);
  expect(eventsNamed("setup_completed")).toEqual([{}]);
  expect(JSON.parse(localStorage.getItem(SETUP_LIST_KEY) ?? "{}")).toEqual({
    dismissed: false,
    completed: true,
  });
});

it("does not count the completion again on a later load", async () => {
  await doAllFour();
  setupMarks.mark("completed");
  draw();
  expect(title()).toBeNull();
  expect(eventsNamed("setup_completed")).toEqual([]);
});

it("stays gone after completion when a step is no longer done", async () => {
  await doAllFour();
  draw();
  assistant.connected = false;
  const again = draw();
  expect(again.view.container.textContent).toBe("");
});
