import {
  HANDSHAKE,
  isHandshake,
  isRuntimePage,
  isStartupFailure,
} from "./protocol";

/** Where the sandbox's page is served (`craco.config.js`, second entry) */
export const SANDBOX_URL = "/runtime.html";

/*
 * How long the sandbox gets to load and send its handshake. Each run loads it
 * in a new frame, and the first run of a page loads its ~275 kB of scripts
 * beside the app's own lazy chunks: from a fresh page that took 15.8 s on a
 * good line, and 1.3 s once the page had settled (HOO-3174)
 */

/** When the user is told the runtime is still loading */
export const SLOW_LOAD_MS = 15_000;

/** When a frame that is still loading is given up as a slow network */
export const LOAD_TIMEOUT_MS = 60_000;

/**
 * How long a handshake may trail the frame's `load`. The frame's deferred
 * scripts, which post it, run before its `load`, but the two cross from the
 * frame's process to the page's as separate tasks
 */
export const HANDSHAKE_GRACE_MS = 2_000;

/**
 * What the terminal says when the runtime is slow to load. It follows the
 * command's own slow-run line (`SLOW_RUN_LINE`, from `watchSlowRun`), so it
 * names the cause instead of repeating it
 */
export const SLOW_LOAD_NOTICE = `Still loading the runtime, which usually means a slow network. Waiting up to ${
  LOAD_TIMEOUT_MS / 1_000
} s in all...`;

/** The part of `window` the handshake listens on */
type MessageHost = Pick<Window, "addEventListener" | "removeEventListener">;

/** The part of the frame element whose `load` is watched */
type LoadHost = Pick<EventTarget, "addEventListener" | "removeEventListener">;

/**
 * The sandbox did not arrive over the network: it was still loading at the
 * time limit, its page did not arrive, or one of its scripts did not
 * download. The user can run again on a better connection; it is reported as
 * a warning.
 *
 * A broken deploy fails the same way, for every user at once, and stays a
 * warning on purpose: the page cannot tell it from a bad line without a
 * request of its own. `runtime.html` served as an error page fails at its own
 * throw site ("The runtime page did not load"), so Sentry, which groups these
 * by stack (`shared/lib/reporter/sentry.ts`), keeps it as an issue of its
 * own; a script that `/static` serves without its CORS headers shares the
 * download failure's issue and shows there as a spike
 */
export class RuntimeLoadError extends Error {
  override name = "RuntimeLoadError";
}

/**
 * The sandbox arrived and did not start: its code threw, or its page loaded
 * and never sent the handshake. A fault of ours or of the browser; it is
 * reported as an error
 */
export class RuntimeStartError extends Error {
  override name = "RuntimeStartError";
}

/** Whether a failed connection is the network's, not the runtime's */
export const isSlowNetwork = (error: unknown) =>
  error instanceof RuntimeLoadError;

const RUN_AGAIN = "Check the network and run again.";
const RELOAD = "Reload the page and run again.";

/** The sandbox's frame: its window, and the element whose `load` is watched */
interface SandboxFrame {
  window: () => Window | null;
  element: LoadHost;
}

/**
 * Opens the private channel with the sandbox.
 *
 * The sandbox's bundle posts the handshake on `window` once it has loaded.
 * Only a handshake whose `source` is the frame's own window counts; anything
 * else, from any window, is ignored. The page answers with one port of a new
 * `MessageChannel` and stops listening, so after the handshake no `window`
 * message reaches the runtime at all.
 *
 * A connection that fails says whose fault it was (`isSlowNetwork`): a frame
 * still loading at `timeoutMs`, or a script of it that did not download, is
 * the network's, and so is a frame that loaded without the sandbox's page
 * (`runtime.html` posts `runtime-page` as it parses, so the browser's offline
 * page is told apart); a page that loaded and sent no handshake within
 * `graceMs`, or whose code threw (`runtime.html`'s reporter), is the
 * runtime's. At `slowMs`, a frame still loading calls `onSlow` once.
 *
 * @param host the page's window
 * @returns a function of `slowMs`, `timeoutMs` and `graceMs` in turn
 * (`SLOW_LOAD_MS`, `LOAD_TIMEOUT_MS`, `HANDSHAKE_GRACE_MS`), then of who
 * hears the load is slow, then of the frame
 */
