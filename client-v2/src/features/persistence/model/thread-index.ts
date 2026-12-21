import { isUuid, uuid } from "@/shared/lib/ids";

import {
  removeConfigFile,
  renameConfigFile,
  writeConfigFile,
} from "../../../utils/explorer/config-file";
import { PgFs } from "../../../utils/explorer/fs";
import { PgChatStorage } from "./chat-storage";
import { report } from "./diagnostics";
import { readFencedIds } from "./fence-records";
import { withSyncLock } from "./sync-lock";

/**
 * Which conversation is open on which workspace.
 *
 * A thread has an id of its own, so that a project can hold more than one --
 * the schema has said so since the first migration, and the panel would
 * otherwise have to be rewritten, with live data underneath it, the day a
 * thread picker arrives. What a workspace has is an *active* thread, and that
 * is this file: a small map beside the threads themselves.
 *
 * Kept separate from `PgChatStorage` because it answers a different question.
 * Storage knows what is in a thread; this knows which thread to open.
 */

/** Where threads live, inside the volume that already holds project code */
const DIR = "/.config/chats";

/** The map, beside the threads it points at */
const INDEX_PATH = `${DIR}/index.json`;

const SUFFIX = ".json";

/** Workspace id -> the thread currently open on it */
type Index = Record<string, string>;

/**
 * Whether an error just means "no such file".
 *
 * Matched on the message as well as the code because the browser filesystem
 * surfaces it both ways.
 */
const isMissing = (error: unknown) => {
  const e = error as { code?: string; message?: string };
  return e?.code === "ENOENT" || !!e?.message?.includes("ENOENT");
};

const pathOf = (threadId: string) =>
  `${DIR}/${encodeURIComponent(threadId)}${SUFFIX}`;

const nameToId = (fileName: string) =>
  decodeURIComponent(fileName.slice(0, -SUFFIX.length));

export class PgThreadIndex {
  /** The whole map, workspace id to thread id */
  static async all(): Promise<Index> {
    await PgThreadIndex._migrateOnce();
    return (
      PgThreadIndex._cache ??
      (PgThreadIndex._cache = await PgThreadIndex._read())
    );
  }

  /** Which thread is open on this workspace, or `null` if it has none yet */
  static async get(workspaceId: string): Promise<string | null> {
    return (await PgThreadIndex.all())[workspaceId] ?? null;
  }

  /**
   * The thread open on this workspace, minting one if it has never had a
   * conversation.
   *
   * Minted on the client, like every message id: two devices that both do
   * this offline produce two threads rather than one contested one, which is
   * the trade the schema already accepts.
   */
  static async ensure(workspaceId: string): Promise<string> {
    await PgThreadIndex.all();
    return PgThreadIndex._mint(workspaceId);
  }

  /**
   * `ensure`, without the wait -- `null` when the map has not been read yet.
   *
   * Opening a conversation has to be able to happen *synchronously* on a
   * workspace switch. A message sent in the gap before a thread is open is
   * only in memory: it is adopted by the thread when one opens, but a reload
   * inside that window loses it, because nothing has been written down yet.
   * Awaiting an IndexedDB read on the way in makes that window hundreds of
   * milliseconds wide instead of none.
   *
   * So the map is read once, early (`warm`), and from then on the answer is
   * available on the spot. Minting is immediate too: the id is returned now
   * and the map is written behind it, because the id is what the caller needs
   * and the write only has to survive the tab.
   */
  static ensureSync(workspaceId: string): string | null {
    return PgThreadIndex._cache ? PgThreadIndex._mint(workspaceId) : null;
  }

  /** Read the map into memory, so `ensureSync` can answer */
  static warm() {
    void PgThreadIndex.all();
  }

  /** Which workspace a thread belongs to, for a push that must name one */
  static async workspaceOf(threadId: string): Promise<string | null> {
    const index = await PgThreadIndex.all();
    const found = Object.entries(index).find(([, id]) => id === threadId);
    return found?.[0] ?? null;
  }

  /**
   * Point a workspace at a different thread.
   *
   * Used by sign-in to point a workspace at the account's thread, and what a
   * thread picker will use.
   *
   * Spreads the cache as it is at write time, not the map read before the
   * `await`: sign-in repoints several workspaces at once, and spreading a
   * snapshot let each write undo the one before it.
   */
  static async set(workspaceId: string, threadId: string) {
    await PgThreadIndex.all();
    await PgThreadIndex._write({
      ...PgThreadIndex._cache,
      [workspaceId]: threadId,
    });
  }

