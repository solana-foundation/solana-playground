/**
 * How Rust Analyzer gets a crate: fetched once, however many asks overlap.
 *
 * Every editor update asks for each crate the code names that is not loaded
 * yet, and every loaded crate asks for its own dependencies. Before a load
 * finished nothing marked it, so the asks that overlapped it each fetched the
 * crate again: a project's first open sent about 100 requests for 30 crates,
 * `serde.toml` 14 times. On a slow connection that burst held up the session
 * read and the sync requests until their timeouts gave up (HOO-3152,
 * SOLANA-PLAYGROUND-3K and -4P). An ask that overlaps a load now waits on it.
 */

/**
 * Cached crate names for Rust Analyzer.
 *
 * - `full`: Crate has been fully loaded.
 * - `empty`: Crate has been loaded with no content to give intellisense for the crate name.
 * Full crate will be loaded when `crate_name::*` is used in the model content. A
 * failed fetch that may pass next time leaves it here too.
 * - `missing`: Crate files did not load; loaded with no content and not asked for again.
 */
export type CrateStatus = "full" | "empty" | "missing";

/** How a crate is loaded: imported by name, or only as another's dependency */
type CrateKind = "importable" | "transitive";

/** One crate for the analyzer: with no `code`, only its name resolves */
export interface CrateFiles {
  name: string;
  code?: string;
  manifest?: string;
  /** Loaded only as another crate's dependency */
  transitive?: boolean;
}

export interface CrateLoadDeps {
  /** What each crate has been loaded as so far */
  cachedNames: Map<string, CrateStatus>;
  /** A file's text; throws when it did not load */
  fetchText: (url: string) => Promise<string>;
  /** The analyzer's `loadDependency`; @returns the crates this one needs */
  loadIntoAnalyzer: (crate: CrateFiles) => Promise<string[] | void>;
  /** Whether a crate may be imported by name */
  isImportable: (name: string) => boolean;
  /** Whether a crate loads only as another crate's dependency */
  isTransitive: (name: string) => boolean;
  /** Whether a failed fetch means the file does not exist */
  isFileMissing: (error: unknown) => boolean;
  warn: (message: string, error: unknown) => void;
}

/**
 * @returns three loaders: `full(name)` loads a crate and its dependencies,
 * recursively; `transitive(name)` does the same for a crate only another one
 * needs; `empty(name)` loads its name alone, until the code uses it
 */
