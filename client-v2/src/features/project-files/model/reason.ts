import { isPlainRefusal } from "@/shared/lib/plain-refusal";
import {
  ConversionError,
  ConversionFailedError,
  GithubFileError,
  GithubImportError,
} from "@/utils/import-error";

import type { ImportReason } from "./telemetry";

/**
 * The reason an import or a GitHub link view reports for a failure, read from
 * the error's type, never from its message: a `GithubImportError` and a
 * `ConversionError` carry theirs (a request that got no answer is already
 * `network` in the former); anything else is `other`.
 *
 * @param error what the import threw
 * @returns the reason telemetry sends
 */
export const importReasonOf = (error: unknown): ImportReason => {
  if (error instanceof GithubImportError) return error.reason;
  if (error instanceof ConversionError) return error.reason;
  // By name: `ExplorerLimitError` lives in the utils barrel, which this
  // module does not boot. A file over the explorer's limit is too large to
  // import, as a tree GitHub truncated is
  if (error instanceof Error && error.name === "ExplorerLimitError") {
    return "too-large";
  }
  return "other";
};

/**
 * Whether an import or a GitHub link view failed for a reason the link or
 * the user's network caused: every reason but `other`, which is the failure
 * nobody expected, and a 404 on a file GitHub just listed, which is ours.
 * Such an expected failure is logged, not reported, so telemetry's
 * `reason` is its only count: a regression that fails every link with one
 * reason (say, `no-source` from a broken file filter) shows as that reason's
 * share rising, not in error tracking.
 *
 * @param error what the import threw
 */
export const isExpectedImportFailure = (error: unknown) =>
  // An import failure answers for itself (`isPlain`), so this and a dialog's
  // report decision cannot drift: a file GitHub just listed answering 404
  // is `not-found` to telemetry, yet ours to hear about, and so is a
  // conversion that failed on its own side
  isPlainRefusal(error) && importReasonOf(error) !== "other";

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  /** The explorer's refusal of a file over its size limit */
  const limitError = () => {
    const error = new Error("src/processor.rs is 165 KB.") as Error & {
      isPlain: boolean;
    };
    error.name = "ExplorerLimitError";
    error.isPlain = true;
    return error;
  };

  describe("features/project-files/model/reason", () => {
    it.each([
      ["not-found", new GithubImportError("not found", "not-found")],
      ["rate-limited", new GithubImportError("limit", "rate-limited")],
      ["too-large", new GithubImportError("truncated", "too-large")],
      ["no-source", new GithubImportError("no code", "no-source")],
      ["network", new GithubImportError("no answer", "network")],
      ["other", new GithubImportError("status 500", "other")],
      ["unsupported", new ConversionError("not a program", "unsupported")],
      ["no-source", new ConversionError("no code", "no-source")],
      ["too-large", limitError()],
      ["other", new Error("Invalid program url")],
      ["other", new TypeError("Cannot read properties of undefined")],
      ["other", "a string"],
    ] as const)("reads %s from the error's type", (reason, error) => {
      expect(importReasonOf(error)).toBe(reason);
    });

    it.each([
      [true, new GithubImportError("not found", "not-found")],
      [true, new GithubImportError("no code", "no-source")],
      [true, new GithubImportError("no answer", "network")],
      [true, new GithubImportError("limit", "rate-limited")],
      [true, new GithubImportError("truncated", "too-large")],
      [true, new ConversionError("not a program", "unsupported")],
      [true, new ConversionError("no code", "no-source")],
      [true, limitError()],
      [false, new ConversionFailedError("empty")],
      [false, new GithubImportError("status 500", "other")],
      // A file GitHub just listed answering 404 is our request gone wrong
      [false, new GithubFileError("missing", "not-found")],
      [false, new TypeError("Cannot read properties of undefined")],
    ] as const)("says %s for %s", (expected, error) => {
      expect(isExpectedImportFailure(error)).toBe(expected);
    });

    it("ignores the message", () => {
      expect(importReasonOf(new Error("rate limit reached (404)"))).toBe(
        "other"
      );
      expect(importReasonOf(new Error("Failed to fetch"))).toBe("other");
    });
  });
}
