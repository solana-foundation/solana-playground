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

// What git itself clears before it works in another repository (`git rev-parse --local-env-vars`),
// the list sync-upstream's repoEnv strips too, plus GIT_INTERNAL_SUPER_PREFIX, which git 2.39 still
// lists. A git hook exports GIT_DIR, and it outranks a child's working directory: under pre-push,
// git run in a temporary repository acted on the pushing one.
const REPO_VARS = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_PREFIX",
  "GIT_INTERNAL_SUPER_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_COMMON_DIR",
]);

/** The environment for a git child, without the variables that pin git to one repository */
export const gitEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !REPO_VARS.has(name))
  );

/** The list at `ref`, read with git from the repository at `repoDir`; `undefined` when `ref` has no such file */
export const readExcludedAt = async (repoDir, ref, relPath) => {
  const git = (...args) =>
    promisify(execFile)("git", args, {
      cwd: repoDir,
      env: gitEnv(),
      maxBuffer: 16 << 20,
    });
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
