import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import type { PopupReceipt } from "../lib/popup-channel";
import { PgSession } from "./session";

/** Sign-in starts (or is refused); the session read afterwards finds `user` */
const startsSignIn = (ok = true, user: { id: string } | null = { id: "u1" }) =>
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async (input) =>
      ({
        ok,
        json: async () =>
          input === "/api/auth/get-session"
            ? { user }
            : { url: "https://github.com/login/oauth/x" },
      } as Response)
  );

/** Sign-in starts, and its first `count` session reads time out */
const readsTimeOut = (count: number) => {
  const read = vi.fn(async () => {
    if (read.mock.calls.length <= count) {
      throw new DOMException("signal timed out", "TimeoutError");
    }
    return { user: { id: "u1" } };
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const body =
      input === "/api/auth/get-session"
        ? await read()
        : { url: "https://github.com/login/oauth/x" };
    return { ok: true, json: async () => body } as Response;
  });
  return read;
};

const popupAnswers = (receipt: PopupReceipt | undefined) =>
  PgSession.setOpenChannel(
    () => receipt && { receive: async () => receipt, cancel: () => {} }
  );

let sent: ReturnType<typeof memoryProvider>;

beforeEach(() => {
  sent = memoryProvider();
  initTelemetry({ providers: [sent] });
});

afterEach(() => {
  PgSession.reset();
  resetTelemetry();
  resetLogger();
});

const names = () => sent.events.map((event) => event.name);

