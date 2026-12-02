/** The edit waiting for its save: which file, and how to read its buffer */
interface PendingSave {
  path: string;
  read: () => string;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Debounces the editor's writes, keeping each edit with the file it was made
 * in.
 *
 * The path is taken when the edit is made, so a save that runs after the
 * editor has moved to another file still writes the file the edit was made
 * in. The buffer is read only when the save runs, which spares a full read of
 * it on every keystroke; the price is that the buffer must still exist then,
 * so the caller flushes before it goes away (the model disposed, the editor
 * unmounted) rather than cancelling, and before a rename moves the path away.
 *
 * @param opts -
 * - `delay`: how long an edit waits for the next one, in ms
 * - `save`: writes a file's content; what it returns, `flush` hands back
 */
export const createAutosave = ({
  delay,
  save,
}: {
  delay: number;
  save: (path: string, content: string) => Promise<void> | void;
}) => {
  let pending: PendingSave | undefined;
  /** Writes started and not yet settled, by the timer or by a flush */
  const unfinished = new Set<Promise<void>>();

  const flush = () => {
    if (pending) {
      const { path, read, timer } = pending;
      pending = undefined;
      clearTimeout(timer);
      const write = Promise.resolve(save(path, read()));
      unfinished.add(write);
      const settle = () => void unfinished.delete(write);
      write.then(settle, settle);
    }
    // A write the timer started a moment ago is still owed to the caller:
    // a reload waiting only for the one started here would cut it off. It
    // never rejects: the caller may ignore it, and `save` reports its own
    if (unfinished.size === 0) return;
    return Promise.allSettled(unfinished).then(() => {});
  };

  return {
    /** Saves `path` after the delay, reading its buffer with `read` then */
    schedule(read: () => string, path: string) {
      // One timer serves one file: reusing it for another file's edit would
      // discard the pending one
      if (pending?.path !== path) flush();
      if (pending) clearTimeout(pending.timer);
      pending = { path, read, timer: setTimeout(flush, delay) };
    },
    /**
     * Saves the pending edit now, handing back a promise that resolves once
     * every write started so far has settled; nothing when none is pending or
     * under way
     */
    flush,
  };
};

if (import.meta.vitest) {
  const { describe, it, expect, vi, beforeEach, afterEach } = import.meta
    .vitest;

  describe("components/Editor/Monaco/autosave", () => {
    const DELAY = 500;

    /** An autosave whose saves are recorded, with a buffer per file */
    const setup = () => {
      const saves: Array<[string, string]> = [];
      const buffers: Record<string, string> = {};
      const autosave = createAutosave({
        delay: DELAY,
        save: (path, content) => void saves.push([path, content]),
      });
      const edit = (path: string, content: string) => {
        buffers[path] = content;
        autosave.schedule(() => buffers[path], path);
      };
      return { autosave, saves, edit };
    };

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("saves the last edit once the delay passes", () => {
      const { saves, edit } = setup();
      edit("/src/lib.rs", "a");
      edit("/src/lib.rs", "ab");
      vi.advanceTimersByTime(DELAY - 1);
      expect(saves).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(saves).toEqual([["/src/lib.rs", "ab"]]);
    });

    it("saves the pending edit on flush, and not again after the delay", () => {
      const { autosave, saves, edit } = setup();
      edit("/src/lib.rs", "a");
      autosave.flush();
      expect(saves).toEqual([["/src/lib.rs", "a"]]);
      vi.advanceTimersByTime(DELAY);
      expect(saves).toEqual([["/src/lib.rs", "a"]]);
    });

    /** An autosave whose writes stay open until the test finishes them */
    const slowSetup = () => {
      const finishes: Array<() => void> = [];
      const autosave = createAutosave({
        delay: DELAY,
        save: () => new Promise<void>((resolve) => finishes.push(resolve)),
      });
      /** Whether `promise` has settled, after letting it run */
      const hasSettled = async (promise: Promise<void> | undefined) => {
        let isDone = false;
        void promise?.then(() => (isDone = true));
        await vi.advanceTimersByTimeAsync(0);
        return isDone;
      };
      return { autosave, finishes, hasSettled };
    };

    it("hands back the save the flush started, so a caller can wait for it", async () => {
      const { autosave, finishes, hasSettled } = slowSetup();
      autosave.schedule(() => "a", "/src/lib.rs");

      const flushed = autosave.flush();
      expect(await hasSettled(flushed)).toBe(false);
      finishes[0]();
      expect(await hasSettled(flushed)).toBe(true);
    });

    it("hands back a write the timer started and has not finished", async () => {
      const { autosave, finishes, hasSettled } = slowSetup();
      autosave.schedule(() => "a", "/src/lib.rs");
      vi.advanceTimersByTime(DELAY);

      const flushed = autosave.flush();
      expect(flushed).toBeDefined();
      expect(await hasSettled(flushed)).toBe(false);
      finishes[0]();
      expect(await hasSettled(flushed)).toBe(true);
    });

    it("hands back nothing once every write has finished", async () => {
      const { autosave, finishes } = slowSetup();
      autosave.schedule(() => "a", "/src/lib.rs");
      vi.advanceTimersByTime(DELAY);
      finishes[0]();
      await vi.advanceTimersByTimeAsync(0);

      expect(autosave.flush()).toBeUndefined();
    });

    it("forgets a write that failed, so it keeps no later flush waiting", async () => {
      const autosave = createAutosave({
        delay: DELAY,
        save: () => Promise.reject(new Error("disk full")),
      });
      autosave.schedule(() => "a", "/src/lib.rs");
      await autosave.flush();

      expect(autosave.flush()).toBeUndefined();
    });

    it("does nothing on flush with no edit pending", () => {
      const { autosave, saves, edit } = setup();
      autosave.flush();
      edit("/src/lib.rs", "a");
      vi.advanceTimersByTime(DELAY);
      autosave.flush();
      expect(saves).toEqual([["/src/lib.rs", "a"]]);
    });

    it("reads the buffer when the save runs, not when the edit is made", () => {
      const { autosave, saves } = setup();
      let buffer = "a";
      autosave.schedule(() => buffer, "/src/lib.rs");
      buffer = "ab";
      vi.advanceTimersByTime(DELAY);
      expect(saves).toEqual([["/src/lib.rs", "ab"]]);
    });

    it("saves every file of edits that go back and forth", () => {
      const { saves, edit } = setup();
      edit("/src/lib.rs", "rust");
      edit("/client/client.ts", "ts");
      edit("/src/lib.rs", "rust 2");
      vi.advanceTimersByTime(DELAY);
      expect(saves).toEqual([
        ["/src/lib.rs", "rust"],
        ["/client/client.ts", "ts"],
        ["/src/lib.rs", "rust 2"],
      ]);
    });

    it("saves an edit to its own file when the next one is in another", () => {
      const { saves, edit } = setup();
      edit("/src/lib.rs", "rust");
      edit("/client/client.ts", "ts");
      expect(saves).toEqual([["/src/lib.rs", "rust"]]);
      vi.advanceTimersByTime(DELAY);
      expect(saves).toEqual([
        ["/src/lib.rs", "rust"],
        ["/client/client.ts", "ts"],
      ]);
    });
  });
}
