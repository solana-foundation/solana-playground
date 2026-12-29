// TODO(ui-migration 1.4): a feature importing a feature; the code under test syncs only for a signed-in session
import { PgSession } from "@/features/auth";

import { PgExplorer } from "../../../utils/explorer/explorer";
import { PgFs } from "../../../utils/explorer/fs";
import { PgAccountList } from "./account-list";
import { clearFailures, getFailures } from "./diagnostics";
import {
  readProjectMarks,
  reconcile,
  releaseLocalProjects,
  releaseProjectsUnchangedSince,
} from "./project-restore";
import type { ServerProject } from "./project-sync";
import { PgProjectSync } from "./project-sync";
import type { Snapshot } from "./snapshot";
import { hashFiles } from "./snapshot";
import { PgSyncClaim } from "./sync-claim";
import { PgSyncClient } from "./sync-client";
import { PgSyncMark } from "./sync-mark";
import * as tabReload from "./tab-reload";
import { PgThreadIndex } from "./thread-index";

// `adopt` re-opens through `reloadCurrentFromDisk`, which switches and then
// drops Monaco's cached models -- and `monaco-editor` cannot load under
// jsdom, so every test in this file goes through this stand-in instead.
vi.mock("./editor-models", () => ({
  PgEditorModels: {
    valueOf: vi.fn(async () => null),
    drop: vi.fn(async () => {}),
    dropUnder: vi.fn(async () => {}),
    anyEditedUnder: vi.fn(async () => false),
  },
}));

const project = (
  id: string,
  name: string,
  updatedAt = "2026-01-01T00:00:00.000Z"
): ServerProject => ({ id, name, kind: "project", updatedAt });

const storedFiles = () =>
  (PgFs as unknown as { __files: Map<string, string> }).__files;

const signedIn = () =>
  PgSession.refreshWith({
    id: "u1",
    name: undefined,
    image: undefined,
    login: undefined,
  });

/** Pretend the explorer holds these workspaces, name -> id */
const withLocal = (local: Record<string, string>) => {
  vi.spyOn(PgExplorer, "allWorkspaceNames", "get").mockReturnValue(
    Object.keys(local)
  );
  vi.spyOn(PgExplorer, "workspaceIdOf").mockImplementation(
    (name: string) => local[name]
  );
  vi.spyOn(PgExplorer, "workspaceNameOf").mockImplementation((id: string) =>
    Object.keys(local).find((name) => local[name] === id)
  );
  // Nothing is "current", so every local snapshot is read off the store --
  // which is what reconcile does for the projects the user is not looking at
  vi.spyOn(PgExplorer, "currentWorkspaceName", "get").mockReturnValue(
    undefined
  );
};

/** Put a workspace's files where `buildSnapshotOf` will find them */
const withFiles = (name: string, files: Record<string, string>) => {
  for (const [path, content] of Object.entries(files)) {
    storedFiles().set(`/${name}/${path}`, content);
  }
};

const stubCreation = () => {
  const created: { name: string; id?: string }[] = [];
  vi.spyOn(PgExplorer, "importWorkspace").mockImplementation(
    async (name: string, opts: { id: string }) => {
      created.push({ name, id: opts.id });
    }
  );
  return created;
};

const serverHas = (
  projects: ServerProject[],
  snapshots: Record<string, Snapshot | null> = {}
) => {
  vi.spyOn(PgProjectSync, "list").mockResolvedValue(projects);
  // `read` rather than `fetch`, which is built on it: the merge reads through
  // it directly, to tell a row that is gone from a read that failed
  vi.spyOn(PgProjectSync, "read").mockImplementation(async (id: string) => {
    const found = projects.find((p) => p.id === id);
    if (!found) return "gone";
    return {
      id: found.id,
      name: found.name,
      kind: found.kind,
      updatedAt: found.updatedAt,
      // Not `{files: {}}`, which reconcile treats as unusable: the cases
      // that mean an empty row say so
      snapshot:
        id in snapshots ? snapshots[id] : { files: { "src/lib.rs": "" } },
    };
  });
};

/** Record that this device and the server agreed on `snapshot` at `updatedAt` */
const agreed = async (
  id: string,
  snapshot: Snapshot,
  updatedAt: string,
  name = "alpha"
) => {
  await PgSyncMark.write(id, {
    files: await hashFiles(snapshot),
    name,
    updatedAt,
    dirty: false,
  });
};

/**
 * The same, plus an edit made since -- which is what the effect records before
 * it attempts the upload, so this is the state a failed or interrupted push
 * leaves behind.
 */
const pending = async (
  id: string,
  snapshot: Snapshot,
  updatedAt: string,
  name = "alpha"
) => {
  await PgSyncMark.write(id, {
    files: await hashFiles(snapshot),
    name,
    updatedAt,
    dirty: true,
  });
};

