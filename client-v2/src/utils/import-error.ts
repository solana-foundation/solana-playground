// Dependency-free, like `server-error.ts`: a slice reads these without
// booting the `utils` barrel.

/** Thrown when the user closes the program selection without choosing */
export class ImportCancelledError extends Error {
  constructor() {
    super("Import cancelled");
    this.name = "ImportCancelledError";
  }
}

/**
 * Why a GitHub import could not read the repository or one of its files, as
 * telemetry reports it; `network` is a request that got no answer
 */
export type GithubImportReason =
  | "not-found"
  | "rate-limited"
  | "too-large"
  | "no-source"
  | "network"
  | "other";

/**
 * A GitHub import failure with the reason telemetry reports; `message` is what
 * the user reads (spec `client-v2-project-files`, "Import failures carry an
 * enumerated reason")
 */
export class GithubImportError extends Error {
  constructor(message: string, readonly reason: GithubImportReason) {
    super(message);
    this.name = "GithubImportError";
  }

  /**
   * Every reason but `other` is the link's or the network's doing, which the
   * user reads and acts on: a plain refusal (`isPlainRefusal`), shown and
   * not reported. `other` is a failure nobody expected
   */
  get isPlain() {
    return this.reason !== "other";
  }
}

/**
 * A `GithubImportError` from downloading one file of a tree GitHub listed,
 * so the repository itself was found
 */
export class GithubFileError extends GithubImportError {
  constructor(message: string, reason: GithubImportReason) {
    super(message, reason);
    this.name = "GithubFileError";
  }

  /**
   * A 404 on a file GitHub just listed is our request gone wrong, not the
   * link's: reported, unlike a missing repository
   */
  override get isPlain() {
    return super.isPlain && this.reason !== "not-found";
  }
}

/** Why an import's files could not become a project, as telemetry reports it */
export type ConversionReason = "unsupported" | "no-source";

/**
 * An import refused or converted to nothing; `message` is what the user reads
 * (spec `client-v2-project-files`, "Import failures carry an enumerated
 * reason")
 */
export class ConversionError extends Error {
  constructor(message: string, readonly reason: ConversionReason) {
    super(message);
    this.name = "ConversionError";
  }

  /**
   * A repository that is no program, or holds no code, is the user's to
   * change: a plain refusal (`isPlainRefusal`), shown and not reported
   */
  get isPlain() {
    return true;
  }
}

/**
 * A `ConversionError` from the conversion itself: a framework recognised the
 * files and converted them to nothing
 */
export class ConversionFailedError extends ConversionError {
  constructor(message: string) {
    super(message, "unsupported");
    this.name = "ConversionFailedError";
  }

  /** Our conversion failing, not the repository's doing: reported */
  override get isPlain() {
    return false;
  }
}

if (import.meta.vitest) {
  const { beforeAll, describe, expect, it } = import.meta.vitest;

  describe("utils/import-error", () => {
    // Imported here, so the module itself stays dependency-free
    let isPlainRefusal: typeof import("@/shared/lib/plain-refusal").isPlainRefusal;
    beforeAll(async () => {
      ({ isPlainRefusal } = await import("@/shared/lib/plain-refusal"));
    });

    it("makes a GitHub refusal the user can act on a plain refusal", () => {
      for (const reason of [
        "not-found",
        "rate-limited",
        "too-large",
        "no-source",
        "network",
      ] as const) {
        expect(isPlainRefusal(new GithubImportError("x", reason))).toBe(true);
      }
      expect(isPlainRefusal(new GithubFileError("x", "no-source"))).toBe(true);
    });

    it("keeps a file missing from a tree GitHub just listed reportable", () => {
      // The repository was found: a 404 on one of its files is our request
      expect(isPlainRefusal(new GithubFileError("x", "not-found"))).toBe(false);
    });

    it("makes a repository that is no program a plain refusal", () => {
      for (const reason of ["unsupported", "no-source"] as const) {
        expect(isPlainRefusal(new ConversionError("x", reason))).toBe(true);
      }
    });

    it("keeps a conversion that fails on its own side reportable", () => {
      // A framework recognised the files, then converted them to nothing
      expect(isPlainRefusal(new ConversionFailedError("x"))).toBe(false);
    });

    it("keeps a GitHub failure nobody expected reportable", () => {
      expect(isPlainRefusal(new GithubImportError("x", "other"))).toBe(false);
      expect(isPlainRefusal(new GithubFileError("x", "other"))).toBe(false);
    });
  });
}
