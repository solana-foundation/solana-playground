import type { MockInstance } from "vitest";

import { PgSession } from "../../features/auth";
import { PgAccountList } from "../../features/persistence/model/account-list";
import {
  clearFailures,
  getFailures,
} from "../../features/persistence/model/diagnostics";
import * as restore from "../../features/persistence/model/project-restore";
import { PgProjectSync } from "../../features/persistence/model/project-sync";
import * as snapshot from "../../features/persistence/model/snapshot";
import { PgSyncBase } from "../../features/persistence/model/sync-base";
import { PgSyncClaim } from "../../features/persistence/model/sync-claim";
import { PgSyncMark } from "../../features/persistence/model/sync-mark";
import { PgThreadIndex } from "../../features/persistence/model/thread-index";
import { PgCommon } from "../../utils/common";
import { PgExplorer } from "../../utils/explorer/explorer";
import { PgFs } from "../../utils/explorer/fs";
import type { CreatedWorkspace } from "../../utils/explorer/types";
import { PgWorkspace } from "../../utils/explorer/workspace";
import type { Disposable } from "../../utils/types";
import { projectSync } from "./project-sync";

/**
 * What this effect subscribes to is the whole of its job.
 *
 * It was subscribed to file changes alone, so a project reached the server
 * only by being typed in: opening one, or signing in with one already open,
 * left it on this device however long you looked at it. That is not visible in
 * a test of `PgProjectSync`, which was correct throughout -- nothing called it.
 *
 * The visibility half is the other side of the same coin. A tab that has been
 * in the background holds a stale in-memory copy of the current workspace, and
 * anything that nudges it uploads that copy over whatever has happened since.
 */

const dispatch = (event: string) =>
  PgCommon.createAndDispatchCustomEvent(event);

const setVisibility = (state: "visible" | "hidden") => {
  Object.defineProperty(document, "visibilityState", {
    value: state,
    configurable: true,
  });
  document.dispatchEvent(new Event("visibilitychange"));
};