export const connectWith =
  (host: MessageHost) =>
  (slowMs: number) =>
  (timeoutMs: number) =>
  (graceMs: number) =>
  (onSlow: () => void) =>
  (frame: SandboxFrame): Promise<MessagePort> =>
    new Promise((resolve, reject) => {
      let isPage = false;
      let grace: ReturnType<typeof setTimeout> | undefined;
      const stop = () => {
        clearTimeout(slow);
        clearTimeout(timer);
        clearTimeout(grace);
        host.removeEventListener("message", handleMessage);
        frame.element.removeEventListener("load", handleLoad);
      };
      const fail = (error: Error) => {
        stop();
        reject(error);
      };
      const handleMessage = (event: MessageEvent) => {
        const frameWindow = frame.window();
        if (!frameWindow || event.source !== frameWindow) return;
        if (isRuntimePage(event.data)) {
          isPage = true;
          return;
        }
        if (isStartupFailure(event.data)) {
          const { kind, message } = event.data;
          fail(
            kind === "load"
              ? new RuntimeLoadError(
                  `The runtime could not download ${message}. ${RUN_AGAIN}`
                )
              : new RuntimeStartError(
                  `The runtime did not start: ${message}. ${RELOAD}`
                )
          );
          return;
        }
        if (!isHandshake(event.data)) return;
        stop();
        const channel = new MessageChannel();
        // The frame's origin is opaque, so `"*"` is the only target that
        // reaches it; the port is what keeps the rest of the talk private
        // eslint-disable-next-line @microsoft/sdl/no-postmessage-star-origin -- the frame's origin is opaque, so "*" is the only target that reaches it
        frameWindow.postMessage(HANDSHAKE, "*", [channel.port2]);
        resolve(channel.port1);
      };
      const handleLoad = () => {
        // From here the grace decides, not the time limit
        clearTimeout(slow);
        clearTimeout(timer);
        frame.element.removeEventListener("load", handleLoad);
        grace = setTimeout(
          () =>
            fail(
              isPage
                ? new RuntimeStartError(
                    `The runtime loaded but did not start. ${RELOAD}`
                  )
                : new RuntimeLoadError(
                    `The runtime page did not load. ${RUN_AGAIN}`
                  )
            ),
          graceMs
        );
      };
      const slow = setTimeout(() => {
        onSlow();
      }, slowMs);
      const timer = setTimeout(
        () =>
          fail(
            new RuntimeLoadError(
              `The runtime did not load in ${Math.round(
                timeoutMs / 1000
              )} s. ${RUN_AGAIN}`
            )
          ),
        timeoutMs
      );
      host.addEventListener("message", handleMessage);
      frame.element.addEventListener("load", handleLoad);
    });

/** What a run fails with when the sandbox's frame loads a new document */
export const RELOADED_ERROR =
  "The runtime reloaded or navigated away before the code finished, so the run ended.";

/**
 * Watches the sandbox's frame for a document other than the one a run talks
 * to. Called just before the frame is pointed at the sandbox, so its first
 * `load` is that document's, whether it fires before or after the handshake;
 * any later `load` means the frame reloaded or navigated, and the sandbox the
 * run talks to is gone and will never post `end`.
 *
 * @param frame the sandbox's frame element
 * @returns `reloaded`, resolving at the second `load`, and `stop`, which
 * removes the listener
 */
export const watchReloadsOf = (frame: LoadHost) => {
  let loads = 0;
  let resolveReloaded = () => {};
  const reloaded = new Promise<void>((resolve) => {
    resolveReloaded = resolve;
  });
  const handleLoad = () => {
    loads += 1;
    if (loads < 2) return;
    stop();
    resolveReloaded();
  };
  const stop = () => frame.removeEventListener("load", handleLoad);
  frame.addEventListener("load", handleLoad);
  return { reloaded, stop };
};