describe("reconcile", () => {
  beforeEach(async () => {
    PgSession.reset();
    PgProjectSync.reset();
    storedFiles().clear();
    await signedIn();
    // The probe behind this reaches the network; the server's *answers* are
    // what these tests stub, one layer up
    vi.spyOn(PgProjectSync, "isAvailable").mockResolvedValue(true);
  });

  afterEach(() => vi.restoreAllMocks());

  it("matches on id, not name, so a local project sharing a name is left alone", async () => {
    withLocal({ alpha: "local-uuid" });
    withFiles("alpha", { "src/lib.rs": "local" });
    const created = stubCreation();
    vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
    serverHas([project("server-uuid", "alpha")]);

    const result = await reconcile();

    expect(result.imported).toEqual(["alpha imported"]);
    expect(created[0].id).toBe("server-uuid");
  });

  it("does not replace a local copy that has work the server never got", async () => {
    // This is the failure the whole design exists to prevent: the old version
    // replaced unconditionally, so a push that had failed -- offline, or a tab
    // closed mid-debounce -- was resolved on the next load by deleting the
    // work and writing the server's older copy over it.
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "an afternoon of work" });
    await agreed("p1", { files: { "src/lib.rs": "old" } }, "t1");
    const replace = vi
      .spyOn(PgExplorer, "replaceWorkspaceFiles")
      .mockResolvedValue(undefined as never);
    serverHas([project("p1", "alpha", "t2")], {
      p1: { files: { "src/lib.rs": "the other device" } },
    });

    const result = await reconcile();

    expect(replace).not.toHaveBeenCalled();
    expect(result.conflicts).toEqual([
      {
        projectId: "p1",
        kind: "divergent",
        paths: ["src/lib.rs"],
        files: [expect.objectContaining({ path: "src/lib.rs" })],
      },
    ]);
    expect(PgProjectSync.conflictFor("p1")).not.toBeNull();
  });

  it("takes the server's copy when this device has nothing pending", async () => {
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "old" });
    await agreed("p1", { files: { "src/lib.rs": "old" } }, "t1");
    const replace = vi
      .spyOn(PgExplorer, "replaceWorkspaceFiles")
      .mockResolvedValue(undefined as never);
    serverHas([project("p1", "alpha", "t2")], {
      p1: { files: { "src/lib.rs": "newer" } },
    });

    const result = await reconcile();

    expect(replace).toHaveBeenCalledWith("alpha", { "src/lib.rs": "newer" });
    expect(result.replaced).toEqual(["alpha"]);
    expect(result.conflicts).toEqual([]);
  });

  it("trusts the hash over the dirty flag, and does not ask about an untouched project", async () => {
    // `dirty` is a hint that saves reconcile from hashing every project; the
    // hash is the truth. Treating the flag as decisive made a project that had
    // merely been *opened* -- the switch event flags it on every load -- read
    // as having unsaved work, so taking the server's copy silently became
    // unreachable and any difference turned into a question.
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "exactly what was uploaded" });
    await pending(
      "p1",
      { files: { "src/lib.rs": "exactly what was uploaded" } },
      "t1"
    );
    const replace = vi
      .spyOn(PgExplorer, "replaceWorkspaceFiles")
      .mockResolvedValue(undefined as never);
    serverHas([project("p1", "alpha", "t2")], {
      p1: { files: { "src/lib.rs": "the other device" } },
    });

    const result = await reconcile();

    expect(result.conflicts).toEqual([]);
    expect(replace).toHaveBeenCalledWith("alpha", {
      "src/lib.rs": "the other device",
    });
  });

  it("does not call a regenerated workspace file this device's work", async () => {
    // `PgProgramInfo` rewrites the keypair file every time a workspace opens,
    // so a device that has just taken another's copy differs from the snapshot
    // it adopted within a second, through nothing anyone typed. Counting that
    // as local work meant the *second* exchange in an ordinary back-and-forth
    // -- they edit, I pick it up, they edit again -- was reported as a
    // divergence and the user was asked to choose.
    withLocal({ alpha: "p1" });
    withFiles("alpha", {
      "src/lib.rs": "theirs",
      ".workspace/program-info.json": '{"kp":"regenerated here"}',
    });
    await agreed(
      "p1",
      // What the server handed over: the same code, without the keypair file
      { files: { "src/lib.rs": "theirs" } },
      "t1"
    );
    const replace = vi
      .spyOn(PgExplorer, "replaceWorkspaceFiles")
      .mockResolvedValue(undefined as never);
    serverHas([project("p1", "alpha", "t2")], {
      p1: { files: { "src/lib.rs": "theirs, and then some" } },
    });

    const result = await reconcile();

    expect(result.conflicts).toEqual([]);
    expect(replace).toHaveBeenCalledWith("alpha", {
      "src/lib.rs": "theirs, and then some",
    });
  });

  it("pushes when this device is ahead and nothing else has written", async () => {
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "newer here" });
    await pending("p1", { files: { "src/lib.rs": "old" } }, "t1");
    const push = vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
    serverHas([project("p1", "alpha", "t1")]);

    const result = await reconcile();

    // `immediate` because reconcile runs inside the push gate it is the point
    // of -- waiting on it here would wait for itself. With the generation it
    // read the files at, so a merge started meanwhile stops it going up.
    expect(push).toHaveBeenCalledWith(
      "p1",
      { files: { "src/lib.rs": "newer here" } },
      "alpha",
      { immediate: true, generation: PgProjectSync.generationOf("p1") }
    );
    expect(result.pushed).toEqual(["alpha"]);
  });

  it("does nothing at all when neither side has moved", async () => {
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "same" });
    await agreed("p1", { files: { "src/lib.rs": "same" } }, "t1");
    const replace = vi
      .spyOn(PgExplorer, "replaceWorkspaceFiles")
      .mockResolvedValue(undefined as never);
    const push = vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
    serverHas([project("p1", "alpha", "t1")]);

    const result = await reconcile();

    expect(replace).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(result.conflicts).toEqual([]);
  });

  it("records the agreement instead of asking, when both copies are identical", async () => {
    // A tutorial's id is derived from its name, so a second browser mints the
    // same id locally and has no mark for it. Same bytes, no question to ask.
    withLocal({ alpha: "tut:hello" });
    withFiles("alpha", { "src/lib.rs": "same" });
    serverHas([project("tut:hello", "alpha", "t5")], {
      "tut:hello": { files: { "src/lib.rs": "same" } },
    });

    const result = await reconcile();

    expect(result.conflicts).toEqual([]);
    expect((await PgSyncMark.read("tut:hello"))?.updatedAt).toBe("t5");
  });

  it("uploads to a row a conversation created, rather than calling it a conflict", async () => {
    // `ensureConversation` inserts a parent `projects` row, so a project whose
    // assistant was used before its first upload already exists server-side
    // with no snapshot. There is nothing in it to lose.
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "mine" });
    const push = vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
    serverHas([project("p1", "p1", "t1")], { p1: null });

    const result = await reconcile();

    expect(result.conflicts).toEqual([]);
    expect(push).toHaveBeenCalledWith(
      "p1",
      { files: { "src/lib.rs": "mine" } },
      "alpha",
      { immediate: true }
    );
  });

  it("finishes a delete that happened on another device", async () => {
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "same" });
    await agreed("p1", { files: { "src/lib.rs": "same" } }, "t1");
    const remove = vi
      .spyOn(PgExplorer, "deleteWorkspace")
      .mockResolvedValue(undefined as never);
    const forget = vi.spyOn(PgThreadIndex, "forget").mockResolvedValue(true);
    serverHas([]);

    const result = await reconcile();

    expect(remove).toHaveBeenCalledWith("alpha");
    expect(result.removed).toEqual(["alpha"]);
    expect(await PgSyncMark.read("p1")).toBeNull();
    // The server dropped its conversation with it; this device's copy goes
    // too, or a tutorial started again here opens the old run's chat
    expect(forget).toHaveBeenCalledWith("p1");
  });

  it("touches nothing when the account could not be read", async () => {
    // Offline, an expired cookie, a 500. Reading that as "the account holds
    // nothing" deleted every clean synced project here -- and each delete
    // then tombstoned its row.
    withLocal({ alpha: "p1", beta: "p2", gamma: "local-only" });
    withFiles("alpha", { "src/lib.rs": "same" });
    withFiles("beta", { "src/lib.rs": "edited" });
    withFiles("gamma", { "src/lib.rs": "never synced" });
    await agreed("p1", { files: { "src/lib.rs": "same" } }, "t1");
    await pending("p2", { files: { "src/lib.rs": "old" } }, "t1", "beta");
    const remove = vi
      .spyOn(PgExplorer, "deleteWorkspace")
      .mockResolvedValue(undefined as never);
    const push = vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
    const tombstone = vi.spyOn(PgProjectSync, "remove");
    vi.spyOn(PgProjectSync, "list").mockResolvedValue(null);

    const result = await reconcile();

    expect(remove).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(tombstone).not.toHaveBeenCalled();
    expect(result).toEqual({
      imported: [],
      replaced: [],
      pushed: [],
      removed: [],
      conflicts: [],
      latest: null,
    });
    expect(await PgSyncMark.read("p1")).not.toBeNull();
  });

  describe("publishing what the account holds, for Home's first visit", () => {
    afterEach(() => PgAccountList.forget());

    it("marks an account with no projects empty", async () => {
      withLocal({});
      serverHas([]);
      await reconcile();
      expect(PgAccountList.state).toBe("empty");
    });

    it("marks an account with projects as holding them", async () => {
      withLocal({ alpha: "p1" });
      withFiles("alpha", { "src/lib.rs": "same" });
      await agreed("p1", { files: { "src/lib.rs": "same" } }, "t1");
      serverHas([project("p1", "alpha", "t1")]);
      await reconcile();
      expect(PgAccountList.state).toBe("holds");
    });

    it("leaves it unknown when the list could not be read", async () => {
      withLocal({});
      vi.spyOn(PgProjectSync, "list").mockResolvedValue(null);
      await reconcile();
      expect(PgAccountList.state).toBe("unknown");
    });
  });

  it("asks before finishing a delete over unsaved work", async () => {
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "work that never uploaded" });
    await pending("p1", { files: { "src/lib.rs": "old" } }, "t1");
    const remove = vi
      .spyOn(PgExplorer, "deleteWorkspace")
      .mockResolvedValue(undefined as never);
    const forget = vi.spyOn(PgThreadIndex, "forget");
    serverHas([]);

    const result = await reconcile();

    expect(remove).not.toHaveBeenCalled();
    expect(result.conflicts).toEqual([
      { projectId: "p1", kind: "deleted-elsewhere" },
    ]);
    // The conversation waits for the same answer: "keep as new" carries it
    expect(forget).not.toHaveBeenCalled();
  });

  it("forgets the conversation of a project gone from both sides", async () => {
    // Deleted here while signed out and elsewhere too: the mark and the
    // thread-index entry are all that is left, and the entry hands a
    // tutorial started again under the id the previous run's chat
    withLocal({});
    await agreed("p1", { files: { "src/lib.rs": "same" } }, "t1");
    const forget = vi.spyOn(PgThreadIndex, "forget").mockResolvedValue(true);
    serverHas([]);

    await reconcile();

    expect(await PgSyncMark.read("p1")).toBeNull();
    expect(forget).toHaveBeenCalledWith("p1");
  });

  it("does not hand over as new a project it holds an unreadable mark for", async () => {
    // The mark is not read as an agreement -- but it is still the record that
    // this device synced the project, and a project the server no longer lists
    // was deleted elsewhere, not never uploaded. A create-only upload of it
    // meets the tombstone.
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "work that never uploaded" });
    storedFiles().set(
      "/.config/sync/u1/p1.json",
      JSON.stringify({
        files: { "src/lib.rs": 1 },
        name: "alpha",
        updatedAt: "t1",
        dirty: false,
      })
    );
    const push = vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
    serverHas([]);

    const result = await reconcile();

    expect(push).not.toHaveBeenCalled();
    expect(result.conflicts).toEqual([
      { projectId: "p1", kind: "deleted-elsewhere" },
    ]);
  });

  it("hands over a project the account has never seen", async () => {
    // Previously this waited for the user to open the project, because only
    // the editor's own change handler pushed -- so a project made before
    // signing in and not touched since stayed on one device forever.
    withLocal({ alpha: "local-only" });
    withFiles("alpha", { "src/lib.rs": "never uploaded" });
    const push = vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
    serverHas([]);

    const result = await reconcile();

    expect(push).toHaveBeenCalledWith(
      "local-only",
      { files: { "src/lib.rs": "never uploaded" } },
      "alpha",
      { immediate: true }
    );
    expect(result.pushed).toEqual(["alpha"]);
  });

  it("does not hand another account's project to whoever is signed in now", async () => {
    // Workspaces are not account-scoped and survive sign-out, so the next
    // person to use this browser sees the previous one's projects. Uploading
    // them would copy one person's work into another's account.
    withLocal({ alpha: "theirs" });
    withFiles("alpha", { "src/lib.rs": "someone else's work" });
    await PgSyncMark.write("theirs", {
      files: { "src/lib.rs": "whatever" },
      name: "alpha",
      updatedAt: "t1",
      dirty: false,
    });
    await PgSession.refreshWith({
      id: "u2",
      name: undefined,
      image: undefined,
      login: undefined,
    });
    const push = vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
    serverHas([]);

    const result = await reconcile();

    expect(push).not.toHaveBeenCalled();
    expect(result.pushed).toEqual([]);
  });

  /** `tut:hello`, synced by `u1` and left on this browser, now opened by `u2` */
  const leftTutorial = async () => {
    withLocal({ alpha: "tut:hello" });
    withFiles("alpha", { "src/lib.rs": "u1's progress" });
    await PgSyncMark.write("tut:hello", {
      files: { "src/lib.rs": "whatever" },
      name: "alpha",
      updatedAt: "t1",
      dirty: false,
    });
    await PgSession.refreshWith({
      id: "u2",
      name: undefined,
      image: undefined,
      login: undefined,
    });
  };

  it("does not merge another account's tutorial into this account's copy", async () => {
    // A tutorial's id is the same in every account. The merge writes this
    // account's mark before its own upload, so the push's own check never saw
    // the project, and the previous user's files reached this account.
    await leftTutorial();
    const merge = vi.spyOn(PgProjectSync, "mergeWithServer");
    const push = vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
    serverHas([project("tut:hello", "alpha", "t9")]);

    const result = await reconcile();

    expect(merge).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(result.conflicts).toEqual([]);
  });

  it("says once that the account's copy is hidden behind it, and tells the user", async () => {
    // Once, because reconcile runs on every switch and refocus
    await leftTutorial();
    vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
    serverHas([project("tut:hello", "alpha", "t9")]);
    clearFailures();

    await reconcile();
    await reconcile();

    expect(getFailures().map((f) => f.what)).toEqual([
      "sync tut:hello: another account's leftover hides this account's copy",
    ]);
    expect(PgProjectSync.conflictFor("tut:hello")).toEqual({
      projectId: "tut:hello",
      kind: "other-account",
    });
  });

  it("takes the notice down once the account has synced the tutorial, from another tab included", async () => {
    withLocal({ alpha: "tut:hello" });
    PgProjectSync.disown("tut:hello", "not-uploaded");
    await PgSyncMark.write("tut:hello", {
      files: {},
      name: "alpha",
      updatedAt: "t1",
      dirty: false,
    });
    serverHas([project("tut:hello", "alpha", "t1")]);

    await reconcile();

    expect(PgProjectSync.conflictFor("tut:hello")).toBeNull();
  });

  it("tells the user of a tutorial the account does not hold, before any edit", async () => {
    await leftTutorial();
    const push = vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
    serverHas([]);

    await reconcile();

    expect(push).not.toHaveBeenCalled();
    expect(PgProjectSync.conflictFor("tut:hello")?.kind).toBe("other-account");
  });

  it("hands over a tutorial this account started here, under the other's id", async () => {
    // Started after the other account's copy was released, so this browser
    // still holds that account's mark for the id
    await leftTutorial();
    await PgSyncClaim.claim("tut:hello");
    const push = vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
    serverHas([]);

    expect((await reconcile()).pushed).toEqual(["alpha"]);
    expect(push).toHaveBeenCalled();
  });

  it("still hands over a project nobody has ever synced", async () => {
    // Made locally while signed out, so it belongs to whoever signs in
    withLocal({ alpha: "nobodys" });
    withFiles("alpha", { "src/lib.rs": "made while logged out" });
    const push = vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
    serverHas([]);

    expect((await reconcile()).pushed).toEqual(["alpha"]);
    expect(push).toHaveBeenCalled();
  });

  it("does not hand over a project another tab has deleted", async () => {
    // This tab read the workspace list at load and still lists `alpha`; the
    // tab that deleted it removed it from the store and took its mark with
    // it. Uploading from memory sent a create-only PUT at the tombstone, and
    // the answer put a conflict nobody could settle on a deleted project.
    withLocal({ alpha: "deleted-next-door", beta: "still-here" });
    storedFiles().set(
      "/.config/workspaces.json",
      JSON.stringify({
        workspaces: [{ id: "still-here", name: "beta" }],
        currentId: "still-here",
      })
    );
    withFiles("beta", { "src/lib.rs": "never uploaded" });
    const push = vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
    serverHas([]);

    const result = await reconcile();

    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0][0]).toBe("still-here");
    expect(result.pushed).toEqual(["beta"]);
  });

  it("never switches workspace itself, so a sync cannot interrupt the user", async () => {
    withLocal({});
    stubCreation();
    const switchSpy = vi
      .spyOn(PgExplorer, "switchWorkspace")
      .mockResolvedValue(undefined as never);
    serverHas([project("server-uuid", "alpha")]);

    await reconcile();

    expect(switchSpy).not.toHaveBeenCalled();
  });

  it("does not import a project whose row holds no files", async () => {
    // Imported, it would be a workspace with nothing in it -- and, once
    // marked, one whose next push uploads that nothing over the row
    withLocal({});
    const created = stubCreation();
    serverHas([project("empty", "alpha")], { empty: { files: {} } });

    const result = await reconcile();

    expect(result.imported).toEqual([]);
    expect(created).toEqual([]);
  });

  it("adopts the server's id, so the two devices converge", async () => {
    withLocal({});
    const created = stubCreation();
    serverHas([project("server-uuid", "alpha")]);

    await reconcile();

    expect(created).toEqual([{ name: "alpha", id: "server-uuid" }]);
  });

  it("keeps going when one project cannot be fetched", async () => {
    withLocal({});
    const created = stubCreation();
    vi.spyOn(PgProjectSync, "list").mockResolvedValue([
      project("a", "alpha"),
      project("b", "beta"),
    ]);
    vi.spyOn(PgProjectSync, "fetch").mockImplementation(async (id: string) =>
      id === "b"
        ? {
            id: "b",
            name: "beta",
            kind: "project",
            updatedAt: "2026-01-01T00:00:00.000Z",
            snapshot: { files: { "src/lib.rs": "" } },
          }
        : null
    );

    const result = await reconcile();

    expect(result.imported).toEqual(["beta"]);
    expect(created).toHaveLength(1);
  });

  it("reports a reload that fails, and reconciles anyway", async () => {
    // The pass decides from disk and the server, which a failed reload has
    // not touched -- so it is no reason to leave every project unsynced
    withLocal({});
    const created = stubCreation();
    serverHas([project("a", "alpha")]);
    clearFailures();
    vi.spyOn(tabReload, "reloadCurrentFromDisk").mockRejectedValue(
      new Error("store unreadable")
    );

    const result = await reconcile();

    expect(result.imported).toEqual(["alpha"]);
    expect(created).toHaveLength(1);
    expect(getFailures()).toEqual([
      expect.objectContaining({ what: "reload before reconcile" }),
    ]);
  });

  it("reports the newest project, whatever order the server listed them in", async () => {
    withLocal({});
    stubCreation();
    serverHas([
      project("a", "older", "2026-01-01T00:00:00.000Z"),
      project("b", "newer", "2026-03-01T00:00:00.000Z"),
    ]);

    expect((await reconcile()).latest).toBe("newer");
  });

  it("runs one pass at a time, and one more for everyone who asked meanwhile", async () => {
    // Handing a caller the pass already running would give it a decision
    // made before whatever it is asking about -- a pass that started signed
    // out, or before an import. So it waits for that pass, then gets a fresh
    // one, shared with every other caller that arrived in the meantime.
    withLocal({});
    let finish!: () => void;
    const held = new Promise<void>((resolve) => (finish = resolve));
    let passes = 0;
    vi.spyOn(PgProjectSync, "list").mockImplementation(async () => {
      if (++passes === 1) await held;
      return [];
    });

    const first = reconcile();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = reconcile();
    const third = reconcile();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(passes).toBe(1);

    finish();
    await Promise.all([first, second, third]);
    expect(passes).toBe(2);
    expect(second).toBe(third);

    // And idle again afterwards: the next caller starts straight away
    await reconcile();
    expect(passes).toBe(3);
  });

  it("does nothing at all when both sides are empty", async () => {
    withLocal({});
    const replace = vi
      .spyOn(PgExplorer, "replaceWorkspaceFiles")
      .mockResolvedValue(undefined as never);
    serverHas([]);

    const result = await reconcile();

    expect(result).toEqual({
      imported: [],
      replaced: [],
      removed: [],
      pushed: [],
      conflicts: [],
      latest: null,
    });
    expect(replace).not.toHaveBeenCalled();
  });

  // A link (`/open`, `/github/...`, `/gist/...`) opens a temporary view, which
  // holds no workspace list in memory: every account project would read as
  // one this browser never had, and `importWorkspace` throws "Workspace not
  // found" for each (HOO-3014, SOLANA-PLAYGROUND-11). The stubs throw it while
  // the view is open, so "no failures" means "no Sentry report".
  describe("beside a link's temporary view", () => {
    afterEach(() => PgAccountList.forget());

    const temporaryView = (initial: boolean) =>
      vi.spyOn(PgExplorer, "isTemporary", "get").mockReturnValue(initial);

    /** Import as the explorer does: refused while a link's view is open */
    const importsUntilLinkOpens = (
      temporary: ReturnType<typeof temporaryView>
    ) => {
      const created: string[] = [];
      vi.spyOn(PgExplorer, "importWorkspace").mockImplementation(
        async (name: string) => {
          if (PgExplorer.isTemporary) throw new Error("Workspace not found");
          created.push(name);
          temporary.mockReturnValue(true);
        }
      );
      return created;
    };

    it("stands down, and still tells Home what the account holds", async () => {
      clearFailures();
      withLocal({});
      const temporary = temporaryView(true);
      const created = importsUntilLinkOpens(temporary);
      const push = vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
      serverHas([project("p1", "alpha"), project("p2", "beta")]);

      const result = await reconcile();

      expect(created).toEqual([]);
      expect(push).not.toHaveBeenCalled();
      expect(result.imported).toEqual([]);
      expect(result.stoodDown).toBe(true);
      expect(PgAccountList.state).toBe("holds");
      expect(getFailures()).toEqual([]);
    });

    it("marks an empty account empty while standing down", async () => {
      withLocal({});
      temporaryView(true);
      serverHas([]);

      const result = await reconcile();

      expect(result.stoodDown).toBe(true);
      expect(PgAccountList.state).toBe("empty");
    });

    it("stops at the next project when a link's view opens mid-pass", async () => {
      clearFailures();
      withLocal({});
      const created = importsUntilLinkOpens(temporaryView(false));
      serverHas([
        project("p1", "alpha", "2026-01-02T00:00:00.000Z"),
        project("p2", "beta", "2026-01-01T00:00:00.000Z"),
      ]);

      const result = await reconcile();

      expect(created).toEqual(["alpha"]);
      expect(result.imported).toEqual(["alpha"]);
      expect(result.stoodDown).toBe(true);
      // beta was never fetched
      expect(PgProjectSync.read).toHaveBeenCalledTimes(1);
      expect(getFailures()).toEqual([]);
    });

    it("keeps the marks of projects gone from the account when the view opens on the last project", async () => {
      // `settleDeletes` would read p9 as gone from both sides -- it is
      // missing from the explorer's list as every project is beside a link --
      // and drop its mark and chat link
      clearFailures();
      withLocal({});
      await agreed("p9", { files: { "src/lib.rs": "kept" } }, "t1", "gone");
      const forget = vi.spyOn(PgThreadIndex, "forget");
      const push = vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
      importsUntilLinkOpens(temporaryView(false));
      serverHas([project("p1", "alpha")]);

      const result = await reconcile();

      expect(result.stoodDown).toBe(true);
      expect(await PgSyncMark.read("p9")).not.toBeNull();
      expect(forget).not.toHaveBeenCalled();
      expect(push).not.toHaveBeenCalled();
      expect(getFailures()).toEqual([]);
    });

    it("stands down when a link's view opens during a project's fetch", async () => {
      // The Sentry path itself: without the check after the fetch,
      // `importWorkspace` runs in the view and throws "Workspace not found"
      clearFailures();
      withLocal({});
      const temporary = temporaryView(false);
      const created = importsUntilLinkOpens(temporary);
      serverHas([project("p1", "alpha")]);
      // Open for importFresh's one read, closed again by the pass's next
      // check: only importFresh's own stand-down can flag this pass
      vi.spyOn(PgProjectSync, "fetch").mockImplementation(async () => {
        temporary.mockReturnValueOnce(true);
        return {
          snapshot: { files: { "src/lib.rs": "fetched" } },
          updatedAt: "t1",
        } as never;
      });

      const result = await reconcile();

      expect(created).toEqual([]);
      expect(result.imported).toEqual([]);
      expect(result.stoodDown).toBe(true);
      expect(getFailures()).toEqual([]);
    });

    it("stands down when a link's view opens while an import writes its files", async () => {
      // `importWorkspace` awaits each file write before it registers the
      // workspace; a link opened in between drops the list it registers into
      clearFailures();
      withLocal({});
      const temporary = temporaryView(false);
      vi.spyOn(PgExplorer, "importWorkspace").mockImplementation(async () => {
        temporary.mockReturnValue(true);
        throw new Error("Workspace not found");
      });
      serverHas([project("p1", "alpha")]);

      const result = await reconcile();

      expect(result.imported).toEqual([]);
      expect(result.stoodDown).toBe(true);
      expect(await PgSyncMark.read("p1")).toBeNull();
      expect(getFailures()).toEqual([]);
    });

    it("stands down while a left view's workspace list is still loading", async () => {
      // `_init` clears `isTemporary` before it reads the list from the store
      clearFailures();
      withLocal({});
      temporaryView(false);
      vi.spyOn(PgExplorer, "allWorkspaceNames", "get").mockReturnValue(
        undefined
      );
      const created = stubCreation();
      serverHas([project("p1", "alpha")]);

      const result = await reconcile();

      expect(created).toEqual([]);
      expect(result.stoodDown).toBe(true);
      expect(getFailures()).toEqual([]);
    });

    it("hands nothing over when the view opens on the last project", async () => {
      // Nothing gone from the account, so `settleDeletes` has nothing to stop
      // on. Defensive: the real explorer lists nothing in a link's view, so
      // `pushNeverSynced` would walk an empty list; this pins that the tail
      // stops anyway rather than trusting that
      clearFailures();
      withLocal({ beta: "local-only" });
      withFiles("beta", { "src/lib.rs": "never uploaded" });
      const push = vi.spyOn(PgProjectSync, "push").mockResolvedValue("ok");
      importsUntilLinkOpens(temporaryView(false));
      serverHas([project("p1", "alpha")]);

      const result = await reconcile();

      expect(result.stoodDown).toBe(true);
      expect(push).not.toHaveBeenCalled();
      expect(getFailures()).toEqual([]);
    });

    it("stops settling deletes when the view opens between them", async () => {
      withLocal({ gamma: "p8", delta: "p9" });
      withFiles("gamma", { "src/lib.rs": "g" });
      withFiles("delta", { "src/lib.rs": "d" });
      await agreed("p8", { files: { "src/lib.rs": "g" } }, "t1", "gamma");
      await agreed("p9", { files: { "src/lib.rs": "d" } }, "t1", "delta");
      const temporary = temporaryView(false);
      const deleted = vi
        .spyOn(PgExplorer, "deleteWorkspace")
        .mockImplementation(async () => {
          temporary.mockReturnValue(true);
        });
      serverHas([]);

      const result = await reconcile();

      expect(deleted).toHaveBeenCalledTimes(1);
      expect(result.removed).toHaveLength(1);
      expect(result.stoodDown).toBe(true);
      const marks = [
        await PgSyncMark.read("p8"),
        await PgSyncMark.read("p9"),
      ].filter(Boolean);
      expect(marks).toHaveLength(1);
    });
  });
});