  /**
   * Remove a deleted workspace's conversation, and the entry pointing at it.
   *
   * By workspace id, because that is all a delete knows: storage is keyed
   * by thread id, so the thread is found through this map. The entry goes
   * too: a tutorial's id is derived from its name, so starting one again
   * reuses the id, and a surviving entry hands the new run the previous
   * run's conversation.
   *
   * Also for a thread the server closed under a live project: the panel
   * moves to a fresh thread, and the closed one goes the same way.
   *
   * Under the cross-tab lock, and against the map as it is *after* the file
   * is gone: the wait on storage narrows the window for this tab to mint a
   * thread, or a neighbour tab to write the map, and writing the copy read
   * before it put the stale map back over either.
   *
   * @returns whether both are gone, or there was nothing to forget. `false`
   * leaves the entry in place, so the caller can try again.
   */
  static async forget(workspaceId: string): Promise<boolean> {
    return withSyncLock(async () => {
      const threadId = (await PgThreadIndex._refresh())[workspaceId];
      if (!threadId) return true;

      // The file before the entry, and the entry only once the file is gone.
      // A file left behind without one is adopted by the next load's
      // migration as a thread named after its workspace, and pushed as a
      // project that never existed; an entry left pointing at a missing file
      // just reads as an empty thread.
      if (!(await PgChatStorage.remove(threadId))) return false;
      PgThreadIndex._emitDrop(threadId);
      const { [workspaceId]: _gone, ...rest } = await PgThreadIndex._refresh();
      return PgThreadIndex._commit(rest);
    });
  }

  /**
   * Move a workspace's conversation to another workspace, under a fresh
   * thread id.
   *
   * For "keep as a new project": the project was deleted on another device,
   * its conversation was tombstoned with it, and the user keeps this
   * device's work under a new id. The chat is part of that work. It cannot
   * keep its thread id -- the server refuses every push to a tombstoned
   * thread, whatever project the push names -- so the file is renamed to a
   * thread id minted for the new workspace, whose first push creates it.
   *
   * Renamed, not read and rewritten: a file this device cannot decode moves
   * with the rest, so nothing is lost, and the old workspace's entry is gone
   * whether or not the file decodes -- an entry left pointing at a deleted
   * project's id would hand a tutorial started again under that id the
   * previous run's thread, which is the bug `forget` exists for.
   *
   * The new entry is written before the rename and the old one dropped
   * after it, because a file under a name no entry points at is adopted by
   * the next load's migration as a workspace named after the thread. A page
   * that dies before the rename leaves the conversation with the old
   * workspace and the new entry pointing at nothing; one that dies after it
   * leaves the conversation with the new workspace and the old entry
   * pointing at nothing. An entry pointing at nothing reads as an empty
   * conversation.
   *
   * @returns whether the conversation is now the new workspace's: `true`
   * when it moved (even if the old entry could not be dropped, which the old
   * workspace's delete then forgets), when there was none, and when its
   * entry had no file yet. `false` when the map could not be written or the
   * file could not be renamed: the old workspace keeps its conversation, so
   * the caller must not go on to delete it, since its delete forgets the
   * conversation that failed to move.
   */
  static async carry({ from, to }: { from: string; to: string }) {
    return withSyncLock(async () => {
      const index = await PgThreadIndex._refresh();
      const threadId = index[from];
      if (!threadId) return true;

      const fresh = uuid();
      if (!(await PgThreadIndex._commit({ ...index, [to]: fresh }))) {
        return false;
      }
      try {
        await renameConfigFile(pathOf(threadId), pathOf(fresh));
      } catch (e) {
        // An entry with no file yet is an empty conversation, which the new
        // workspace starts with anyway
        if (!isMissing(e)) {
          report(`carry ${from} to ${to}`, e);
          // What the new workspace pointed at before, if anything: dropped,
          // that thread's file would have no entry
          const { [to]: _planned, ...others } = await PgThreadIndex._refresh();
          const before = index[to] ? { ...others, [to]: index[to] } : others;
          if (!(await PgThreadIndex._commit(before))) {
            report(
              `carry ${from} to ${to}`,
              new Error("the entry for a move that failed was kept")
            );
          }
          return false;
        }
      }

      PgThreadIndex._emitDrop(threadId);
      // Moved whether or not this lands: an old entry left behind points at
      // a file that is gone, which is an empty conversation, and the old
      // workspace's delete that follows forgets it
      const { [from]: _moved, ...rest } = await PgThreadIndex._refresh();
      if (!(await PgThreadIndex._commit(rest))) {
        report(
          `carry ${from} to ${to}`,
          new Error("moved, but the old entry was kept")
        );
      }
      return true;
    });
  }

  /**
   * Drop what is held in memory, so the next read goes to storage.
   *
   * This map is read on the way into every conversation and on every push, so
   * it is kept in memory rather than re-read from IndexedDB each time -- the
   * cost of a read there is small but it sits directly in front of opening a
   * thread, and a project switch is where that is most visible.
   */
  static reload() {
    PgThreadIndex._cache = undefined;
    PgThreadIndex._migrated = null;
  }

  /**
   * The map as storage holds it now, read past the cache, or `undefined`
   * when the file cannot be read; the cache then stays empty.
   *
   * For a decision a lost map must not make. `all` reads a failed read as
   * an empty map, which is right for opening a thread and wrong for the
   * fence: it would record every thread with no workspace and clear the
   * real map.
   */
  static async reloadOrFail(): Promise<Index | undefined> {
    PgThreadIndex.reload();
    // Before the adoption pass, which reads a failure as an empty map and
    // would adopt every thread file as a workspace of its own over it
    if (!(await PgThreadIndex._readOrFail())) return undefined;
    await PgThreadIndex._migrateOnce();
    const index = await PgThreadIndex._readOrFail();
    if (index) PgThreadIndex._cache = index;
    return index;
  }

