/** Git for the quality scripts: an environment free of a hook's repository variables, and a file read at a ref. */
import { execFile } from "child_process";
import { promisify } from "util";

// `git rev-parse --local-env-vars`, plus GIT_INTERNAL_SUPER_PREFIX for older git, which newer git dropped
// A hook's GIT_DIR outranks a child's cwd, so under pre-push a temporary repository's git acted on the pushing one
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

const GIT = "git";
const MAX_OUTPUT_BYTES = 16 << 20;

/** The argument lists the quality scripts pass to {@link git} */
export const GIT_ARGS = {
  mergeBase: (ref) => ["merge-base", ref, "HEAD"],
  listAt: (ref, paths) => [
    "ls-tree",
    "--full-tree",
    "--name-only",
    ref,
    "--",
    ...paths,
  ],
  listAllAt: (ref, paths) => [
    "ls-tree",
    "-r",
    "--full-tree",
    "--name-only",
    ref,
    "--",
    ...paths,
  ],
  show: (ref, relPath) => ["show", `${ref}:${relPath}`],
  untracked: ["ls-files", "--others", "--exclude-standard"],
};

export const gitEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !REPO_VARS.has(name))
  );

/** Runs git in `repoDir` under {@link gitEnv}; rejects on a non-zero exit */
export const git = (repoDir, ...args) =>
  promisify(execFile)(GIT, args, {
    cwd: repoDir,
    env: gitEnv(),
    maxBuffer: MAX_OUTPUT_BYTES,
  });

/** The merge base of `ref` and `HEAD`; rejects on a ref git cannot read */
export const mergeBase = async (repoDir, ref) =>
  (await git(repoDir, ...GIT_ARGS.mergeBase(ref))).stdout.trim();

/** The text of `relPath` at `ref`, or `undefined` when `ref` has no such path; rejects on a ref git cannot read */
export const readAt = async (repoDir, ref, relPath) => {
  // ls-tree prints nothing for a missing path and fails on a bad ref, so a typo in the ref is not read as "no file"
  const { stdout: listed } = await git(
    repoDir,
    ...GIT_ARGS.listAt(ref, [relPath])
  );
  if (!listed.trim()) return undefined;
  return (await git(repoDir, ...GIT_ARGS.show(ref, relPath))).stdout;
};