export const crateLoadersWith = (deps: CrateLoadDeps) => {
  const { cachedNames } = deps;
  /** Full loads in progress, by crate name */
  const loading = new Map<string, Promise<void>>();
  /** Name-only loads in progress, by crate name */
  const naming = new Map<string, Promise<void>>();

  /** Runs a load once per crate: an ask that overlaps it gets the same one */
  const runOnceWith =
    (inProgress: Map<string, Promise<void>>) =>
    (run: (name: string) => Promise<void>) =>
    (name: string) => {
      const running = inProgress.get(name);
      if (running) return running;
      const started = run(name).finally(() => inProgress.delete(name));
      inProgress.set(name, started);
      return started;
    };

  /** Loads a crate's name alone, unless a load of it has already finished */
  const loadName = runOnceWith(naming)(async (name) => {
    if (cachedNames.has(name)) return;
    await deps.loadIntoAnalyzer({ name });
    // Never over a full load that finished meanwhile
    if (!cachedNames.has(name)) cachedNames.set(name, "empty");
  });

  /** Whether a crate needs nothing more: loaded, or known to be missing */
  const isSettled = (name: string) => {
    const status = cachedNames.get(name);
    return status === "full" || status === "missing";
  };

  const loadFullFor = (kind: CrateKind) => async (name: string) => {
    let code: string, manifest: string;
    try {
      // Both requests settle before the load ends: one that failed while the
      // other still downloads would otherwise let the next ask send it again
      const [rs, toml] = await Promise.allSettled([
        deps.fetchText(`/crates/${name}.rs`),
        deps.fetchText(`/crates/${name}.toml`),
      ]);
      if (rs.status === "rejected") throw rs.reason;
      if (toml.status === "rejected") throw toml.reason;
      [code, manifest] = [rs.value, toml.value];
    } catch (e) {
      // Only its name resolves then, as before its first use; a missing file
      // must not reach the WASM, which panics on a manifest it cannot parse.
      // A network failure or a 5xx is asked for again on its next use; a
      // missing file is not.
      const isMissing = deps.isFileMissing(e);
      deps.warn(
        isMissing
          ? `Rust Analyzer: crate \`${name}\` is missing (\`yarn generate-crates\`)`
          : `Rust Analyzer: crate \`${name}\` did not load, retried on its next use`,
        e
      );
      await loadName(name);
      cachedNames.set(name, isMissing ? "missing" : "empty");
      return;
    }

    const neededCrates =
      (await deps.loadIntoAnalyzer({
        name,
        code,
        manifest,
        transitive: kind === "transitive",
      })) ?? [];
    // Marked before its dependencies load, so one that needs it back returns
    cachedNames.set(name, "full");

    // A dependency that fails is warned under its own name: this crate has
    // loaded, and every ask waiting on it would otherwise fail with the
    // dependency's error
    const loadDependencyFor = (dependencyKind: CrateKind) => (crate: string) =>
      loadFor(dependencyKind)(crate).catch((e) =>
        deps.warn(
          `Rust Analyzer: crate \`${crate}\`, needed by \`${name}\`, did not load`,
          e
        )
      );
    await Promise.all(
      neededCrates.flatMap((crate) => {
        if (deps.isImportable(crate))
          return [loadDependencyFor("importable")(crate)];
        if (deps.isTransitive(crate))
          return [loadDependencyFor("transitive")(crate)];
        return [];
      })
    );
  };

  const loadFor =
    (kind: CrateKind) =>
    async (name: string): Promise<void> => {
      if (isSettled(name)) return;
      // A second ask while the crate loads waits on that load
      return runOnceWith(loading)(loadFullFor(kind))(name);
    };

  const empty = async (name: string): Promise<void> => {
    if (isSettled(name)) return;
    // A full load in progress covers it
    const inProgress = loading.get(name);
    if (inProgress) return inProgress;
    return loadName(name);
  };

  return {
    full: loadFor("importable"),
    transitive: loadFor("transitive"),
    empty,
  };
};