  /**
   * Fires with a thread id once `forget` has removed its file or `carry` has
   * moved it to a fresh id: nothing pushes under that id again, so what is
   * kept in memory about it can go. `clear` does not fire it; it runs with a
   * sign-out, and the account change drops that state already.
   */
  static onDidDropThread(cb: (threadId: string) => void): {
    dispose: () => void;
  } {
    PgThreadIndex._dropListeners.add(cb);
    return { dispose: () => PgThreadIndex._dropListeners.delete(cb) };
  }

  private static _emitDrop(threadId: string) {
    for (const cb of PgThreadIndex._dropListeners) cb(threadId);
  }

  private static readonly _dropListeners = new Set<
    (threadId: string) => void
  >();

  /** Forget everything. Sign-out clears the whole directory with it. */
  static async clear() {
    PgThreadIndex.reload();
    try {
      await removeConfigFile(INDEX_PATH);
    } catch (e) {
      if (!isMissing(e)) report("clear index", e);
    }
  }

  /** The map as last read or written; `undefined` until the first read */
  private static _cache: Index | undefined;

  /**
   * The map as storage holds it now, read past the cache.
   *
   * For a write that has to see a neighbour tab's writes: the cache is this
   * tab's, and `set` spreading it protects only against this tab's own
   * interleaving. The cache is replaced, not cleared, so `ensureSync` keeps
   * answering throughout.
   */
  private static async _refresh(): Promise<Index> {
    await PgThreadIndex._migrateOnce();
    return (PgThreadIndex._cache = await PgThreadIndex._read());
  }

  /**
   * The adoption pass, run once per load.
   *
   * Held as the promise rather than a flag so two reads arriving together
   * share one pass instead of both renaming the same file.
   */
  private static _migrated: Promise<void> | null = null;

  /** The thread on this workspace, minting and recording one if it has none */
  private static _mint(workspaceId: string): string {
    const index = PgThreadIndex._cache ?? {};
    const existing = index[workspaceId];
    if (existing) return existing;

    const threadId = uuid();
    // Not awaited: `_write` sets the cache before it touches storage, so the
    // next caller sees this thread whether or not the write has landed
    void PgThreadIndex._write({ ...index, [workspaceId]: threadId });
    return threadId;
  }

  private static async _read(): Promise<Index> {
    return (await PgThreadIndex._readOrFail()) ?? {};
  }