describe("the project-sync effect", () => {
  let push: MockInstance;
  let effect: Disposable | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    effect = undefined;
    push = vi
      .spyOn(PgProjectSync, "pushCurrent")
      .mockResolvedValue("ok" as never);
    vi.spyOn(PgSyncMark, "markDirty").mockResolvedValue(undefined);
    vi.spyOn(PgSyncMark, "projectIds").mockResolvedValue([]);
    vi.spyOn(PgExplorer, "currentWorkspaceId", "get").mockReturnValue(
      "p1" as never
    );
    vi.spyOn(PgExplorer, "currentWorkspaceName", "get").mockReturnValue(
      "one" as never
    );
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
  });

  afterEach(() => {
    // Disposed here rather than at the end of each test: an assertion that
    // fails before its own `dispose()` leaves the effect subscribed, and the
    // next test sees its pushes
    effect?.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("still uploads on an edit", () => {
    effect = projectSync();

    dispatch(PgExplorer.events.ON_DID_SAVE_FILE);
    vi.advanceTimersByTime(3000);

    expect(push).toHaveBeenCalled();
  });

  it("claims a workspace the user creates, not one sync imports", () => {
    // A tutorial started here has the id another account's copy had; the
    // claim is what lets its pushes go up. An import gets a mark from sync.
    const claim = vi.spyOn(PgSyncClaim, "claim").mockResolvedValue(undefined);
    effect = projectSync();

    PgCommon.createAndDispatchCustomEvent<CreatedWorkspace>(
      PgExplorer.events.ON_DID_CREATE_WORKSPACE,
      { id: "tut:hello", imported: false }
    );
    PgCommon.createAndDispatchCustomEvent<CreatedWorkspace>(
      PgExplorer.events.ON_DID_CREATE_WORKSPACE,
      { id: "p9", imported: true }
    );

    expect(claim.mock.calls).toEqual([["tut:hello"]]);
  });

  it("takes the notice about another account's copy down once its id is made anew", () => {
    // The user deleted that copy, and starts the tutorial or gets their own
    vi.spyOn(PgSyncClaim, "claim").mockResolvedValue(undefined);
    PgProjectSync.disown("tut:hello", "not-uploaded");
    effect = projectSync();

    PgCommon.createAndDispatchCustomEvent<CreatedWorkspace>(
      PgExplorer.events.ON_DID_CREATE_WORKSPACE,
      { id: "tut:hello", imported: true }
    );

    expect(PgProjectSync.conflictFor("tut:hello")).toBeNull();
  });

  it("collapses a burst of edits into one upload", () => {
    effect = projectSync();

    dispatch(PgExplorer.events.ON_DID_SAVE_FILE);
    dispatch(PgExplorer.events.ON_DID_SAVE_FILE);
    dispatch(PgExplorer.events.ON_DID_SAVE_FILE);
    vi.advanceTimersByTime(3000);

    expect(push).toHaveBeenCalledTimes(1);
  });

  it("flushes a pending edit when the user leaves the project", () => {
    // Otherwise the debounce is simply cancelled by the switch and the edit
    // waits for the next reconcile to notice it
    effect = projectSync();

    dispatch(PgExplorer.events.ON_DID_SAVE_FILE);
    dispatch(PgExplorer.events.ON_DID_SWITCH_WORKSPACE);

    expect(push).toHaveBeenCalledTimes(1);

    // ...and does not then blind-push the incoming project on a timer. What
    // the incoming project needs is a reconcile, which may well mean pulling
    // rather than pushing -- covered in "opening a project" below.
    vi.advanceTimersByTime(3000);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("uploads tutorial progress and the program keypair", () => {
    // These three files are written straight to `PgFs` by `PgTutorial` and
    // `PgProgramInfo`, not through `saveFileToState`, so none of the explorer
    // events fires for them. They are also exactly the files the snapshot
    // deliberately carries -- so the only files sync exists to move were the
    // only ones nothing ever scheduled an upload for, and a tutorial's page
    // number reached the server only if some unrelated edit happened later.
    effect = projectSync();

    for (const path of [
      "/Hello Solana/.tutorial.json",
      "/Hello Solana/.workspace/tutorial-storage.json",
      "/Hello Solana/.workspace/program-info.json",
    ]) {
      PgCommon.createAndDispatchCustomEvent(PgFs.events.ON_DID_WRITE_FILE, {
        path,
        data: "",
      });
    }
    vi.advanceTimersByTime(3000);

    expect(push).toHaveBeenCalledTimes(1);
  });

  it("ignores a direct write of anything that is not synced", () => {
    // `saveMeta` rewrites the tab state constantly, and the snapshot filters
    // it out on purpose -- scheduling for it would be pure churn
    effect = projectSync();

    PgCommon.createAndDispatchCustomEvent(PgFs.events.ON_DID_WRITE_FILE, {
      path: "/Hello Solana/.workspace/metadata.json",
      data: "[]",
    });
    vi.advanceTimersByTime(3000);

    expect(push).not.toHaveBeenCalled();
  });

  it("flags and reconciles a project renamed from the switcher, not the open one", async () => {
    // A rename of a workspace the user is not in: its row has not moved and
    // its mark is clean, so without the flag reconcile's cheap path skips it
    // and the new name never reaches the account
    const pass = vi.spyOn(restore, "reconcile").mockResolvedValue({
      imported: [],
      replaced: [],
      removed: [],
      pushed: [],
      conflicts: [],
      latest: null,
    });
    effect = projectSync();

    PgCommon.createAndDispatchCustomEvent(
      PgExplorer.events.ON_DID_RENAME_WORKSPACE,
      { id: "p2" }
    );
    for (let i = 0; i < 5; i++) await Promise.resolve();

    expect(PgSyncMark.markDirty).toHaveBeenCalledWith("p2");
    expect(PgSyncMark.markDirty).not.toHaveBeenCalledWith("p1");
    expect(pass).toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("flags a project renamed beside a link without starting a pass", async () => {
    // A link's view lists nothing in memory, so a pass would take every
    // account project for a new one; the mark carries the name instead
    vi.spyOn(PgExplorer, "isTemporary", "get").mockReturnValue(true);
    const pass = vi.spyOn(restore, "reconcile");
    effect = projectSync();

    PgCommon.createAndDispatchCustomEvent(
      PgExplorer.events.ON_DID_RENAME_WORKSPACE,
      { id: "p2" }
    );
    for (let i = 0; i < 5; i++) await Promise.resolve();

    expect(PgSyncMark.markDirty).toHaveBeenCalledWith("p2");
    expect(pass).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("treats a rename of the open project as an edit", () => {
    effect = projectSync();

    dispatch(PgExplorer.events.ON_DID_RENAME_WORKSPACE);

    expect(PgSyncMark.markDirty).toHaveBeenCalledWith("p1");
    vi.advanceTimersByTime(3000);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("flags an edit again once the session has changed", async () => {
    // The mark may have been written clean by a sign-in's reconcile, or the
    // first flag may have found nobody to write it for
    const user = { id: "u1", name: "t", image: undefined, login: "t" };
    effect = projectSync();
    dispatch(PgExplorer.events.ON_DID_SAVE_FILE);
    dispatch(PgExplorer.events.ON_DID_SAVE_FILE);
    expect(PgSyncMark.markDirty).toHaveBeenCalledTimes(1);

    await PgSession.refreshWith(user);
    dispatch(PgExplorer.events.ON_DID_SAVE_FILE);

    expect(PgSyncMark.markDirty).toHaveBeenCalledTimes(2);
    PgSession.reset();
  });

  it("records an edit before attempting to upload it", () => {
    // Written first, so a tab closed or crashed between the keystroke and the
    // request still reads as having unsaved work on the next load
    effect = projectSync();

    dispatch(PgExplorer.events.ON_DID_SAVE_FILE);

    expect(PgSyncMark.markDirty).toHaveBeenCalledWith("p1");
    expect(push).not.toHaveBeenCalled();
  });

  it("remembers the files a project opened with, so an edit has a base", async () => {
    vi.spyOn(snapshot, "snapshotOf").mockResolvedValue({
      files: { "src/lib.rs": "opened with" },
    } as never);
    const track = vi.spyOn(PgSyncBase, "track");
    vi.spyOn(restore, "reconcile").mockResolvedValue({
      imported: [],
      replaced: [],
      removed: [],
      pushed: [],
      conflicts: [],
      latest: null,
    });
    effect = projectSync();

    dispatch(PgExplorer.events.ON_DID_SWITCH_WORKSPACE);
    // Three turns of the microtask queue: `snapshotOf` and the async
    // wrapper around it, then `track`. Awaited one by one so the count is
    // on the page; `vi.advanceTimersByTimeAsync(0)` would drain them too.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(track).toHaveBeenCalledWith("p1", { "src/lib.rs": "opened with" });
  });

  it("remembers the files of the project already open when it starts", async () => {
    vi.spyOn(snapshot, "snapshotOf").mockResolvedValue({
      files: { "src/lib.rs": "opened with" },
    } as never);
    // A fresh page: nothing held yet
    PgSyncBase.reset();
    const track = vi.spyOn(PgSyncBase, "track");

    // Mounted after the page load's switch has fired: `<Effects />` is
    // delayed, so no switch event reaches it for the project on screen
    effect = projectSync();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(track).toHaveBeenCalledWith("p1", { "src/lib.rs": "opened with" });
  });

  it("keeps a shadow an upload took before its own read landed", async () => {
    vi.spyOn(snapshot, "snapshotOf").mockResolvedValue({
      files: { "src/lib.rs": "edited since" },
    } as never);
    PgSyncBase.track("p1", { "src/lib.rs": "agreed" });
    const track = vi.spyOn(PgSyncBase, "track");

    effect = projectSync();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(track).not.toHaveBeenCalled();
  });
});

describe("an upload the network did not carry", () => {
  /** The explorer now has `id` open */
  const opened = (id: string) =>
    vi
      .spyOn(PgExplorer, "currentWorkspaceId", "get")
      .mockReturnValue(id as never);

  let push: MockInstance;
  let effect: Disposable | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    effect = undefined;
    push = vi.spyOn(PgProjectSync, "pushCurrent");
    vi.spyOn(PgSyncMark, "markDirty").mockResolvedValue(undefined);
    vi.spyOn(PgSyncMark, "projectIds").mockResolvedValue([]);
    vi.spyOn(PgExplorer, "currentWorkspaceId", "get").mockReturnValue(
      "p1" as never
    );
    vi.spyOn(PgExplorer, "currentWorkspaceName", "get").mockReturnValue(
      "one" as never
    );
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
  });

  afterEach(() => {
    effect?.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** An edit, then its debounced upload, settled */
  const editAndUpload = async () => {
    dispatch(PgExplorer.events.ON_DID_SAVE_FILE);
    await vi.advanceTimersByTimeAsync(3000);
  };

  // Titled as the spec scenario it checks: the scenario-coverage check
  // (`yarn gates:check`) finds its test by that title
  it("client-v2-account: A timed-out upload lands on its own", async () => {
    push.mockResolvedValueOnce("unsent").mockResolvedValue("ok");
    effect = projectSync();

    await editAndUpload();
    expect(push).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5000);
    expect(push).toHaveBeenCalledTimes(2);

    // Landed: nothing more to try
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(push).toHaveBeenCalledTimes(2);
  });

  it("waits longer after each attempt that also fails", async () => {
    push.mockResolvedValue("unsent");
    effect = projectSync();

    await editAndUpload();
    await vi.advanceTimersByTimeAsync(5000);
    expect(push).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(push).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(push).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(push).toHaveBeenCalledTimes(4);
    // Capped: a phone left offline is asked every two minutes, no faster and
    // no slower
    await vi.advanceTimersByTimeAsync(120_000);
    expect(push).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(push).toHaveBeenCalledTimes(6);
  });

  it("is tried at once when the connection comes back", async () => {
    push.mockResolvedValueOnce("unsent").mockResolvedValue("ok");
    effect = projectSync();

    await editAndUpload();
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);

    expect(push).toHaveBeenCalledTimes(2);
  });

  it("does not try on coming back online when nothing is owed", async () => {
    push.mockResolvedValue("ok");
    effect = projectSync();

    await editAndUpload();
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(push).toHaveBeenCalledTimes(1);
  });

  it("starts the wait over on a new edit, which is an upload of its own", async () => {
    push.mockResolvedValue("unsent");
    effect = projectSync();

    await editAndUpload();
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(push).toHaveBeenCalledTimes(3);

    push.mockResolvedValue("ok");
    await editAndUpload();
    expect(push).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(push).toHaveBeenCalledTimes(4);
  });

  it("is not tried by a tab in the background", async () => {
    push.mockResolvedValue("unsent");
    effect = projectSync();

    await editAndUpload();
    setVisibility("hidden");
    const flushed = push.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(push).toHaveBeenCalledTimes(flushed);
  });

  it("is tried again when the tab comes back to the front", async () => {
    // The pass a refocus starts holds pushes; the retry waits behind it
    const pass = vi.spyOn(restore, "reconcile").mockResolvedValue({} as never);
    // Still no connection when the tab is hidden, and the flush fails too
    push.mockResolvedValue("unsent");
    effect = projectSync();

    await editAndUpload();
    setVisibility("hidden");
    // The flush on hiding is its own upload; nothing after it
    const flushed = push.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(push).toHaveBeenCalledTimes(flushed);

    push.mockResolvedValue("ok");
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);

    expect(pass).toHaveBeenCalled();
    expect(push).toHaveBeenCalledTimes(flushed + 1);
  });

  it("is not tried by a tab in the background when the connection comes back", async () => {
    push.mockResolvedValue("unsent");
    effect = projectSync();

    await editAndUpload();
    setVisibility("hidden");
    const flushed = push.mock.calls.length;
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(push).toHaveBeenCalledTimes(flushed);
  });

  it("is kept when sync re-opens the same project after a merge", async () => {
    vi.spyOn(restore, "reconcile").mockResolvedValue({} as never);
    push.mockResolvedValueOnce("unsent").mockResolvedValue("unsent");
    effect = projectSync();

    await editAndUpload();
    // `_catchUp` re-opens the project it merged into: a switch to itself
    dispatch(PgExplorer.events.ON_DID_SWITCH_WORKSPACE);
    const reopened = push.mock.calls.length;
    push.mockResolvedValue("ok");
    // The re-open's own upload failed too: the second wait, 15 s
    await vi.advanceTimersByTimeAsync(15_000);

    expect(push.mock.calls.length).toBeGreaterThan(reopened);
  });

  // Titled as the spec scenario it checks: the scenario-coverage check
  // (`yarn gates:check`) finds its test by that title
  it("client-v2-account: Leaving the project drops the retry", async () => {
    vi.spyOn(restore, "reconcile").mockResolvedValue({} as never);
    push.mockResolvedValue("unsent");
    effect = projectSync();

    await editAndUpload();
    opened("p2");
    dispatch(PgExplorer.events.ON_DID_SWITCH_WORKSPACE);
    // The flush on leaving is the project's last upload here
    const flushed = push.mock.calls.length;
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    // Nothing for the project opened since: the one left owes its upload to
    // reconcile, through its dirty mark
    expect(push).toHaveBeenCalledTimes(flushed);
  });

  it("is not taken up by the project opened while the upload was in flight", async () => {
    vi.spyOn(restore, "reconcile").mockResolvedValue({} as never);
    let answer: (result: string) => void = () => {};
    push.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve))
    );
    push.mockResolvedValue("ok");
    effect = projectSync();

    dispatch(PgExplorer.events.ON_DID_SAVE_FILE);
    await vi.advanceTimersByTimeAsync(3000);
    opened("p2");
    dispatch(PgExplorer.events.ON_DID_SWITCH_WORKSPACE);
    const flushed = push.mock.calls.length;
    answer("unsent");
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(push).toHaveBeenCalledTimes(flushed);
  });

  it("is not tried after the effect is gone, even by an upload still in flight", async () => {
    let answer: (result: string) => void = () => {};
    push.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve))
    );
    push.mockResolvedValue("unsent");
    effect = projectSync();

    dispatch(PgExplorer.events.ON_DID_SAVE_FILE);
    await vi.advanceTimersByTimeAsync(3000);
    effect.dispose();
    effect = undefined;
    answer("unsent");
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(push).toHaveBeenCalledTimes(1);
  });

  it("stops once a retry is declined, and owes nothing on coming back online", async () => {
    push.mockResolvedValueOnce("unsent").mockResolvedValue("skipped");
    effect = projectSync();

    await editAndUpload();
    await vi.advanceTimersByTimeAsync(5000);
    expect(push).toHaveBeenCalledTimes(2);

    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(push).toHaveBeenCalledTimes(2);
  });

  it("stops, and says so, when the upload throws before any request", async () => {
    push.mockResolvedValueOnce("unsent").mockRejectedValue(new Error("lock"));
    effect = projectSync();

    clearFailures();

    await editAndUpload();
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(push).toHaveBeenCalledTimes(2);
    expect(getFailures().map(({ what }) => what)).toEqual([
      "push current project",
    ]);
  });

  it("is not tried again for an upload sync declined on purpose", async () => {
    push.mockResolvedValue("skipped");
    effect = projectSync();

    await editAndUpload();
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(push).toHaveBeenCalledTimes(1);
  });
});