if (import.meta.vitest) {
  const { describe, it, expect, vi, afterEach, beforeAll } = import.meta.vitest;

  describe("utils/js-runtime/sandbox-frame", () => {
    let RUNTIME_PAGE: typeof import("./protocol").RUNTIME_PAGE;
    let STARTUP_FAILED: typeof import("./protocol").STARTUP_FAILED;
    let readFileSync: typeof import("node:fs").readFileSync;
    let join: typeof import("node:path").join;
    beforeAll(async () => {
      ({ RUNTIME_PAGE, STARTUP_FAILED } = await import("./protocol"));
      ({ readFileSync } = await import("node:fs"));
      ({ join } = await import("node:path"));
    });
    /** A host whose one listener the test calls with its own events */
    const hostFor = () => {
      let listener: ((event: MessageEvent) => void) | undefined;
      const host = {
        addEventListener: vi.fn((_type: string, cb: unknown) => {
          listener = cb as (event: MessageEvent) => void;
        }),
        removeEventListener: vi.fn(() => {
          listener = undefined;
        }),
      };
      const deliver = (event: { source: unknown; data: unknown }) =>
        listener?.(event as unknown as MessageEvent);
      return {
        host: host as unknown as MessageHost,
        deliver,
        isListening: () => listener !== undefined,
      };
    };
    const frameWindowFor = () =>
      ({ postMessage: vi.fn() } as unknown as Window & {
        postMessage: ReturnType<typeof vi.fn>;
      });
    /** The frame: its window, and its element, whose `load` the test fires */
    const frameFor = () => {
      const window = frameWindowFor();
      const element = new EventTarget();
      return {
        window,
        frame: { window: () => window, element },
        load: () => element.dispatchEvent(new Event("load")),
      };
    };
    /** The limits the runtime opens its connection with */
    const limits = {
      slowMs: SLOW_LOAD_MS,
      timeoutMs: LOAD_TIMEOUT_MS,
      graceMs: HANDSHAKE_GRACE_MS,
    };
    const connectFor = (host: MessageHost) =>
      connectWith(host)(SLOW_LOAD_MS)(LOAD_TIMEOUT_MS)(HANDSHAKE_GRACE_MS);
    const quiet = () => {};
    /** The page's word that it arrived */
    const page = () => ({ type: RUNTIME_PAGE });
    const failureOf = (connected: Promise<MessagePort>) =>
      connected.then(
        () => undefined,
        (error: unknown) => error
      );

    afterEach(() => {
      vi.useRealTimers();
    });

    it("waits as long as the spec says: a notice at 15 s, up to 60 s, and 2 s for a handshake after the load", () => {
      expect(limits).toEqual({
        slowMs: 15_000,
        timeoutMs: 60_000,
        graceMs: 2_000,
      });
    });

    it("hands the port only to the frame's handshake, ignoring foreign window messages", async () => {
      const { host, deliver, isListening } = hostFor();
      const { window: frame, frame: sandbox } = frameFor();
      const foreign = frameWindowFor();
      const connected = connectFor(host)(quiet)(sandbox);

      deliver({ source: foreign, data: HANDSHAKE });
      deliver({ source: frame, data: { type: "sign", id: 1 } });
      expect(frame.postMessage).not.toHaveBeenCalled();
      expect(foreign.postMessage).not.toHaveBeenCalled();

      deliver({ source: frame, data: HANDSHAKE });
      const port = await connected;

      expect(port).toBeInstanceOf(MessagePort);
      expect(frame.postMessage).toHaveBeenCalledTimes(1);
      const [message, target, transfer] = frame.postMessage.mock.calls[0];
      expect(message).toEqual(HANDSHAKE);
      expect(target).toBe("*");
      expect(transfer).toHaveLength(1);
      // Nothing listens on `window` after the handshake
      expect(isListening()).toBe(false);
      port.close();
    });

    it("tells the user once past the notice, keeps waiting while the frame loads, and connects when it does", async () => {
      vi.useFakeTimers();
      const { host, deliver } = hostFor();
      const { window: frame, frame: sandbox, load } = frameFor();
      const onSlow = vi.fn();
      const connected = connectFor(host)(onSlow)(sandbox);

      vi.advanceTimersByTime(limits.slowMs - 1);
      expect(onSlow).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onSlow).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(20_000);
      deliver({ source: frame, data: HANDSHAKE });
      load();
      const port = await connected;
      expect(port).toBeInstanceOf(MessagePort);
      vi.advanceTimersByTime(limits.timeoutMs);
      expect(onSlow).toHaveBeenCalledTimes(1);
      port.close();
    });

    it("fails as a slow network when the frame has not loaded by the time limit", async () => {
      vi.useFakeTimers();
      const { host, isListening } = hostFor();
      const { frame: sandbox } = frameFor();
      const failed = failureOf(connectFor(host)(quiet)(sandbox));

      vi.advanceTimersByTime(limits.timeoutMs - 1);
      expect(isListening()).toBe(true);
      vi.advanceTimersByTime(1);

      const error = await failed;
      expect(error).toBeInstanceOf(RuntimeLoadError);
      expect(isSlowNetwork(error)).toBe(true);
      expect((error as Error).message).toBe(
        "The runtime did not load in 60 s. Check the network and run again."
      );
      expect(isListening()).toBe(false);
    });

    it("fails as a start failure when the page loaded but never sent the handshake", async () => {
      vi.useFakeTimers();
      const { host, deliver, isListening } = hostFor();
      const { window: frame, frame: sandbox, load } = frameFor();
      const onSlow = vi.fn();
      const failed = failureOf(connectFor(host)(onSlow)(sandbox));

      vi.advanceTimersByTime(3_000);
      deliver({ source: frame, data: page() });
      load();
      vi.advanceTimersByTime(limits.graceMs);

      const error = await failed;
      expect(error).toBeInstanceOf(RuntimeStartError);
      expect(isSlowNetwork(error)).toBe(false);
      expect((error as Error).message).toBe(
        "The runtime loaded but did not start. Reload the page and run again."
      );
      expect(onSlow).not.toHaveBeenCalled();
      expect(isListening()).toBe(false);
    });

    it("fails as a slow network when the frame loaded something other than the runtime page", async () => {
      vi.useFakeTimers();
      const { host, deliver } = hostFor();
      const { frame: sandbox, load } = frameFor();
      const foreign = frameWindowFor();
      const failed = failureOf(connectFor(host)(quiet)(sandbox));

      deliver({ source: foreign, data: page() });
      load();
      vi.advanceTimersByTime(limits.graceMs);

      const error = await failed;
      expect(error).toBeInstanceOf(RuntimeLoadError);
      expect((error as Error).message).toBe(
        "The runtime page did not load. Check the network and run again."
      );
    });

    it("leaves the decision to the grace once the frame loaded, past the time limit", async () => {
      vi.useFakeTimers();
      const { host, deliver } = hostFor();
      const { window: frame, frame: sandbox, load } = frameFor();
      const connected = connectFor(host)(quiet)(sandbox);

      vi.advanceTimersByTime(limits.timeoutMs - 1);
      deliver({ source: frame, data: page() });
      load();
      vi.advanceTimersByTime(limits.graceMs - 1);
      deliver({ source: frame, data: HANDSHAKE });

      const port = await connected;
      expect(port).toBeInstanceOf(MessagePort);
      port.close();
    });

    it("gives a handshake still on its way the grace after the frame's load", async () => {
      vi.useFakeTimers();
      const { host, deliver } = hostFor();
      const { window: frame, frame: sandbox, load } = frameFor();
      const connected = connectFor(host)(quiet)(sandbox);

      load();
      vi.advanceTimersByTime(limits.graceMs - 1);
      deliver({ source: frame, data: HANDSHAKE });

      const port = await connected;
      expect(port).toBeInstanceOf(MessagePort);
      port.close();
    });

    it("fails at once with the frame's own words when its startup throws", async () => {
      const { host, deliver, isListening } = hostFor();
      const { window: frame, frame: sandbox } = frameFor();
      const foreign = frameWindowFor();
      const failed = failureOf(connectFor(host)(quiet)(sandbox));

      deliver({
        source: foreign,
        data: { type: STARTUP_FAILED, kind: "error", message: "not ours" },
      });
      expect(isListening()).toBe(true);
      deliver({
        source: frame,
        data: {
          type: STARTUP_FAILED,
          kind: "error",
          message: "x is not a function",
        },
      });

      const error = await failed;
      expect(error).toBeInstanceOf(RuntimeStartError);
      expect((error as Error).message).toBe(
        "The runtime did not start: x is not a function. Reload the page and run again."
      );
      expect(isListening()).toBe(false);
    });

    it("fails as a slow network when one of the frame's scripts does not download", async () => {
      const { host, deliver } = hostFor();
      const { window: frame, frame: sandbox } = frameFor();
      const failed = failureOf(connectFor(host)(quiet)(sandbox));

      deliver({
        source: frame,
        data: {
          type: STARTUP_FAILED,
          kind: "load",
          message: "/static/js/sandbox.js",
        },
      });

      const error = await failed;
      expect(error).toBeInstanceOf(RuntimeLoadError);
      expect(isSlowNetwork(error)).toBe(true);
      expect((error as Error).message).toBe(
        "The runtime could not download /static/js/sandbox.js. Check the network and run again."
      );
    });

    it("keeps the startup reporter in runtime.html in step with the protocol", () => {
      const html = readFileSync(
        join(__dirname, "sandbox", "runtime.html"),
        "utf8"
      );
      expect(html).toContain(`type: "${STARTUP_FAILED}"`);
      expect(html).toContain(`type: "${RUNTIME_PAGE}"`);
      expect(html).toContain(`report("load"`);
      expect(html).toContain(`"error",`);
      // It stops listening at the page's answer to the handshake
      expect(html).toContain(`type === "${HANDSHAKE.type}"`);
      // The reporter runs before the entry's deferred scripts
      expect(html.indexOf(STARTUP_FAILED)).toBeLessThan(
        html.indexOf("<script defer")
      );
    });

    it("watchReloadsOf resolves at the frame's second load, never at its first", async () => {
      const frame = new EventTarget();
      const { reloaded, stop } = watchReloadsOf(frame);
      let isReloaded = false;
      void reloaded.then(() => {
        isReloaded = true;
      });

      frame.dispatchEvent(new Event("load"));
      await Promise.resolve();
      expect(isReloaded).toBe(false);

      frame.dispatchEvent(new Event("load"));
      await reloaded;
      expect(isReloaded).toBe(true);
      stop();
    });

    it("watchReloadsOf stops listening once stopped", async () => {
      const frame = new EventTarget();
      const removed = vi.spyOn(frame, "removeEventListener");
      const { stop } = watchReloadsOf(frame);
      stop();
      expect(removed).toHaveBeenCalledWith("load", expect.any(Function));
    });
  });
}