  /**
   * The map on disk: `{}` for a missing file or bytes that are not a map,
   * `undefined` when the file is there but cannot be read.
   */
  private static async _readOrFail(): Promise<Index | undefined> {
    let raw: string;
    try {
      raw = await PgFs.readToString(INDEX_PATH);
    } catch (e) {
      if (isMissing(e)) return {};
      report("read index", e);
      return undefined;
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {};
      }

      // Hand-editable JSON in the user's own browser storage: one bad entry
      // must cost that entry, not every workspace's conversation. Reported,
      // because the next write persists the loss.
      const entries = Object.entries(parsed as Record<string, unknown>);
      const kept = entries.filter(([, id]) => isUuid(id));
      if (kept.length < entries.length) {
        const dropped = entries.filter(([, id]) => !isUuid(id));
        report("read index: dropped entries without a uuid", dropped);
      }
      return Object.fromEntries(kept) as Index;
    } catch (e) {
      report("read index", e);
      return {};
    }
  }

  /** @returns whether the map reached storage; a failure is reported */
  private static async _write(index: Index): Promise<boolean> {
    PgThreadIndex._cache = index;
    try {
      await writeConfigFile(INDEX_PATH, JSON.stringify(index));
      return true;
    } catch (e) {
      report("write index", e);
      return false;
    }
  }

  /**
   * `_write`, for a caller that goes on only if it landed.
   *
   * `_write` sets the cache before it touches storage, so a failed write
   * leaves this tab answering from a map storage never got. Read back, so
   * the cache says what storage says.
   */
  private static async _commit(index: Index): Promise<boolean> {
    if (await PgThreadIndex._write(index)) return true;
    await PgThreadIndex._refresh();
    return false;
  }

  /**
   * Give thread files that are named after a workspace an id of their own.
   *
   * Before threads had ids, a thread file *was* the workspace id --
   * `tut:hello-anchor.json`, or a project's uuid. Both still have to open
   * after an update, so on the first read each such file is recorded in the
   * index under a freshly minted thread id, then renamed to it.
   *
   * Runs once per load and is idempotent anyway: a file the index already
   * points at is left alone, so the only thing it ever adopts is a file
   * nothing can open. A project's own id is a uuid too, so the file name
   * cannot tell the two apart -- which is why the index, not the name, is
   * what decides.
   */
  private static async _migrateOnce() {
    PgThreadIndex._migrated ??= PgThreadIndex._migrate();
    return PgThreadIndex._migrated;
  }

  /**
   * Under the cross-tab lock only when there is something to adopt, which
   * is once per browser. Without it, two tabs on the first load after the
   * update plan the same file, and the one whose rename fails writes its map
   * last, over the entry of the file the other one moved.
   * The read outside the lock is only the cheap "anything to do?".
   */
  private static async _migrate() {
    const before = await PgThreadIndex._read();
    if ((await PgThreadIndex._adoptable(before)).length === 0) return;
    try {
      await withSyncLock(PgThreadIndex._adopt);
    } catch (e) {
      // The pass is kept for the whole load, so a rejection here would fail
      // every read of the map until the next one; the files wait for it
      report("migrate threads", e);
    }
  }

  /** `_migrate`'s work, under the lock */
  private static async _adopt() {
    const index = await PgThreadIndex._read();
    const adopted = await PgThreadIndex._adoptable(index);
    if (adopted.length === 0) return;

    // The map before the renames, as `carry` does it: a file under a name
    // no entry points at is adopted on the next load as a workspace named
    // after its thread. A page that dies between the two leaves the file
    // under its workspace's name, and the next load adopts it again under
    // a new id, which replaces the planned entry.
    const planned: Index = {
      ...index,
      ...Object.fromEntries(adopted.map(({ id, threadId }) => [id, threadId])),
    };
    if (!(await PgThreadIndex._write(planned))) {
      // Not `_commit`, whose read back waits on this very pass: the cache
      // goes, so the next read takes the map storage still holds
      PgThreadIndex._cache = undefined;
      return;
    }

    const failed = new Set<string>();
    for (const { name, id, threadId } of adopted) {
      try {
        await renameConfigFile(`${DIR}/${name}`, pathOf(threadId));
      } catch (e) {
        report(`migrate ${id}`, e);
        failed.add(id);
      }
    }
    if (failed.size === 0) return;

    // A file left under its workspace's name is adopted again on the next
    // load; until then its entry would open an empty thread in its place.
    // Against the map as it is now, the cache included, since a thread
    // minted during the renames may not have reached storage yet; and only
    // where the entry is still the planned one, so that thread keeps it.
    const now: Index = {
      ...(await PgThreadIndex._read()),
      ...PgThreadIndex._cache,
    };
    const rolledBack = adopted.filter(
      ({ id, threadId }) => failed.has(id) && now[id] === threadId
    );
    const dropped = new Set(rolledBack.map(({ id }) => id));
    const rolled = await PgThreadIndex._write({
      ...Object.fromEntries(
        Object.entries(now).filter(([id]) => !dropped.has(id))
      ),
      ...Object.fromEntries(
        rolledBack
          .filter(({ id }) => index[id] !== undefined)
          .map(({ id }) => [id, index[id]])
      ),
    });
    // As after the planned write: the cache goes, so the next read takes
    // the map storage still holds
    if (!rolled) PgThreadIndex._cache = undefined;
  }

  /** The thread files no entry in `index` points at, each with its new id */
  private static async _adoptable(index: Index) {
    let names: string[];
    try {
      names = await PgFs.readDir(DIR);
    } catch (e) {
      // No directory yet is the normal state before the first conversation
      if (!isMissing(e)) report("list threads", e);
      return [];
    }
    const known = new Set(Object.values(index));
    // Not in the index, so each of these files is named after its workspace
    // whatever the name looks like
    const unindexed = names
      .filter((name) => name.endsWith(SUFFIX))
      .map((name) => ({ name, id: nameToId(name) }))
      .filter(({ id }) => id !== "index" && !known.has(id));
    if (!unindexed.length) return [];
    // Except a thread a fence names, which a lagging tab wrote back: adopted
    // under a fresh id, no fence would know it, and the next sign-in would
    // upload another account's messages. `PgThreadFence.settle` moves it
    // back. Records that cannot be read adopt nothing; the files wait.
    const fenced = await readFencedIds();
    if (!fenced) return [];
    return unindexed
      .filter(({ id }) => !fenced.has(id))
      .map(({ name, id }) => ({ name, id, threadId: uuid() }));
  }
}

