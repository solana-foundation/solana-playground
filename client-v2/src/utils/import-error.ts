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
}

if (import.meta.vitest) {
  const { describe, expect, it } = import.meta.vitest;
  const { isPlainRefusal } = await import("@/shared/lib/plain-refusal");

  describe("utils/import-error", () => {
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

    it("keeps a GitHub failure nobody expected reportable", () => {
      expect(isPlainRefusal(new GithubImportError("x", "other"))).toBe(false);
      expect(isPlainRefusal(new GithubFileError("x", "other"))).toBe(false);
    });

    it("makes a repository that is no program a plain refusal", () => {
      expect(isPlainRefusal(new ConversionError("x", "no-source"))).toBe(true);
      expect(isPlainRefusal(new ConversionError("x", "unsupported"))).toBe(
        true
      );
    });
  });
}