describe("releasing local projects at sign-out", () => {
  beforeEach(async () => {
    PgSession.reset();
    PgProjectSync.reset();
    storedFiles().clear();
    await signedIn();
  });

  afterEach(() => vi.restoreAllMocks());

  const stubDelete = () =>
    vi
      .spyOn(PgExplorer, "deleteWorkspace")
      .mockResolvedValue(undefined as never);

  it("removes a project the account demonstrably already holds", async () => {
    // The whole point: workspaces are not account-scoped and used to survive
    // sign-out, so the next person to sign in on a shared browser found the
    // previous user's projects waiting in the explorer.
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "same" });
    await agreed("p1", { files: { "src/lib.rs": "same" } }, "t1");
    const remove = stubDelete();

    expect(await releaseLocalProjects()).toEqual(["alpha"]);
    expect(remove).toHaveBeenCalledWith("alpha");
  });

  it("keeps a project the server has never seen", async () => {
    // No mark at all: made locally, never uploaded by anyone. Deleting it
    // would be destroying the only copy.
    withLocal({ beta: "p2" });
    withFiles("beta", { "src/lib.rs": "only here" });
    const remove = stubDelete();

    expect(await releaseLocalProjects()).toEqual([]);
    expect(remove).not.toHaveBeenCalled();
  });

  it("keeps a project holding work that never uploaded", async () => {
    // The flush before the sign-out request can fail while the sign-out
    // succeeds, and this is the case where being wrong costs an afternoon.
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "written since the last push" });
    await agreed(
      "p1",
      { files: { "src/lib.rs": "what the server has" } },
      "t1"
    );
    const remove = stubDelete();

    expect(await releaseLocalProjects()).toEqual([]);
    expect(remove).not.toHaveBeenCalled();
  });

  it("keeps a project renamed since it was pushed", async () => {
    // A rename changes no bytes, so only the mark's `name` catches it. The
    // server still holds the files, but under the name the user moved away
    // from -- the rename itself is work that has not been handed over.
    withLocal({ renamed: "p1" });
    withFiles("renamed", { "src/lib.rs": "same" });
    await agreed("p1", { files: { "src/lib.rs": "same" } }, "t1", "alpha");
    const remove = stubDelete();

    expect(await releaseLocalProjects()).toEqual([]);
    expect(remove).not.toHaveBeenCalled();
  });

  it("keeps a project whose generated files changed since the last push", async () => {
    // A build rewrites `program-info.json` with a new keypair. The user files
    // still match the mark, but the keypair exists only here until a push
    // takes it, and one the limits refuse never does.
    withLocal({ alpha: "p1" });
    withFiles("alpha", {
      "src/lib.rs": "same",
      ".workspace/program-info.json": '{"kp":"new"}',
    });
    await agreed(
      "p1",
      {
        files: {
          "src/lib.rs": "same",
          ".workspace/program-info.json": '{"kp":"old"}',
        },
      },
      "t1"
    );
    const remove = stubDelete();

    expect(await releaseLocalProjects()).toEqual([]);
    expect(remove).not.toHaveBeenCalled();
  });

  it("removes a project whose generated files the account already holds", async () => {
    // The other half of the check above: a built project, synced, is no
    // more this browser's to keep than one never built
    withLocal({ alpha: "p1" });
    const files = {
      "src/lib.rs": "same",
      ".workspace/program-info.json": '{"kp":"same"}',
    };
    withFiles("alpha", files);
    await agreed("p1", { files }, "t1");
    stubDelete();

    expect(await releaseLocalProjects()).toEqual(["alpha"]);
  });

  it("keeps a project with a sync question outstanding", async () => {
    // A refused push (`too-large`, a divergence) writes no mark, so the mark
    // says nothing about what the refusal left unsent
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "same" });
    await agreed("p1", { files: { "src/lib.rs": "same" } }, "t1");
    vi.spyOn(PgProjectSync, "conflictFor").mockImplementation((id) =>
      id === "p1" ? { projectId: "p1", kind: "too-large" } : null
    );
    const remove = stubDelete();

    expect(await releaseLocalProjects()).toEqual([]);
    expect(remove).not.toHaveBeenCalled();
  });

  /** The editor's copy of one file, standing in for Monaco's model */
  const editorHolds = (path: string, text: string) =>
    vi.spyOn(PgExplorer, "editorBuffers", "get").mockReturnValue({
      read: (at) => (at === path ? text : undefined),
      write: () => undefined,
      discard: () => undefined,
    });

  it("keeps a project with an edit the editor has not saved", async () => {
    // The editor saves typing only after its autosave delay: until then the
    // store still matches the mark, and the edit exists nowhere else
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "same" });
    await agreed("p1", { files: { "src/lib.rs": "same" } }, "t1");
    editorHolds("/alpha/src/lib.rs", "same, and typed since");
    const remove = stubDelete();

    expect(await releaseLocalProjects()).toEqual([]);
    expect(remove).not.toHaveBeenCalled();
  });

  it("removes a project whose open file the editor holds as the store does", async () => {
    // The other half of the check above: an open file alone keeps nothing
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "same" });
    await agreed("p1", { files: { "src/lib.rs": "same" } }, "t1");
    editorHolds("/alpha/src/lib.rs", "same");
    stubDelete();

    expect(await releaseLocalProjects()).toEqual(["alpha"]);
  });

  it("decides per project rather than for the set", async () => {
    // The mistake this mirrors the fix for, in `PgChatSync.forget`: one
    // project that cannot be handed over is no reason to leave the others on
    // a browser the account is done with.
    withLocal({ alpha: "p1", beta: "p2" });
    withFiles("alpha", { "src/lib.rs": "same" });
    withFiles("beta", { "src/lib.rs": "never uploaded" });
    await agreed("p1", { files: { "src/lib.rs": "same" } }, "t1");
    stubDelete();

    expect(await releaseLocalProjects()).toEqual(["alpha"]);
  });

  it("leaves the mark behind, so signing back in re-imports rather than re-asks", async () => {
    // Marks are per account, so they are not the next user's to read, and
    // keeping them is what lets the next reconcile recognise the server's copy
    // instead of treating it as a project this device has never seen.
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "same" });
    await agreed("p1", { files: { "src/lib.rs": "same" } }, "t1");
    stubDelete();

    await releaseLocalProjects();

    expect(await PgSyncMark.read("p1")).not.toBeNull();
  });
});

