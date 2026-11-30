import { render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { initLogger, memoryProvider, resetLogger } from "@/shared/lib/logger";
import { GithubImportError } from "@/utils/import-error";

// The `utils` barrel cannot load under jsdom; `Primary` needs only these.
// The boundary is the real one: what it keeps between views is under test.
vi.mock("../../../../utils", async () => {
  const { PgCommon } = await vi.importActual<
    typeof import("../../../../utils/common")
  >("../../../../utils/common");
  const { PgView } = await vi.importActual<
    typeof import("../../../../utils/view")
  >("../../../../utils/view");
  return { PgCommon, PgView };
});
vi.mock("../../../../hooks", async () => ({
  // The boundary's Refresh path runs a failed view's loader again with it
  useAsyncEffect: (
    await vi.importActual<typeof import("../../../../hooks/useAsyncEffect")>(
      "../../../../hooks/useAsyncEffect"
    )
  ).useAsyncEffect,
  useGetAndSetStatic: (
    await vi.importActual<
      typeof import("../../../../hooks/useGetAndSetStatic")
    >("../../../../hooks/useGetAndSetStatic")
  ).useGetAndSetStatic,
}));
vi.mock("../../../../components/Loading", () => ({
  SpinnerWithBg: ({ children }: { children: unknown }) => <>{children}</>,
}));
vi.mock("../../../../components/ErrorBoundary/Fallback", () => ({
  default: ({ error }: { error: Error }) => <p>{error.message}</p>,
}));
vi.mock("../../../../components/Icons", () => ({ Refresh: () => undefined }));

// The page's recovery would reload jsdom; what it decides is its own test's
const recover = vi.hoisted(() => vi.fn(() => ({ outcome: "reload" as const })));
vi.mock("@/shared/lib/stale-release", async (importOriginal) => {
  const { isChunkLoadError, isStaleChunkError, STALE_RELEASE_MESSAGE } =
    await importOriginal<typeof import("@/shared/lib/stale-release")>();
  return {
    isChunkLoadError,
    isStaleChunkError,
    STALE_RELEASE_MESSAGE,
    recoverFromStaleRelease: recover,
  };
});

const { PgView } = await import("../../../../utils");
const { default: Primary } = await import("./Primary");

beforeEach(() => initLogger({ providers: [memoryProvider()] }));
afterEach(() => resetLogger());

it("drops a failed route's error when the next route brings its view", async () => {
  render(<Primary />);
  void PgView.setMainPrimary(async () => {
    throw new Error("Seahorse example is gone");
  });
  expect(await screen.findByText("Seahorse example is gone")).toBeTruthy();

  void PgView.setMainPrimary(async () => <p>Hello Solana</p>);

  expect(await screen.findByText("Hello Solana")).toBeTruthy();
  expect(screen.queryByText("Seahorse example is gone")).toBeNull();
});

it.each([
  new GithubImportError("No program code found", "no-source"),
  new GithubImportError("GitHub did not answer", "network"),
])(
  "warns, without reporting, of a view whose link failed: %s",
  async (error) => {
    const logs = memoryProvider();
    initLogger({ providers: [logs] });
    render(<Primary />);

    void PgView.setMainPrimary(async () => {
      throw error;
    });

    expect(await screen.findByText(error.message)).toBeTruthy();
    // `PgView` outlives a test, so an earlier row's view, put back on this
    // mount, may log its own failure beside this one
    expect(logs.entries).toContainEqual(
      expect.objectContaining({
        level: "warn",
        context: { reason: error.reason, error: String(error) },
      })
    );
    expect(logs.entries.some((e) => e.report)).toBe(false);
  }
);

it("reports a view whose route broke", async () => {
  const logs = memoryProvider();
  initLogger({ providers: [logs] });
  render(<Primary />);

  void PgView.setMainPrimary(async () => {
    throw new Error("Seahorse example is gone");
  });

  expect(await screen.findByText("Seahorse example is gone")).toBeTruthy();
  expect(logs.entries.some((e) => e.report)).toBe(true);
});

it("reloads, without reporting, for a view whose chunk a deploy removed, and says a reload is due", async () => {
  const logs = memoryProvider();
  initLogger({ providers: [logs] });
  recover.mockClear();
  render(<Primary />);

  void PgView.setMainPrimary(async () => {
    throw Object.assign(new Error("Loading chunk 812 failed."), {
      name: "ChunkLoadError",
    });
  });

  expect(await screen.findByText(/a new version is out/)).toBeTruthy();
  expect(recover).toHaveBeenCalledOnce();
  expect(logs.entries).toContainEqual(
    expect.objectContaining({
      ns: "view:main-primary",
      level: "warn",
      report: false,
      context: expect.objectContaining({ outcome: "reload" }),
    })
  );
  // An earlier test's view, put back on this mount, may report its own failure
  expect(
    logs.entries.some(
      (e) =>
        e.report &&
        e.ns === "view:main-primary" &&
        String(e.error).includes("chunk 812")
    )
  ).toBe(false);
});

it("keeps a newer view over an older one that fails after it", async () => {
  render(<Primary />);
  let fail: ((e: Error) => void) | undefined;
  void PgView.setMainPrimary(
    async () =>
      new Promise<ReactElement>((_, reject) => {
        fail = reject;
      })
  );
  // The older view is loading in `Primary`, not still waiting for a mount,
  // where `setMainPrimary` would drop it itself
  await waitFor(() => expect(fail).toBeDefined());
  void PgView.setMainPrimary(async () => <p>Overtaking program</p>);
  expect(await screen.findByText("Overtaking program")).toBeTruthy();

  fail?.(new Error("Seahorse example is gone"));
  // The failure lands once `PgCommon.transition`'s 300 ms floor is past
  await new Promise((resolve) => setTimeout(resolve, 500));

  expect(screen.getByText("Overtaking program")).toBeTruthy();
  expect(screen.queryByText("Seahorse example is gone")).toBeNull();
});

it("leaves the page alone when an older view's chunk fails after a newer view", async () => {
  recover.mockClear();
  render(<Primary />);
  let fail: ((e: Error) => void) | undefined;
  void PgView.setMainPrimary(
    async () =>
      new Promise<ReactElement>((_, reject) => {
        fail = reject;
      })
  );
  await waitFor(() => expect(fail).toBeDefined());
  void PgView.setMainPrimary(async () => <p>Working program</p>);
  expect(await screen.findByText("Working program")).toBeTruthy();

  fail?.(
    Object.assign(new Error("Loading chunk 913 failed."), {
      name: "ChunkLoadError",
    })
  );
  await new Promise((resolve) => setTimeout(resolve, 500));

  expect(screen.getByText("Working program")).toBeTruthy();
  expect(recover).not.toHaveBeenCalled();
});

it("drops a failed route's error when the next route brings a plain view", async () => {
  render(<Primary />);
  void PgView.setMainPrimary(async () => {
    throw new Error("Seahorse example is gone");
  });
  expect(await screen.findByText("Seahorse example is gone")).toBeTruthy();

  void PgView.setMainPrimary(() => <p>Home</p>);

  expect(await screen.findByText("Home")).toBeTruthy();
  expect(screen.queryByText("Seahorse example is gone")).toBeNull();
});

it("keeps a newer view over an older one that loads after it", async () => {
  render(<Primary />);
  let load: ((el: ReactElement) => void) | undefined;
  void PgView.setMainPrimary(
    async () =>
      new Promise<ReactElement>((resolve) => {
        load = resolve;
      })
  );
  await waitFor(() => expect(load).toBeDefined());
  void PgView.setMainPrimary(async () => <p>Newer program</p>);
  expect(await screen.findByText("Newer program")).toBeTruthy();

  load?.(<p>Older program</p>);
  // The older view lands once `PgCommon.transition`'s 300 ms floor is past
  await new Promise((resolve) => setTimeout(resolve, 500));

  expect(screen.getByText("Newer program")).toBeTruthy();
  expect(screen.queryByText("Older program")).toBeNull();
});

it("keeps a working view mounted when the same view is set again", async () => {
  const mounted = vi.fn();
  const unmounted = vi.fn();
  const Editor = () => {
    useEffect(() => {
      mounted();
      return unmounted;
    }, []);
    return <p>Editor</p>;
  };
  render(<Primary />);
  void PgView.setMainPrimary(<Editor />);
  expect(await screen.findByText("Editor")).toBeTruthy();

  // A route run again, as Home's path and the work's are
  void PgView.setMainPrimary(<Editor />);
  await new Promise((resolve) => setTimeout(resolve, 500));

  expect(screen.getByText("Editor")).toBeTruthy();
  expect(unmounted).not.toHaveBeenCalled();
  expect(mounted).toHaveBeenCalledTimes(1);
});