describe("a tab that is not in front", () => {
  let push: MockInstance;
  let effect: Disposable | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    effect = undefined;
    push = vi
      .spyOn(PgProjectSync, "pushCurrent")
      .mockResolvedValue("ok" as never);
    vi.spyOn(PgSyncMark, "markDirty").mockResolvedValue(undefined);
    vi.spyOn(PgSyncMark, "projectIds").mockResolvedValue([]);
    vi.spyOn(PgExplorer, "currentWorkspaceId", "get").mockReturnValue(
      "p1" as never
    );
    vi.spyOn(PgExplorer, "currentWorkspaceName", "get").mockReturnValue(
      "one" as never
    );
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
  });

  afterEach(() => {
    effect?.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("records the edit but does not upload it", () => {
    effect = projectSync();
    setVisibility("hidden");

    dispatch(PgExplorer.events.ON_DID_SAVE_FILE);
    vi.advanceTimersByTime(10000);

    expect(PgSyncMark.markDirty).toHaveBeenCalledWith("p1");
    expect(push).not.toHaveBeenCalled();
  });

  it("flushes what it had pending as it goes to the background", () => {
    // The document is still alive at this point, so an ordinary fetch
    // completes -- unlike the `beforeunload` flush this replaces, which
    // browsers cancel along with the page
    effect = projectSync();

    dispatch(PgExplorer.events.ON_DID_SAVE_FILE);
    setVisibility("hidden");

    expect(push).toHaveBeenCalledTimes(1);
  });

  it("reconciles before it is allowed to push again", async () => {
    const order: string[] = [];
    vi.spyOn(PgProjectSync, "holdPushes").mockImplementation(() =>
      order.push("hold")
    );
    vi.spyOn(PgProjectSync, "releasePushes").mockImplementation(() =>
      order.push("release")
    );
    vi.spyOn(restore, "reconcile").mockImplementation(async () => {
      order.push("reconcile");
      return {
        imported: [],
        replaced: [],
        removed: [],
        pushed: [],
        conflicts: [],
        latest: null,
      };
    });

    effect = projectSync();
    setVisibility("hidden");
    setVisibility("visible");
    await Promise.resolve();
    await Promise.resolve();

    expect(order).toEqual(["hold", "reconcile", "release"]);
  });
});