describe("releasing local projects after an account deletion", () => {
  beforeEach(async () => {
    PgSession.reset();
    PgProjectSync.reset();
    storedFiles().clear();
    await signedIn();
  });

  afterEach(() => vi.restoreAllMocks());

  const stubDelete = () =>
    vi
      .spyOn(PgExplorer, "deleteWorkspace")
      .mockResolvedValue(undefined as never);

  it("removes a project whose mark is what the read found", async () => {
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "same" });
    await agreed("p1", { files: { "src/lib.rs": "same" } }, "t1");
    const reading = await readProjectMarks();
    const remove = stubDelete();

    expect(await releaseProjectsUnchangedSince(reading)).toEqual(["alpha"]);
    expect(remove).toHaveBeenCalledWith("alpha");
  });

  it("keeps a project whose mark changed after the read", async () => {
    // Another tab's push landed between the read and the teardown: the
    // files match the new mark, but the server copy they reached is gone
    // with the account
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "pushed by another tab" });
    await agreed("p1", { files: { "src/lib.rs": "before" } }, "t1");
    const reading = await readProjectMarks();
    await agreed(
      "p1",
      { files: { "src/lib.rs": "pushed by another tab" } },
      "t2"
    );
    const remove = stubDelete();

    expect(await releaseProjectsUnchangedSince(reading)).toEqual([]);
    expect(remove).not.toHaveBeenCalled();
  });

  it("keeps a project whose mark appeared after the read", async () => {
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "first push" });
    const reading = await readProjectMarks();
    await agreed("p1", { files: { "src/lib.rs": "first push" } }, "t1");
    const remove = stubDelete();

    expect(await releaseProjectsUnchangedSince(reading)).toEqual([]);
    expect(remove).not.toHaveBeenCalled();
  });

  it("still keeps an unchanged mark's project holding unpushed work", async () => {
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "written since the last push" });
    await agreed(
      "p1",
      { files: { "src/lib.rs": "what the server has" } },
      "t1"
    );
    const reading = await readProjectMarks();
    const remove = stubDelete();

    expect(await releaseProjectsUnchangedSince(reading)).toEqual([]);
    expect(remove).not.toHaveBeenCalled();
  });

  it("keeps a project whose mark changes while the release checks its files", async () => {
    // Another tab's upload reached the account before the deletion, and that
    // tab writes its mark and files here only as `isReleasable` makes its
    // last comparison: the server copy they match is gone with the account
    withLocal({ alpha: "p1" });
    withFiles("alpha", { "src/lib.rs": "same" });
    await agreed("p1", { files: { "src/lib.rs": "same" } }, "t1");
    const reading = await readProjectMarks();
    const pushed = { files: { "src/lib.rs": "pushed by another tab" } };
    const pushedMark = JSON.stringify({
      files: await hashFiles(pushed),
      name: "alpha",
      updatedAt: "t2",
      dirty: false,
    });
    vi.spyOn(PgExplorer, "editorBuffers", "get").mockReturnValue({
      read: () => {
        withFiles("alpha", pushed.files);
        storedFiles().set("/.config/sync/u1/p1.json", pushedMark);
        return undefined;
      },
      write: () => undefined,
      discard: () => undefined,
    });
    const remove = stubDelete();

    expect(await releaseProjectsUnchangedSince(reading)).toEqual([]);
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("a project the account cap refused", () => {
  /** The ten projects the account already holds, none of them local */
  const ten = () =>
    Array.from({ length: 10 }, (_, i) => project(`s${i}`, `synced ${i}`));

  const capReached = {
    reason: "too-many-projects",
    kind: "project",
    limit: 10,
    count: 11,
  };

  /** Answer the probe, and every create with the account cap's 413 */
  const refusingCreates = () =>
    vi.spyOn(global, "fetch").mockImplementation((async (url: string) =>
      url === "/api/sync"
        ? { ok: true, json: async () => ({ enabled: true, db: "ok" }) }
        : {
            ok: false,
            status: 413,
            json: async () => ({
              error: "The account syncs as many projects as it can",
              reason: capReached.reason,
              kind: capReached.kind,
              limit: capReached.limit,
              count: capReached.count,
            }),
          }) as unknown as typeof fetch);

  const putCount = () =>
    (
      global.fetch as unknown as { mock: { calls: [string, RequestInit?][] } }
    ).mock.calls.filter(
      ([url, init]) => url === "/api/projects" && init?.method === "PUT"
    ).length;

  beforeEach(async () => {
    PgSession.reset();
    PgSyncClient.reset();
    PgProjectSync.reset();
    storedFiles().clear();
    await signedIn();
    vi.spyOn(PgProjectSync, "isAvailable").mockResolvedValue(true);
  });

  afterEach(() => vi.restoreAllMocks());

  it("keeps it local, unmarked, and asked about once, through reconcile and sign-out", async () => {
    withLocal({ eleventh: "p11" });
    withFiles("eleventh", { "src/lib.rs": "only here" });
    serverHas(ten());
    stubCreation();
    refusingCreates();
    const remove = vi
      .spyOn(PgExplorer, "deleteWorkspace")
      .mockResolvedValue(undefined as never);

    const first = await reconcile();

    expect(first.pushed).toEqual([]);
    expect(putCount()).toBe(1);
    expect(PgProjectSync.conflictFor("p11")).toEqual({
      projectId: "p11",
      kind: "too-large",
      limit: capReached,
    });
    expect(await PgSyncMark.exists("p11")).toBe(false);

    // A refocus or another tab's pass: the outstanding question holds pushes
    await reconcile();
    expect(putCount()).toBe(1);

    expect(await releaseLocalProjects()).toEqual([]);
    expect(remove).not.toHaveBeenCalled();
    expect(storedFiles().get("/eleventh/src/lib.rs")).toBe("only here");
  });

  it("goes on to the next project past a refusal", async () => {
    withLocal({ alpha: "pa", beta: "pb", gamma: "pc" });
    withFiles("alpha", { "src/lib.rs": "a" });
    withFiles("beta", { "src/lib.rs": "b" });
    withFiles("gamma", { "src/lib.rs": "c" });
    serverHas([]);
    stubCreation();
    // The account takes the first and last; the middle one meets the cap,
    // as a create racing another device's would
    const refusedFor = (id: string) => id === "pb";
    vi.spyOn(global, "fetch").mockImplementation((async (
      url: string,
      init: RequestInit | undefined
    ) => {
      if (url === "/api/sync") {
        return { ok: true, json: async () => ({ enabled: true, db: "ok" }) };
      }
      const { id } = JSON.parse(String(init?.body));
      return refusedFor(id)
        ? {
            ok: false,
            status: 413,
            json: async () => ({
              reason: capReached.reason,
              kind: capReached.kind,
              limit: capReached.limit,
              count: capReached.count,
            }),
          }
        : { ok: true, status: 200, json: async () => ({ updatedAt: "t2" }) };
    }) as unknown as typeof fetch);

    const result = await reconcile();

    expect(result.pushed).toEqual(["alpha", "gamma"]);
    expect(await PgSyncMark.exists("pa")).toBe(true);
    expect(await PgSyncMark.exists("pc")).toBe(true);
    expect(await PgSyncMark.exists("pb")).toBe(false);
    expect(PgProjectSync.conflictFor("pb")?.kind).toBe("too-large");
  });
});