describe("auth telemetry", () => {
  it("should track a start and a success for a completed sign-in", async () => {
    startsSignIn();
    popupAnswers({ delivered: true, data: {} });

    await PgSession.signIn();

    expect(names()).toEqual(["auth_sign_in_started", "auth_signed_in"]);
  });

  it.each([
    [
      "request-failed",
      "the server refuses to start",
      () => startsSignIn(false),
    ],
    [
      "request-failed",
      "the request does not reach the server",
      () =>
        vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline")),
    ],
    [
      "request-failed",
      "the answer is not JSON",
      () =>
        vi.spyOn(globalThis, "fetch").mockResolvedValue({
          ok: true,
          json: async () => {
            throw new SyntaxError("Unexpected token <");
          },
        } as unknown as Response),
    ],
    [
      "request-failed",
      "the session cannot be read after the popup",
      () => {
        startsSignIn(true, null);
        popupAnswers({ delivered: true, data: {} });
      },
    ],
    [
      "popup-blocked",
      "the popup is blocked",
      () => {
        startsSignIn();
        popupAnswers(undefined);
      },
    ],
    [
      "cancelled",
      "the user closes the popup",
      () => {
        startsSignIn();
        popupAnswers({ delivered: false, reason: "cancelled" });
      },
    ],
    [
      "expired",
      "the popup never answers",
      () => {
        startsSignIn();
        popupAnswers({ delivered: false, reason: "expired" });
      },
    ],
  ])("should track failure reason %s when %s", async (reason, _, arrange) => {
    arrange();

    await expect(PgSession.signIn()).rejects.toThrow();

    expect(sent.events).toEqual([
      { name: "auth_sign_in_started", params: {} },
      { name: "auth_sign_in_failed", params: { reason } },
    ]);
  });

  describe("client-v2-auth: The session read after the popup times out once", () => {
    it("signs the user in on the next read, on a page that had read nobody", async () => {
      initLogger({ providers: [logMemory()] });
      popupAnswers({ delivered: true, data: {} });
      // The page's own read has answered, which `readState` keeps saying
      await PgSession.refreshWith(undefined);
      readsTimeOut(1);

      await PgSession.signIn();

      expect(PgSession.get()?.id).toBe("u1");
      expect(names()).toEqual([
        "auth_sign_in_started",
        "auth_session_read_timed_out",
        "auth_signed_in",
      ]);
    });
  });

  it("should finish the sign-in when the first read after the popup answers a 500", async () => {
    initLogger({ providers: [logMemory()] });
    popupAnswers({ delivered: true, data: {} });
    readsTimeOut(0);
    vi.mocked(globalThis.fetch)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ url: "https://github.com/login/oauth/x" }),
      } as Response)
      .mockResolvedValueOnce({ ok: false, status: 500 } as Response);

    await PgSession.signIn();

    expect(PgSession.get()?.id).toBe("u1");
  });

  it("should read once more after the popup, not again and again", async () => {
    initLogger({ providers: [logMemory()] });
    popupAnswers({ delivered: true, data: {} });
    const reads = readsTimeOut(Infinity);

    await expect(PgSession.signIn()).rejects.toThrow("Sign-in did not finish.");

    expect(reads).toHaveBeenCalledTimes(2);
  });

  it("should not read again when the read after the popup answered nobody", async () => {
    const request = vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input) =>
        ({
          ok: true,
          json: async () =>
            input === "/api/auth/get-session" ? {} : { url: "https://x/" },
        } as Response)
    );
    popupAnswers({ delivered: true, data: {} });

    await expect(PgSession.signIn()).rejects.toThrow();

    const reads = request.mock.calls.filter(
      ([input]) => input === "/api/auth/get-session"
    );
    expect(reads).toHaveLength(1);
  });

  describe("client-v2-auth: A session read times out on load", () => {
    it("counts and warns, and leaves the user as they were", async () => {
      const logs = logMemory();
      initLogger({ providers: [logs] });
      vi.spyOn(globalThis, "fetch").mockRejectedValue(
        new DOMException("signal timed out", "TimeoutError")
      );

      await PgSession.refresh();

      expect(names()).toEqual(["auth_session_read_timed_out"]);
      expect(logs.entries).toEqual([
        expect.objectContaining({ level: "warn", report: false }),
      ]);
      expect(PgSession.get()).toBeUndefined();
    });
  });

  it("should count an abort once the limit has fired as a timed-out read", async () => {
    initLogger({ providers: [logMemory()] });
    const limit = new AbortController();
    // Some engines drop the signal's reason and reject with a bare abort
    limit.abort();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new DOMException("aborted", "AbortError")
    );

    await PgSession.refresh();

    expect(names()).toEqual(["auth_session_read_timed_out"]);
  });

  it.each([
    ["a dropped connection", new TypeError("Failed to fetch")],
    ["a page left", new DOMException("aborted", "AbortError")],
  ])("should not count %s as a timed-out read", async (_, error) => {
    initLogger({ providers: [logMemory()] });
    vi.spyOn(globalThis, "fetch").mockRejectedValue(error);

    await PgSession.refresh();

    expect(names()).toEqual([]);
  });

  it("should track a session expired once, however many reads follow", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({}),
    } as Response);
    await PgSession.refreshWith({
      id: "u1",
      name: undefined,
      image: undefined,
      login: undefined,
    });

    await PgSession.refresh();
    await PgSession.refresh();

    expect(names()).toEqual(["auth_session_expired"]);
  });

  it("should track a sign-out the server accepted", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response);

    await PgSession.signOut();

    expect(names()).toEqual(["auth_signed_out"]);
  });

  it.each([
    [
      "is refused",
      () =>
        vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValue({ ok: false, status: 500 } as Response),
    ],
    [
      "fails on the network",
      () =>
        vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline")),
    ],
  ])("should not track a sign-out when the request %s", async (_, arrange) => {
    arrange();

    await expect(PgSession.signOut()).rejects.toThrow();

    expect(names()).toEqual([]);
  });

  it("should track an account deletion the server accepted, and no sign-out", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ githubRevoked: true }),
    } as Response);

    await PgSession.deleteAccount();

    expect(names()).toEqual(["auth_account_deleted"]);
  });

  it.each([
    [
      "is refused",
      () =>
        vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValue({ ok: false, status: 500 } as Response),
    ],
    [
      "answers 401",
      () =>
        vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValue({ ok: false, status: 401 } as Response),
    ],
    [
      "times out",
      () =>
        vi
          .spyOn(globalThis, "fetch")
          .mockRejectedValue(
            new DOMException("signal timed out", "TimeoutError")
          ),
    ],
    [
      "fails on the network",
      () =>
        vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline")),
    ],
  ])(
    "should not track an account deletion when the request %s",
    async (_, arrange) => {
      arrange();

      await expect(PgSession.deleteAccount()).rejects.toThrow();

      expect(names()).toEqual([]);
    }
  );

  it("should report a failed flush before sign-out", async () => {
    const logged = logMemory();
    initLogger({ providers: [logged] });
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response);
    const failure = new Error("push rejected");
    PgSession.setOnSignOut(async () => {
      throw failure;
    });

    await PgSession.signOut();

    expect(logged.entries).toEqual([
      expect.objectContaining({
        ns: "auth:session",
        level: "error",
        error: failure,
        report: true,
      }),
    ]);
    expect(names()).toEqual(["auth_signed_out"]);
  });
});