describe("opening a project", () => {
  let effect: Disposable | undefined;

  beforeEach(() => {
    effect = undefined;
    vi.spyOn(PgProjectSync, "pushCurrent").mockResolvedValue("ok" as never);
    vi.spyOn(PgSyncMark, "markDirty").mockResolvedValue(undefined);
    vi.spyOn(PgSyncMark, "projectIds").mockResolvedValue([]);
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
  });

  afterEach(() => {
    effect?.dispose();
    vi.restoreAllMocks();
  });

  it("reconciles it, so the project is pulled and not just its conversation", async () => {
    // Opening a project is the moment its files matter, and this effect was
    // subscribed to file changes alone -- so a project only ever reached the
    // server by being typed in, and one another device had moved on kept
    // showing its stale local copy until a reload or a tab refocus. The
    // conversation was the only half being pulled here.
    //
    // A reconcile rather than a push, because which direction the project
    // needs to move is exactly the question, and only the marks can answer it.
    const order: string[] = [];
    vi.spyOn(PgProjectSync, "holdPushes").mockImplementation(() =>
      order.push("hold")
    );
    vi.spyOn(PgProjectSync, "releasePushes").mockImplementation(() =>
      order.push("release")
    );
    vi.spyOn(restore, "reconcile").mockImplementation(async () => {
      order.push("reconcile");
      return {
        imported: [],
        replaced: [],
        removed: [],
        pushed: [],
        conflicts: [],
        latest: null,
      };
    });

    effect = projectSync();
    dispatch(PgExplorer.events.ON_DID_SWITCH_WORKSPACE);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(order).toEqual(["hold", "reconcile", "release"]);
  });

  it("does not re-enter when the reconcile itself re-opens the workspace", async () => {
    // Taking another device's copy re-opens the workspace whose files it just
    // replaced, and re-opening dispatches a switch. Unguarded, that switch
    // starts another reconcile, which adopts, which re-opens -- the two bounce
    // off each other for as long as the tab is open, and the project is
    // uploaded dozens of times a second.
    let reconciles = 0;
    vi.spyOn(PgProjectSync, "holdPushes").mockImplementation(() => {});
    vi.spyOn(PgProjectSync, "releasePushes").mockImplementation(() => {});
    vi.spyOn(restore, "reconcile").mockImplementation(async () => {
      reconciles++;
      // What `adopt` does to the current workspace
      dispatch(PgExplorer.events.ON_DID_SWITCH_WORKSPACE);
      return {
        imported: [],
        replaced: ["alpha"],
        removed: [],
        pushed: [],
        conflicts: [],
        latest: "alpha",
      };
    });

    effect = projectSync();
    dispatch(PgExplorer.events.ON_DID_SWITCH_WORKSPACE);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(reconciles).toBe(1);
  });
});

