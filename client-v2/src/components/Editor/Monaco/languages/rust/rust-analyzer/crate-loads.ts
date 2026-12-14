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
 * Full crate will be loaded when `crate_name::*` is used in the model content.
 * - `missing`: Crate files did not load; loaded with no content and not asked for again.
 */
export type CrateStatus = "full" | "empty" | "missing";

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
 * @returns how to load a crate: `full` with its dependencies, recursively;
 * `transitive`, the same for a crate only another one needs; `empty`, its
 * name alone, until the code uses it
 */
export const createCrateLoader = (deps: CrateLoadDeps) => {
  const { cachedNames } = deps;
  /** Full loads in progress, by crate name */
  const loading = new Map<string, Promise<void>>();

  /** Whether a crate needs nothing more: loaded, or known to be missing */
  const isSettled = (name: string) => {
    const status = cachedNames.get(name);
    return status === "full" || status === "missing";
  };

  const loadFull = async (name: string, transitive: boolean) => {
    const status = cachedNames.get(name);
    let code: string, manifest: string;
    try {
      [code, manifest] = await Promise.all([
        deps.fetchText(`/crates/${name}.rs`),
        deps.fetchText(`/crates/${name}.toml`),
      ]);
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
      if (status !== "empty") await deps.loadIntoAnalyzer({ name });
      cachedNames.set(name, isMissing ? "missing" : "empty");
      return;
    }

    const neededCrates =
      (await deps.loadIntoAnalyzer({ name, code, manifest, transitive })) ?? [];
    // Marked before its dependencies load, so one that needs it back returns
    cachedNames.set(name, "full");

    await Promise.all(
      neededCrates.flatMap((crate) => {
        if (deps.isImportable(crate)) return [load(crate, false)];
        if (deps.isTransitive(crate)) return [load(crate, true)];
        return [];
      })
    );
  };

  const load = async (name: string, transitive: boolean): Promise<void> => {
    if (isSettled(name)) return;
    // A second ask while the crate loads waits on that load
    const inProgress = loading.get(name);
    if (inProgress) return inProgress;

    const loaded = loadFull(name, transitive).finally(() =>
      loading.delete(name)
    );
    loading.set(name, loaded);
    return loaded;
  };

  const empty = async (name: string): Promise<void> => {
    if (isSettled(name)) return;
    // A full load in progress covers it
    const inProgress = loading.get(name);
    if (inProgress) return inProgress;

    await deps.loadIntoAnalyzer({ name });
    cachedNames.set(name, "empty");
  };

  return {
    full: (name: string) => load(name, false),
    transitive: (name: string) => load(name, true),
    empty,
  };
};

if (import.meta.vitest) {
  const { describe, it, expect, vi } = import.meta.vitest;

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

  const setup = (
    overrides: Pick<Partial<CrateLoadDeps>, "fetchText" | "isFileMissing"> & {
      needs?: Record<string, string[]>;
    }
  ) => {
    const cachedNames = new Map<string, CrateStatus>();
    const loadIntoAnalyzer = vi.fn(async ({ name, code }: CrateFiles) =>
      code === undefined ? undefined : overrides.needs?.[name] ?? []
    );
    const deps: CrateLoadDeps = {
      cachedNames,
      fetchText: overrides.fetchText ?? vi.fn(async (url: string) => url),
      loadIntoAnalyzer,
      isImportable: () => true,
      isTransitive: () => false,
      isFileMissing: overrides.isFileMissing ?? (() => false),
      warn: vi.fn(),
    };
    return { deps, cachedNames, loadIntoAnalyzer };
  };

  const fetchesOf = (fetchText: { mock: { calls: unknown[][] } }) =>
    fetchText.mock.calls.map(([url]) => url);

  describe("rust-analyzer/crate-loads", () => {
    it("fetches a crate once when two asks overlap", async () => {
      const { fetchText, answerAll } = deferredFetch();
      const { deps, cachedNames, loadIntoAnalyzer } = setup({ fetchText });
      const { full } = createCrateLoader(deps);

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
      const { full } = createCrateLoader(deps);

      const both = Promise.all([full("anchor"), full("borsh")]);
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
      const { full, empty } = createCrateLoader(deps);

      const loads = Promise.all([full("serde"), empty("serde")]);
      await answerAll();
      await loads;

      expect(loadIntoAnalyzer).toHaveBeenCalledTimes(1);
      expect(cachedNames.get("serde")).toBe("full");
    });

    it("passes a transitive crate on as transitive", async () => {
      const { deps, loadIntoAnalyzer } = setup({});

      await createCrateLoader(deps).transitive("serde_derive");

      expect(loadIntoAnalyzer).toHaveBeenCalledWith(
        expect.objectContaining({ name: "serde_derive", transitive: true })
      );
    });

    it("settles a crate that needs itself back", async () => {
      const { deps, cachedNames } = setup({
        needs: { a: ["b"], b: ["a"] },
      });

      await createCrateLoader(deps).full("a");

      expect(cachedNames.get("a")).toBe("full");
      expect(cachedNames.get("b")).toBe("full");
    });

    it("fetches again on the next ask after a failed load", async () => {
      const fetchText = vi
        .fn<(url: string) => Promise<string>>()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockImplementation(async (url) => url);
      const { deps, cachedNames } = setup({ fetchText });
      const { full } = createCrateLoader(deps);

      await full("serde");
      expect(cachedNames.get("serde")).toBe("empty");

      await full("serde");
      expect(cachedNames.get("serde")).toBe("full");
    });

    it("never asks again for a missing crate", async () => {
      const fetchText = vi.fn(async () => {
        throw new Error("Request failed (404): /crates/nope.rs");
      });
      const { deps, cachedNames } = setup({
        fetchText,
        isFileMissing: () => true,
      });
      const { full } = createCrateLoader(deps);

      await full("nope");
      await full("nope");

      expect(cachedNames.get("nope")).toBe("missing");
      expect(fetchText).toHaveBeenCalledTimes(2);
    });
  });
}