if (import.meta.vitest) {
  const { describe, it, expect, vi } = import.meta.vitest;

  describe("components/Editor/Monaco/languages/rust/rust-analyzer/crate-loads", () => {
    /** A fetch that answers only when the test lets it */
    const deferredFetch = () => {
      const waiting: Array<() => void> = [];
      const fetchText = vi.fn(
        (url: string) =>
          new Promise<string>((resolve) => waiting.push(() => resolve(url)))
      );
      const answerAll = async () => {
        for (const answer of waiting.splice(0)) answer();
        // Let the awaits after each answer run before the next round
        await new Promise((resolve) => setTimeout(resolve, 0));
      };
      return { fetchText, answerAll };
    };

    /** A gate the name-only loads wait at until the test opens it */
    const gate = () => {
      const { promise: opened, resolve: open } = Promise.withResolvers<void>();
      return { opened, open };
    };

    const setup = (
      overrides: Pick<Partial<CrateLoadDeps>, "fetchText" | "isFileMissing"> & {
        needs?: Record<string, string[]>;
        /** Name-only loads wait for it */
        names?: Promise<void>;
        /** Full loads of these crates reject, as a WASM panic would */
        panics?: string[];
      }
    ) => {
      const cachedNames = new Map<string, CrateStatus>();
      const loadIntoAnalyzer = vi.fn(async ({ name, code }: CrateFiles) => {
        if (code === undefined) {
          await overrides.names;
          return undefined;
        }
        if (overrides.panics?.includes(name)) throw new Error(`panic: ${name}`);
        return overrides.needs?.[name] ?? [];
      });
      const warn = vi.fn();
      const deps: CrateLoadDeps = {
        cachedNames,
        fetchText: overrides.fetchText ?? vi.fn(async (url: string) => url),
        loadIntoAnalyzer,
        isImportable: () => true,
        isTransitive: () => false,
        isFileMissing: overrides.isFileMissing ?? (() => false),
        warn,
      };
      return { deps, cachedNames, loadIntoAnalyzer, warn };
    };

    const fetchesOf = (fetchText: { mock: { calls: unknown[][] } }) =>
      fetchText.mock.calls.map(([url]) => url);

    const failingFetch = () =>
      vi.fn(async (): Promise<string> => {
        throw new TypeError("Failed to fetch");
      });

    it("fetches a crate once when two asks overlap", async () => {
      const { fetchText, answerAll } = deferredFetch();
      const { deps, cachedNames, loadIntoAnalyzer } = setup({ fetchText });
      const { full } = crateLoadersWith(deps);

      const both = Promise.all([full("serde"), full("serde")]);
      await answerAll();
      await both;

      expect(fetchesOf(fetchText)).toEqual([
        "/crates/serde.rs",
        "/crates/serde.toml",
      ]);
      expect(loadIntoAnalyzer).toHaveBeenCalledTimes(1);
      expect(cachedNames.get("serde")).toBe("full");
    });

    it("fetches a dependency two crates share once", async () => {
      const { fetchText, answerAll } = deferredFetch();
      const { deps } = setup({
        fetchText,
        needs: { anchor: ["serde"], borsh: ["serde"] },
      });
      const { full } = crateLoadersWith(deps);

      const both = Promise.all([full("anchor"), full("borsh")]);
      // Once per level of the graph: the crates, then their dependency
      await answerAll();
      await answerAll();
      await both;

      const serde = fetchesOf(fetchText).filter((url) =>
        String(url).includes("/serde.")
      );
      expect(serde).toEqual(["/crates/serde.rs", "/crates/serde.toml"]);
    });

    it("lets an empty ask wait on a full load in progress", async () => {
      const { fetchText, answerAll } = deferredFetch();
      const { deps, cachedNames, loadIntoAnalyzer } = setup({ fetchText });
      const { full, empty } = crateLoadersWith(deps);

      const loads = Promise.all([full("serde"), empty("serde")]);
      await answerAll();
      await loads;

      expect(loadIntoAnalyzer).toHaveBeenCalledTimes(1);
      expect(cachedNames.get("serde")).toBe("full");
    });

    it("loads a name once when two empty asks overlap", async () => {
      const { deps, cachedNames, loadIntoAnalyzer } = setup({});
      const { empty } = crateLoadersWith(deps);

      await Promise.all([empty("serde"), empty("serde")]);

      expect(loadIntoAnalyzer).toHaveBeenCalledTimes(1);
      expect(cachedNames.get("serde")).toBe("empty");
    });

    it("keeps a full load that finishes before an earlier empty one", async () => {
      const names = gate();
      const { deps, cachedNames } = setup({ names: names.opened });
      const { full, empty } = crateLoadersWith(deps);

      const named = empty("serde");
      await full("serde");
      names.open();
      await named;

      expect(cachedNames.get("serde")).toBe("full");
    });

    it("names a crate once when its full load fails during an empty one", async () => {
      const names = gate();
      const { deps, cachedNames, loadIntoAnalyzer, warn } = setup({
        fetchText: failingFetch(),
        names: names.opened,
      });
      const { full, empty } = crateLoadersWith(deps);

      const both = Promise.all([empty("serde"), full("serde")]);
      names.open();
      await both;

      expect(loadIntoAnalyzer).toHaveBeenCalledTimes(1);
      expect(loadIntoAnalyzer).toHaveBeenCalledWith({ name: "serde" });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(cachedNames.get("serde")).toBe("empty");
    });

    it("keeps a failed load in progress until its other file settles", async () => {
      let answerRs = () => {};
      const fetchText = vi.fn((url: string) =>
        url.endsWith(".toml")
          ? Promise.reject(new TypeError("Failed to fetch"))
          : new Promise<string>((resolve) => (answerRs = () => resolve(url)))
      );
      const { deps, cachedNames } = setup({ fetchText });
      const { full } = crateLoadersWith(deps);

      const first = full("serde");
      await new Promise((resolve) => setTimeout(resolve, 0));
      const second = full("serde");
      answerRs();
      await Promise.all([first, second]);

      // One `.rs` and one `.toml`: the second ask waited on the first
      expect(fetchText).toHaveBeenCalledTimes(2);
      expect(cachedNames.get("serde")).toBe("empty");
    });

    it("settles every overlapping ask on a failed fetch, warning once", async () => {
      const fetchText = failingFetch();
      const { deps, cachedNames, warn } = setup({ fetchText });
      const { full } = crateLoadersWith(deps);

      await Promise.all([full("serde"), full("serde")]);

      // One `.rs` and one `.toml`
      expect(fetchText).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain("retried on its next use");
      expect(cachedNames.get("serde")).toBe("empty");
    });

    it("hands an analyzer failure to every waiter and asks again next time", async () => {
      const { deps, cachedNames, loadIntoAnalyzer } = setup({
        panics: ["serde"],
      });
      const { full } = crateLoadersWith(deps);

      const results = await Promise.allSettled([full("serde"), full("serde")]);
      expect(results.map(({ status }) => status)).toEqual([
        "rejected",
        "rejected",
      ]);
      expect(cachedNames.has("serde")).toBe(false);

      loadIntoAnalyzer.mockResolvedValueOnce([]);
      await full("serde");
      expect(cachedNames.get("serde")).toBe("full");
    });

    it("warns about a failed dependency by its name and loads the crate", async () => {
      const { deps, cachedNames, warn } = setup({
        needs: { anchor: ["serde"] },
        panics: ["serde"],
      });

      await crateLoadersWith(deps).full("anchor");

      expect(cachedNames.get("anchor")).toBe("full");
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain("`serde`, needed by `anchor`");
    });

    it("passes a transitive crate on as transitive", async () => {
      const { deps, loadIntoAnalyzer } = setup({});

      await crateLoadersWith(deps).transitive("serde_derive");

      expect(loadIntoAnalyzer).toHaveBeenCalledWith(
        expect.objectContaining({ name: "serde_derive", transitive: true })
      );
    });

    it("settles a crate that needs itself back", async () => {
      const { deps, cachedNames } = setup({
        needs: { a: ["b"], b: ["a"] },
      });

      await crateLoadersWith(deps).full("a");

      expect(cachedNames.get("a")).toBe("full");
      expect(cachedNames.get("b")).toBe("full");
    });

    it("fetches again on the next ask after a failed load", async () => {
      const fetchText = vi
        .fn<(url: string) => Promise<string>>()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockImplementation(async (url) => url);
      const { deps, cachedNames } = setup({ fetchText });
      const { full } = crateLoadersWith(deps);

      await full("serde");
      expect(cachedNames.get("serde")).toBe("empty");

      await full("serde");
      expect(cachedNames.get("serde")).toBe("full");
    });

    it("does not ask again for a missing crate", async () => {
      const fetchText = vi.fn(async () => {
        throw new Error("Request failed (404): /crates/nope.rs");
      });
      const { deps, cachedNames, loadIntoAnalyzer } = setup({
        fetchText,
        isFileMissing: () => true,
      });
      const { full } = crateLoadersWith(deps);

      await full("nope");
      // The first ask's `.rs` and `.toml`
      expect(fetchText).toHaveBeenCalledTimes(2);
      await full("nope");

      expect(cachedNames.get("nope")).toBe("missing");
      expect(fetchText).toHaveBeenCalledTimes(2);
      expect(loadIntoAnalyzer).toHaveBeenCalledWith({ name: "nope" });
    });
  });
}