describe("deleting a workspace here", () => {
  let effect: Disposable | undefined;

  beforeEach(() => {
    effect = undefined;
    vi.spyOn(PgProjectSync, "pushCurrent").mockResolvedValue("ok" as never);
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
  });

  afterEach(() => {
    effect?.dispose();
    vi.restoreAllMocks();
    stored().delete(PgWorkspace.WORKSPACES_CONFIG_PATH);
  });

  const stored = () =>
    (PgFs as unknown as { __files: Map<string, string> }).__files;

  /** The list as the store holds it, which may be ahead of this tab's */
  const registered = (workspaces: Array<{ id: string; name: string }>) =>
    stored().set(
      PgWorkspace.WORKSPACES_CONFIG_PATH,
      JSON.stringify({ workspaces })
    );

  it("tombstones it on the server and drops its conversation", async () => {
    // `onDidDeleteWorkspace` carries no id, so the deleted project is found by
    // elimination: a mark whose id no longer resolves to a workspace
    vi.spyOn(PgSyncMark, "projectIds").mockResolvedValue([
      "tut:hello",
      "still-here",
    ]);
    vi.spyOn(PgSyncMark, "remove").mockResolvedValue(undefined);
    vi.spyOn(PgExplorer, "workspaceNameOf").mockImplementation((id: string) =>
      id === "still-here" ? "Still Here" : undefined
    );
    const remove = vi
      .spyOn(PgProjectSync, "remove")
      .mockResolvedValue(true as never);
    const forget = vi.spyOn(PgThreadIndex, "forget").mockResolvedValue(true);

    registered([{ id: "still-here", name: "Still Here" }]);

    effect = projectSync();
    dispatch(PgExplorer.events.ON_DID_DELETE_WORKSPACE);
    // A macrotask, not a handful of microtasks: the subscriber awaits the
    // mark listing and then three calls per orphaned project
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(remove).toHaveBeenCalledWith("tut:hello");
    expect(remove).not.toHaveBeenCalledWith("still-here");
    // A tutorial's id is derived from its name, so restarting one reuses the
    // id -- and without this the previous run's conversation comes back with
    // it. Through the index, by workspace id: storage is keyed by thread id,
    // so removing by the project's id removed nothing.
    expect(forget).toHaveBeenCalledWith("tut:hello");
    expect(forget).not.toHaveBeenCalledWith("still-here");
  });

  it("marks the account empty once deleting its last project here leaves none", async () => {
    vi.spyOn(PgSyncMark, "projectIds").mockResolvedValue(["last"]);
    vi.spyOn(PgSyncMark, "remove").mockResolvedValue(undefined);
    vi.spyOn(PgExplorer, "workspaceNameOf").mockReturnValue(undefined);
    vi.spyOn(PgExplorer, "allWorkspaceNames", "get").mockReturnValue([]);
    vi.spyOn(PgProjectSync, "remove").mockResolvedValue(true as never);
    vi.spyOn(PgThreadIndex, "forget").mockResolvedValue(true);
    registered([]);
    vi.spyOn(PgProjectSync, "list").mockResolvedValue([]);
    PgAccountList.listed(1);

    effect = projectSync();
    dispatch(PgExplorer.events.ON_DID_DELETE_WORKSPACE);
    await vi.waitFor(() => expect(PgAccountList.state).toBe("empty"));
    PgAccountList.forget();
  });

  it("keeps the account holding a project this browser never downloaded", async () => {
    vi.spyOn(PgSyncMark, "projectIds").mockResolvedValue(["last"]);
    vi.spyOn(PgSyncMark, "remove").mockResolvedValue(undefined);
    vi.spyOn(PgExplorer, "workspaceNameOf").mockReturnValue(undefined);
    vi.spyOn(PgExplorer, "allWorkspaceNames", "get").mockReturnValue([]);
    vi.spyOn(PgProjectSync, "remove").mockResolvedValue(true as never);
    vi.spyOn(PgThreadIndex, "forget").mockResolvedValue(true);
    const list = vi
      .spyOn(PgProjectSync, "list")
      .mockResolvedValue([{ id: "skipped" }] as never);
    registered([]);
    PgAccountList.listed(2);

    effect = projectSync();
    dispatch(PgExplorer.events.ON_DID_DELETE_WORKSPACE);
    await vi.waitFor(() => expect(list).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(PgAccountList.state).toBe("holds");
    PgAccountList.forget();
  });

  it("leaves an unread account list unread, whatever is deleted here", async () => {
    vi.spyOn(PgSyncMark, "projectIds").mockResolvedValue(["local-only"]);
    vi.spyOn(PgSyncMark, "remove").mockResolvedValue(undefined);
    vi.spyOn(PgExplorer, "workspaceNameOf").mockReturnValue(undefined);
    vi.spyOn(PgExplorer, "allWorkspaceNames", "get").mockReturnValue([]);
    vi.spyOn(PgProjectSync, "remove").mockResolvedValue(true as never);
    vi.spyOn(PgThreadIndex, "forget").mockResolvedValue(true);
    registered([]);
    PgAccountList.forget();

    effect = projectSync();
    dispatch(PgExplorer.events.ON_DID_DELETE_WORKSPACE);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(PgAccountList.state).toBe("unknown");
  });

  it("keeps the account's list as it was when the delete did not reach it", async () => {
    vi.spyOn(PgSyncMark, "projectIds").mockResolvedValue(["last"]);
    vi.spyOn(PgSyncMark, "remove").mockResolvedValue(undefined);
    vi.spyOn(PgExplorer, "workspaceNameOf").mockReturnValue(undefined);
    vi.spyOn(PgExplorer, "allWorkspaceNames", "get").mockReturnValue([]);
    vi.spyOn(PgProjectSync, "remove").mockResolvedValue(false as never);
    vi.spyOn(PgThreadIndex, "forget").mockResolvedValue(true);
    registered([]);
    PgAccountList.listed(1);

    effect = projectSync();
    dispatch(PgExplorer.events.ON_DID_DELETE_WORKSPACE);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(PgAccountList.state).toBe("holds");
    PgAccountList.forget();
  });

  it("settles nothing while a session has ended: no delete can reach the account", async () => {
    vi.spyOn(PgSession, "expiredUser", "get").mockReturnValue({
      id: "u1",
      name: "t",
      image: undefined,
      login: "t",
    });
    vi.spyOn(PgSyncMark, "projectIds").mockResolvedValue(["deleted-here"]);
    const markRemove = vi
      .spyOn(PgSyncMark, "remove")
      .mockResolvedValue(undefined);
    vi.spyOn(PgExplorer, "workspaceNameOf").mockReturnValue(undefined);
    const forget = vi.spyOn(PgThreadIndex, "forget").mockResolvedValue(true);
    registered([]);

    effect = projectSync();
    dispatch(PgExplorer.events.ON_DID_DELETE_WORKSPACE);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(markRemove).not.toHaveBeenCalled();
    expect(forget).not.toHaveBeenCalled();
  });

  it("leaves a project another tab created that this tab has not listed", async () => {
    // Synced from the neighbour, so it has a mark, which every tab shares --
    // and no name here until this tab re-reads the list
    vi.spyOn(PgSyncMark, "projectIds").mockResolvedValue([
      "deleted-here",
      "made-next-door",
    ]);
    vi.spyOn(PgSyncMark, "remove").mockResolvedValue(undefined);
    vi.spyOn(PgExplorer, "workspaceNameOf").mockReturnValue(undefined);
    const remove = vi
      .spyOn(PgProjectSync, "remove")
      .mockResolvedValue(true as never);
    const forget = vi.spyOn(PgThreadIndex, "forget").mockResolvedValue(true);
    registered([{ id: "made-next-door", name: "Next Door" }]);

    effect = projectSync();
    dispatch(PgExplorer.events.ON_DID_DELETE_WORKSPACE);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(remove).toHaveBeenCalledWith("deleted-here");
    expect(remove).not.toHaveBeenCalledWith("made-next-door");
    expect(forget).not.toHaveBeenCalledWith("made-next-door");
  });

  it("drops the claim of a workspace deleted before its first upload", async () => {
    // Claimed and never uploaded, so it has no mark for the loop over marks
    // to find; left behind, the claim would vouch for another account's
    // project that later turns up under the same id
    vi.spyOn(PgSyncMark, "projectIds").mockResolvedValue([]);
    vi.spyOn(PgSyncClaim, "projectIds").mockResolvedValue([
      "tut:gone",
      "tut:here",
      "made-next-door",
    ]);
    vi.spyOn(PgExplorer, "workspaceNameOf").mockImplementation((id: string) =>
      id === "tut:here" ? "Here" : undefined
    );
    const forget = vi.spyOn(PgSyncClaim, "forget").mockResolvedValue(undefined);
    registered([
      { id: "tut:here", name: "Here" },
      { id: "made-next-door", name: "Next Door" },
    ]);

    effect = projectSync();
    dispatch(PgExplorer.events.ON_DID_DELETE_WORKSPACE);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(forget.mock.calls).toEqual([["tut:gone"]]);
  });

  it("deletes nothing when the store cannot say what it lists", async () => {
    vi.spyOn(PgSyncMark, "projectIds").mockResolvedValue(["unknown"]);
    vi.spyOn(PgExplorer, "workspaceNameOf").mockReturnValue(undefined);
    const remove = vi
      .spyOn(PgProjectSync, "remove")
      .mockResolvedValue(true as never);
    stored().set(PgWorkspace.WORKSPACES_CONFIG_PATH, '{"workspaces":[');

    effect = projectSync();
    dispatch(PgExplorer.events.ON_DID_DELETE_WORKSPACE);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(remove).not.toHaveBeenCalled();
  });
});

describe("leaving a link's temporary view", () => {
  // A pass beside a link (`/open`, `/github/...`, `/gist/...`) stands down:
  // the explorer lists no workspace there (HOO-3014). Something has to ask
  // again once the view is gone, and a switch does not always happen.
  let effect: Disposable | undefined;
  let temporary: MockInstance;

  const settled = () => ({
    imported: [],
    replaced: [],
    removed: [],
    pushed: [],
    conflicts: [],
    latest: null,
  });
  const stoodDown = () =>
    Object.assign(settled(), { stoodDown: true as const });

  const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    effect = undefined;
    vi.spyOn(PgProjectSync, "pushCurrent").mockResolvedValue("ok" as never);
    vi.spyOn(PgProjectSync, "holdPushes").mockImplementation(() => {});
    vi.spyOn(PgProjectSync, "releasePushes").mockImplementation(() => {});
    vi.spyOn(PgSyncMark, "markDirty").mockResolvedValue(undefined);
    vi.spyOn(PgSyncMark, "projectIds").mockResolvedValue([]);
    temporary = vi.spyOn(PgExplorer, "isTemporary", "get");
    // Loaded, as after any init that left a view
    vi.spyOn(PgExplorer, "allWorkspaceNames", "get").mockReturnValue(["one"]);
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
  });

  afterEach(() => {
    effect?.dispose();
    vi.restoreAllMocks();
  });

  it("reconciles when the explorer re-initialises out of the view", async () => {
    // With no stored workspace, leaving the view fires only the init
    temporary.mockReturnValue(true);
    const pass = vi.spyOn(restore, "reconcile").mockResolvedValue(settled());
    effect = projectSync();

    temporary.mockReturnValue(false);
    dispatch(PgExplorer.events.ON_DID_INIT);
    await flushPromises();

    expect(pass).toHaveBeenCalledTimes(1);
  });

  it("reconciles once for a link entered and left without a reload", async () => {
    temporary.mockReturnValue(false);
    const pass = vi.spyOn(restore, "reconcile").mockResolvedValue(settled());
    effect = projectSync();

    temporary.mockReturnValue(true);
    dispatch(PgExplorer.events.ON_DID_INIT);
    temporary.mockReturnValue(false);
    dispatch(PgExplorer.events.ON_DID_INIT);
    await flushPromises();
    dispatch(PgExplorer.events.ON_DID_INIT);
    await flushPromises();

    expect(pass).toHaveBeenCalledTimes(1);
  });

  it("does not reconcile on an init that was not leaving a view", async () => {
    temporary.mockReturnValue(false);
    const pass = vi.spyOn(restore, "reconcile").mockResolvedValue(settled());
    effect = projectSync();

    dispatch(PgExplorer.events.ON_DID_INIT);
    // Opening another link: into a view, not out of one
    temporary.mockReturnValue(true);
    dispatch(PgExplorer.events.ON_DID_INIT);
    await flushPromises();

    expect(pass).not.toHaveBeenCalled();
  });

  it("does not read a later init as leaving, once the project list left the view", async () => {
    // Leaving from the project list switches; the switch's own pass covers it
    temporary.mockReturnValue(true);
    const pass = vi.spyOn(restore, "reconcile").mockResolvedValue(settled());
    effect = projectSync();

    temporary.mockReturnValue(false);
    dispatch(PgExplorer.events.ON_DID_SWITCH_WORKSPACE);
    await flushPromises();
    dispatch(PgExplorer.events.ON_DID_INIT);
    await flushPromises();

    expect(pass).toHaveBeenCalledTimes(1);
  });

  it("asks again when a pass stood down beside a view that is gone now", async () => {
    // The view closed while the pass ran, and the request that came with it
    // was dropped as re-entrant
    temporary.mockReturnValue(true);
    let calls = 0;
    const pass = vi.spyOn(restore, "reconcile").mockImplementation(async () => {
      calls++;
      if (calls === 1) {
        temporary.mockReturnValue(false);
        return stoodDown();
      }
      return settled();
    });
    effect = projectSync();

    dispatch(PgExplorer.events.ON_DID_SWITCH_WORKSPACE);
    await flushPromises();
    await flushPromises();

    expect(pass).toHaveBeenCalledTimes(2);
  });

  it("does not ask again while the view is still open", async () => {
    temporary.mockReturnValue(true);
    const pass = vi.spyOn(restore, "reconcile").mockResolvedValue(stoodDown());
    effect = projectSync();

    dispatch(PgExplorer.events.ON_DID_SWITCH_WORKSPACE);
    await flushPromises();
    await flushPromises();

    expect(pass).toHaveBeenCalledTimes(1);
  });
});