if (import.meta.vitest) {
  const { describe, it, expect, vi, beforeEach, afterEach } = import.meta
    .vitest;
  type ChatItem = import("../../../views/sidebar/assistant/store").ChatItem;
  describe("features/persistence/model/thread-index", () => {
    /** The mock's own store, for asserting on what is on disk */
    const mockFiles = (PgFs as unknown as { __files: Map<string, string> })
      .__files;

    const item = (n: number): ChatItem => ({
      kind: "user",
      id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      createdAt: new Date(n * 1000).toISOString(),
      text: `m${n}`,
    });

    const threadFiles = () =>
      Array.from(mockFiles.keys()).filter(
        (path) =>
          path.startsWith("/.config/chats/") && !path.endsWith("index.json")
      );

    /**
     * The page dies once a rename is saved: the first tree flush after a
     * rename lands and never returns to its caller, so nothing the caller
     * does next happens, and whatever it holds (the sync lock, where there is
     * one) stays held. The returned promise resolves at that point.
     */
    const dieAfterRename = () =>
      new Promise<void>((died) => {
        let renamed = false;
        const rename = PgFs.rename;
        vi.spyOn(PgFs, "rename").mockImplementation(async (from, to) => {
          await rename(from, to);
          renamed = true;
        });
        const flush = PgFs.flush;
        vi.spyOn(PgFs, "flush").mockImplementation(async () => {
          await flush();
          if (!renamed) return;
          died();
          return new Promise<never>(() => {});
        });
      });

    /**
     * What the next load finds: the saved tree, and nothing in memory. Every
     * spy goes first, since a new page has none of them.
     */
    const reloadPage = () => {
      vi.restoreAllMocks();
      (
        PgFs as unknown as { __reloadBeforeTreeSave: () => void }
      ).__reloadBeforeTreeSave();
      PgThreadIndex.reload();
    };

    beforeEach(() => {
      mockFiles.clear();
      PgThreadIndex.reload();
    });

    afterEach(() => vi.restoreAllMocks());

    describe("PgThreadIndex", () => {
      it("keeps the index it just created through a reload before the folder tree is saved", async () => {
        const id = uuid();
        await PgThreadIndex.set("w1", id);
        (
          PgFs as unknown as { __reloadBeforeTreeSave: () => void }
        ).__reloadBeforeTreeSave();
        PgThreadIndex.reload();

        expect(await PgThreadIndex.get("w1")).toBe(id);
      });

      it("forgets the index it cleared through a reload before the folder tree is saved", async () => {
        await PgThreadIndex.set("w1", uuid());
        await PgThreadIndex.clear();
        (
          PgFs as unknown as { __reloadBeforeTreeSave: () => void }
        ).__reloadBeforeTreeSave();

        expect(await PgFs.exists(INDEX_PATH)).toBe(false);
      });

      it("mints a thread for a workspace that has never had one", async () => {
        const id = await PgThreadIndex.ensure("w1");

        expect(isUuid(id)).toBe(true);
      });

      it("returns the same thread on every later call", async () => {
        const first = await PgThreadIndex.ensure("w1");

        expect(await PgThreadIndex.ensure("w1")).toBe(first);
        expect(await PgThreadIndex.get("w1")).toBe(first);
      });

      it("keeps workspaces apart", async () => {
        const one = await PgThreadIndex.ensure("w1");
        const two = await PgThreadIndex.ensure("w2");

        expect(one).not.toBe(two);
      });

      it("has nothing for a workspace it has not been asked about", async () => {
        expect(await PgThreadIndex.get("w1")).toBeNull();
      });

      it("names the workspace a thread belongs to", async () => {
        const id = await PgThreadIndex.ensure("tut:hello-anchor");

        expect(await PgThreadIndex.workspaceOf(id)).toBe("tut:hello-anchor");
      });

      it("has no workspace for a thread it does not know", async () => {
        expect(await PgThreadIndex.workspaceOf("nope")).toBeNull();
      });

      describe("forgetting a deleted workspace's conversation", () => {
        it("removes the thread and the entry that pointed at it", async () => {
          // A tutorial's id is derived from its name, so a restart reuses it: an
          // entry left behind reopened the previous run's conversation
          const threadId = await PgThreadIndex.ensure("tut:hello");
          await PgChatStorage.write(threadId, [item(1)]);

          await PgThreadIndex.forget("tut:hello");

          expect(await PgThreadIndex.get("tut:hello")).toBeNull();
          expect(await PgChatStorage.read(threadId)).toEqual([]);
          expect(threadFiles()).toEqual([]);
        });

        it("is still gone after the index is read again from storage", async () => {
          await PgThreadIndex.ensure("tut:hello");
          await PgThreadIndex.forget("tut:hello");

          PgThreadIndex.reload();
          expect(await PgThreadIndex.get("tut:hello")).toBeNull();
        });

        it("leaves other workspaces' conversations alone", async () => {
          await PgThreadIndex.ensure("tut:hello");
          const kept = await PgThreadIndex.ensure("w2");
          await PgChatStorage.write(kept, [item(2)]);

          await PgThreadIndex.forget("tut:hello");

          expect(await PgThreadIndex.get("w2")).toBe(kept);
          expect(await PgChatStorage.read(kept)).toEqual([item(2)]);
        });

        it("does nothing for a workspace that never had one", async () => {
          await expect(PgThreadIndex.forget("never")).resolves.toBe(true);
        });

        it("says which thread it dropped", async () => {
          const threadId = await PgThreadIndex.ensure("tut:hello");
          await PgChatStorage.write(threadId, [item(1)]);
          const dropped = vi.fn();
          const sub = PgThreadIndex.onDidDropThread(dropped);

          await PgThreadIndex.forget("tut:hello");

          expect(dropped).toHaveBeenCalledExactlyOnceWith(threadId);
          sub.dispose();
        });

        it("keeps the entry when the file could not be removed", async () => {
          // An entry dropped over a file that stayed left the file for the next
          // load's migration, which adopted it as a workspace named after the
          // thread
          const threadId = await PgThreadIndex.ensure("tut:hello");
          await PgChatStorage.write(threadId, [item(1)]);
          vi.spyOn(PgChatStorage, "remove").mockResolvedValue(false);

          await expect(PgThreadIndex.forget("tut:hello")).resolves.toBe(false);

          PgThreadIndex.reload();
          expect(await PgThreadIndex.get("tut:hello")).toBe(threadId);
        });

        it("keeps an entry another tab wrote while the file was being removed", async () => {
          // The map was read before the wait on storage and written back after
          // it, so whatever landed in between -- a neighbour tab's entry, or a
          // thread this tab minted -- was put back the way it was before
          await PgThreadIndex.ensure("tut:hello");
          vi.spyOn(PgChatStorage, "remove").mockImplementation(
            async (threadId: string) => {
              mockFiles.delete(`/.config/chats/${threadId}.json`);
              // Another tab, straight to storage, past this tab's cache
              const onDisk = JSON.parse(
                mockFiles.get("/.config/chats/index.json")!
              );
              mockFiles.set(
                "/.config/chats/index.json",
                JSON.stringify({
                  "tut:hello": onDisk["tut:hello"],
                  "next-door": item(7).id,
                })
              );
              return true;
            }
          );

          await PgThreadIndex.forget("tut:hello");

          expect(await PgThreadIndex.get("tut:hello")).toBeNull();
          expect(await PgThreadIndex.get("next-door")).toBe(item(7).id);
          PgThreadIndex.reload();
          expect(await PgThreadIndex.get("next-door")).toBe(item(7).id);
        });

        it("keeps a thread this tab minted while the file was being removed", async () => {
          await PgThreadIndex.ensure("tut:hello");
          let minted: string | null = null;
          vi.spyOn(PgChatStorage, "remove").mockImplementation(
            async (threadId: string) => {
              mockFiles.delete(`/.config/chats/${threadId}.json`);
              minted = PgThreadIndex.ensureSync("w2");
              return true;
            }
          );

          await PgThreadIndex.forget("tut:hello");

          expect(minted).not.toBeNull();
          expect(await PgThreadIndex.get("w2")).toBe(minted);
        });
      });

      describe("carrying a conversation to a new workspace", () => {
        // "Keep a copy": the project was deleted on another device,
        // its conversation tombstoned with it, and the user keeps this device's
        // work under a new id -- chat included
        it("says the old thread id is dropped", async () => {
          const old = await PgThreadIndex.ensure("p1");
          await PgChatStorage.write(old, [item(1)]);
          const dropped = vi.fn();
          const sub = PgThreadIndex.onDidDropThread(dropped);

          await PgThreadIndex.carry({ from: "p1", to: "p2" });

          expect(dropped).toHaveBeenCalledExactlyOnceWith(old);
          sub.dispose();
        });

        it("moves the items under a fresh thread id, and drops the old one", async () => {
          const old = await PgThreadIndex.ensure("p1");
          await PgChatStorage.write(old, [item(1), item(2)]);

          await PgThreadIndex.carry({ from: "p1", to: "p2" });

          const fresh = await PgThreadIndex.get("p2");
          expect(fresh).not.toBeNull();
          expect(fresh).not.toBe(old);
          expect(await PgThreadIndex.get("p1")).toBeNull();
          expect(await PgChatStorage.read(fresh!)).toEqual([item(1), item(2)]);
          expect(threadFiles()).toHaveLength(1);
        });

        it("keeps the moved conversation through a reload before the folder tree is saved", async () => {
          const old = uuid();
          await PgThreadIndex.set("p1", old);
          await PgChatStorage.write(old, [item(1)]);

          await PgThreadIndex.carry({ from: "p1", to: "p2" });
          (
            PgFs as unknown as { __reloadBeforeTreeSave: () => void }
          ).__reloadBeforeTreeSave();
          PgThreadIndex.reload();

          const fresh = await PgThreadIndex.get("p2");
          expect(fresh).not.toBeNull();
          expect(await PgChatStorage.read(fresh ?? "")).toEqual([item(1)]);
        });

        it("leaves the moved conversation with the new workspace when the page dies after the rename", async () => {
          // The page dies after the rename is saved, before the old entry is
          // dropped: the file must still be reachable through the map, or
          // the next load's migration adopts it as a workspace of its own
          const old = await PgThreadIndex.ensure("p1");
          await PgChatStorage.write(old, [item(1)]);
          const died = dieAfterRename();

          void PgThreadIndex.carry({ from: "p1", to: "p2" });
          await died;
          reloadPage();

          const fresh = await PgThreadIndex.get("p2");
          expect(fresh).not.toBeNull();
          expect(await PgChatStorage.read(fresh ?? "")).toEqual([item(1)]);
          expect(threadFiles()).toHaveLength(1);
        });

        it("does nothing when the workspace had no conversation", async () => {
          await PgThreadIndex.carry({ from: "p1", to: "p2" });

          expect(await PgThreadIndex.get("p2")).toBeNull();
        });

        it("carries an entry whose file was never written", async () => {
          // Minted, nothing said yet: an empty conversation, which the new
          // workspace gets as an entry of its own
          await PgThreadIndex.ensure("p1");

          await PgThreadIndex.carry({ from: "p1", to: "p2" });

          expect(await PgThreadIndex.get("p1")).toBeNull();
          expect(await PgThreadIndex.get("p2")).not.toBeNull();
        });

        it("carries a file it cannot read as it is, so nothing is lost", async () => {
          // And leaves no entry under the deleted id: a tutorial started again
          // under it would otherwise inherit this file
          const old = await PgThreadIndex.ensure("p1");
          mockFiles.set(`/.config/chats/${old}.json`, "{ not json");

          await PgThreadIndex.carry({ from: "p1", to: "p2" });

          const fresh = await PgThreadIndex.get("p2");
          expect(await PgThreadIndex.get("p1")).toBeNull();
          expect(mockFiles.get(`/.config/chats/${fresh}.json`)).toBe(
            "{ not json"
          );
          expect(threadFiles()).toHaveLength(1);
        });

        it("leaves everything as it was when the file cannot be moved", async () => {
          // "Keep as new" goes on to delete the original, whose delete forgets
          // the conversation: a carry that failed must say so
          const old = await PgThreadIndex.ensure("p1");
          await PgChatStorage.write(old, [item(1)]);
          vi.spyOn(PgFs, "rename").mockRejectedValue(
            new Error("QuotaExceeded")
          );

          await expect(
            PgThreadIndex.carry({ from: "p1", to: "p2" })
          ).resolves.toBe(false);

          reloadPage();
          expect(await PgThreadIndex.all()).toEqual({ p1: old });
          expect(await PgChatStorage.read(old)).toEqual([item(1)]);
        });

        it("gives the new workspace back the thread it had when the file cannot be moved", async () => {
          // Dropped instead, that thread's file has no entry, and the next
          // load's migration adopts it as a workspace named after the thread
          const old = await PgThreadIndex.ensure("p1");
          await PgChatStorage.write(old, [item(1)]);
          const had = await PgThreadIndex.ensure("p2");
          vi.spyOn(PgFs, "rename").mockRejectedValue(
            new Error("QuotaExceeded")
          );

          await expect(
            PgThreadIndex.carry({ from: "p1", to: "p2" })
          ).resolves.toBe(false);

          reloadPage();
          expect(await PgThreadIndex.all()).toEqual({ p1: old, p2: had });
        });

        it("still counts the move when the old entry cannot be dropped", async () => {
          // The file is already under the new name: "keep as new" must go on
          // to delete the original, whose delete forgets the old entry
          const old = await PgThreadIndex.ensure("p1");
          await PgChatStorage.write(old, [item(1)]);
          let indexWrites = 0;
          const write = PgFs.writeFile;
          vi.spyOn(PgFs, "writeFile").mockImplementation(
            async (path: string, ...rest) => {
              if (path === INDEX_PATH && ++indexWrites > 1) {
                throw new Error("QuotaExceeded");
              }
              return write(path, ...rest);
            }
          );

          await expect(
            PgThreadIndex.carry({ from: "p1", to: "p2" })
          ).resolves.toBe(true);

          reloadPage();
          const fresh = await PgThreadIndex.get("p2");
          expect(await PgChatStorage.read(fresh ?? "")).toEqual([item(1)]);
          expect(threadFiles()).toHaveLength(1);
        });

        it("moves nothing when the map cannot be written", async () => {
          // Moved with no entry, the file is adopted by the next load's
          // migration as a workspace named after the thread
          const old = await PgThreadIndex.ensure("p1");
          await PgChatStorage.write(old, [item(1)]);
          const rename = vi.spyOn(PgFs, "rename");
          const write = PgFs.writeFile;
          vi.spyOn(PgFs, "writeFile").mockImplementation(
            async (path: string, ...rest) => {
              if (path.endsWith("index.json")) throw new Error("QuotaExceeded");
              return write(path, ...rest);
            }
          );

          await expect(
            PgThreadIndex.carry({ from: "p1", to: "p2" })
          ).resolves.toBe(false);

          expect(await PgThreadIndex.get("p1")).toBe(old);
          expect(await PgThreadIndex.get("p2")).toBeNull();
          expect(threadFiles()).toEqual([`/.config/chats/${old}.json`]);
          expect(rename).not.toHaveBeenCalled();
        });
      });

      describe("migrating a thread file named after its workspace", () => {
        /** What storage looked like before threads had ids of their own */
        const legacy = async (workspaceId: string, items: ChatItem[]) => {
          await PgChatStorage.write(workspaceId, items);
          // Written straight to storage, so the index has never heard of it
          PgThreadIndex.reload();
        };

        it("gives it an id and keeps the conversation", async () => {
          await legacy("tut:hello-anchor", [item(1), item(2)]);

          const id = await PgThreadIndex.ensure("tut:hello-anchor");

          expect(isUuid(id)).toBe(true);
          expect(await PgChatStorage.read(id)).toEqual([item(1), item(2)]);
        });

        it("leaves nothing behind under the old name", async () => {
          await legacy("w1", [item(1)]);

          await PgThreadIndex.ensure("w1");

          expect(threadFiles()).toHaveLength(1);
        });

        it("adopts nothing on the next load", async () => {
          await legacy("w1", [item(1)]);
          const id = await PgThreadIndex.ensure("w1");

          // A fresh load runs the pass again against the index it wrote; the file
          // it renamed must not be adopted a second time, under its own id
          PgThreadIndex.reload();

          expect(await PgThreadIndex.get("w1")).toBe(id);
          expect(Object.keys(await PgThreadIndex.all())).toEqual(["w1"]);
          expect(threadFiles()).toHaveLength(1);
        });

        it("keeps the conversation with its workspace when the page dies after the rename", async () => {
          await legacy("w1", [item(1)]);
          const died = dieAfterRename();

          void PgThreadIndex.all();
          await died;
          reloadPage();

          const id = await PgThreadIndex.get("w1");
          expect(id).not.toBeNull();
          expect(await PgChatStorage.read(id ?? "")).toEqual([item(1)]);
          expect(threadFiles()).toHaveLength(1);
        });

        it("renames nothing when the map cannot be written", async () => {
          await legacy("w1", [item(1)]);
          const write = PgFs.writeFile;
          vi.spyOn(PgFs, "writeFile").mockImplementation(
            async (path: string, ...rest) => {
              if (path === INDEX_PATH) throw new Error("QuotaExceeded");
              return write(path, ...rest);
            }
          );

          await PgThreadIndex.all();

          expect(threadFiles()).toEqual(["/.config/chats/w1.json"]);
          reloadPage();
          const id = await PgThreadIndex.get("w1");
          expect(await PgChatStorage.read(id ?? "")).toEqual([item(1)]);
        });

        it("drops the entry of a file it could not rename, and adopts it on the next load", async () => {
          await legacy("w1", [item(1)]);
          await legacy("w2", [item(2)]);
          const rename = PgFs.rename;
          vi.spyOn(PgFs, "rename").mockImplementation(async (from, to) => {
            if (from.endsWith("/w1.json")) throw new Error("QuotaExceeded");
            return rename(from, to);
          });

          await PgThreadIndex.all();

          expect(await PgThreadIndex.get("w1")).toBeNull();
          const w2 = await PgThreadIndex.get("w2");
          expect(await PgChatStorage.read(w2 ?? "")).toEqual([item(2)]);
          reloadPage();
          const w1 = await PgThreadIndex.get("w1");
          expect(await PgChatStorage.read(w1 ?? "")).toEqual([item(1)]);
          expect(threadFiles()).toHaveLength(2);
        });

        it("gives a workspace back the thread it had when its old file could not be renamed", async () => {
          // A file named after a workspace the map already knows: the planned
          // entry replaces the one it had, and a rollback that only drops the
          // planned entry leaves the thread it had with none
          const had = uuid();
          await PgThreadIndex.set("w1", had);
          await legacy("w1", [item(1)]);
          vi.spyOn(PgFs, "rename").mockRejectedValue(
            new Error("QuotaExceeded")
          );

          await PgThreadIndex.all();

          expect(JSON.parse(mockFiles.get(INDEX_PATH) ?? "{}")).toEqual({
            w1: had,
          });
          expect(await PgThreadIndex.get("w1")).toBe(had);
        });

        it("still reads the map when the lock cannot be taken", async () => {
          // The pass is kept for the whole load: rejected, it failed every
          // read of the map until the next load
          await legacy("w1", [item(1)]);
          Object.defineProperty(navigator, "locks", {
            value: {
              request: () => Promise.reject(new Error("SecurityError")),
            },
            configurable: true,
          });

          try {
            await expect(PgThreadIndex.get("w2")).resolves.toBeNull();
          } finally {
            Object.defineProperty(navigator, "locks", {
              value: undefined,
              configurable: true,
            });
          }
        });

        it("migrates every workspace, not just the one being asked for", async () => {
          await PgChatStorage.write("w1", [item(1)]);
          await PgChatStorage.write("w2", [item(2)]);
          PgThreadIndex.reload();

          await PgThreadIndex.ensure("w1");

          expect(Object.keys(await PgThreadIndex.all()).sort()).toEqual([
            "w1",
            "w2",
          ]);
        });
      });

      it("survives an index a user has corrupted", async () => {
        mockFiles.set("/.config/chats/index.json", "{ not json");
        PgThreadIndex.reload();

        const id = await PgThreadIndex.ensure("w1");

        expect(isUuid(id)).toBe(true);
      });

      it("drops an index entry that is not a thread id", async () => {
        mockFiles.set(
          "/.config/chats/index.json",
          JSON.stringify({ w1: "not-a-uuid", w2: 7 })
        );
        PgThreadIndex.reload();

        expect(await PgThreadIndex.get("w1")).toBeNull();
        expect(await PgThreadIndex.get("w2")).toBeNull();
      });

      it("is not listed as a thread of its own", async () => {
        await PgThreadIndex.ensure("w1");
        await PgChatStorage.write(await PgThreadIndex.ensure("w1"), [item(1)]);

        expect(await PgChatStorage.threadIds()).not.toContain("index");
      });
    });
  });
}
