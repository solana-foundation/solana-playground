/**
 * The exclude lists of the quality checks: one key per line, `#` comment lines, and a list that only shrinks against
 * the base branch's copy.
 */
import { execFile } from "child_process";
import { promisify } from "util";

/** The keys of an exclude list, without comment lines, blank lines, or trailing spaces */
export const parseExcluded = (text) =>
  text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line && !line.startsWith("#"));

/** Keys listed more than once, each named once */
export const duplicateLines = (lines) => [
  ...new Set(lines.filter((k, i) => lines.indexOf(k) !== i)),
];

/**
 * Lines of `head` the base branch's list lacks, except the keys in `allowed`; a base branch without the list
 * (`undefined`) adds none.
 */
export const addedLines = (base, head, allowed = new Set()) => {
  if (base === undefined) return [];
  const had = new Set(base);
  return head.filter((k) => !had.has(k) && !allowed.has(k));
};

/** The list at `ref`, read with git from the repository at `repoDir`; `undefined` when `ref` has no such file */
export const readExcludedAt = async (repoDir, ref, relPath) => {
  const git = (...args) =>
    promisify(execFile)("git", args, { cwd: repoDir, maxBuffer: 16 << 20 });
  // ls-tree prints nothing for a missing path and fails on a bad ref, so a typo in the ref is not read as "no list"
  const { stdout: listed } = await git(
    "ls-tree",
    "--full-tree",
    "--name-only",
    ref,
    "--",
    relPath
  );
  if (!listed.trim()) return undefined;
  const { stdout } = await git("show", `${ref}:${relPath}`);
  return parseExcluded(stdout);
};
