#!/usr/bin/env node
// Merge upstream (solpg/master) into foundation/master on a sync branch and open or update its PR.
//
// Usage:
//   sync-upstream.mjs message <from> <to>   print the commit message for from..to
//   sync-upstream.mjs synced-to <subject>   print the <to> hash a sync commit subject names
//   sync-upstream.mjs prepare [<upstream commit>]
//                                           fetch, merge into a sync worktree, commit when nothing conflicts
//   sync-upstream.mjs commit [<worktree>]   commit the merge after conflicts were resolved by hand
//   sync-upstream.mjs publish [<worktree>]  push the sync branch and open or update the PR
//   sync-upstream.mjs assets <worktree> [<upstream commit>]
//                                           import upstream's asset changes into client-v2/public/
//
// Env overrides: UPSTREAM_REMOTE (solpg), UPSTREAM_BRANCH (master), TARGET_REMOTE (foundation),
//   TARGET_BRANCH (master), PUSH_REMOTE (hoodieshq), SYNC_BRANCH_PREFIX (sync/),
//   WORKTREE_ROOT (<main checkout>/.worktrees), SYNC_NO_SIGN (unset; 1 commits unsigned, dry runs only).
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const env = process.env;
const UPSTREAM_REMOTE = env.UPSTREAM_REMOTE || "solpg";
const UPSTREAM_BRANCH = env.UPSTREAM_BRANCH || "master";
const TARGET_REMOTE = env.TARGET_REMOTE || "foundation";
const TARGET_BRANCH = env.TARGET_BRANCH || "master";
const PUSH_REMOTE = env.PUSH_REMOTE || "hoodieshq";
const SYNC_BRANCH_PREFIX = env.SYNC_BRANCH_PREFIX || "sync/";

const SUBJECT_PREFIX = "chore(upstream): ";
// Matches the squash subjects ("sync to") and the merge subjects ("merge <remote>/<branch> to").
const SUBJECT_RE =
  /^chore\(upstream\): (sync|merge [^ ]+) to [0-9a-f]+ \(([0-9a-f]+)\.\.([0-9a-f]+)\)$/;

// "<path> <regex>": a hit is content the merge brings back that foundation/master lacks; no regex means the path itself.
export const GUARDS = [
  "compose.yaml ^x-client:",
  "compose.yaml ^  client(-prod|-standalone)?:",
  "client-v2/scripts/update-static.mjs",
  "server/src/routes/share.rs",
  ".gitmodules",
  ".github/workflows/reusable-checks.yml \\bclient(/|$)",
  "wasm/build.sh \\bclient\\b(?!-)",
];

export const ASSETS_URL = "https://github.com/solana-playground/assets.git";
const PUBLIC_DIR = "client-v2/public";
const IMPORT_LIST = "client-v2/scripts/assets-import.txt";
const ASSETS_COMMIT = "client-v2/scripts/assets-commit.txt";
const MARKDOWN_TUTORIALS = "client-v2/src/tutorials/markdown-tutorials.json";
const OPTIMISE_IMAGE = "client-v2/scripts/optimise-image.mjs";
// `yarn install` refuses to run without the wasm packages, so a fresh worktree needs `yarn setup` for these
const OPTIMISER_PACKAGES = ["sharp", "svgo"];

// Asset paths the fork changed, so `assets` reports upstream's change to them and never writes it.
export const FORK_OWNED = [
  /^favicon[^/]*$/,
  /^apple-touch-icon\.png$/,
  /^icon-[^/]*\.png$/,
  /^index\.html$/,
  /^manifest\.json$/,
  /^og\.png$/,
  /^programs\/programs\.json$/,
];

/** The `<to>` hash a sync commit subject names, or `undefined` for any other subject. */
export const parseSyncedTo = (subject) => SUBJECT_RE.exec(subject)?.[3];

/** The entries of an import list: one path a line, `#` starts a comment, a trailing `/` marks a folder. */
export const parseImportList = (text) =>
  text
    .split("\n")
    .map((line) => line.replace(/#.*/, "").trim())
    .filter(Boolean);

/** Whether an asset path is imported: an entry covers it, or it is in an enabled Markdown tutorial's folder. */
export const isImported = (entries, tutorials, file) =>
  entries.some((entry) =>
    entry.endsWith("/") ? file.startsWith(entry) : file === entry
  ) || tutorials.some((name) => file.startsWith(`tutorials/${name}/`));

export const isForkOwned = (file) => FORK_OWNED.some((re) => re.test(file));

/** One `- <hash8> <subject>` line per commit, oldest first; body lines become `  * ` sub-bullets. */
export const formatMessage = (upstreamRef, from8, to8, commits) =>
  `${SUBJECT_PREFIX}merge ${upstreamRef} to ${to8} (${from8}..${to8})\n\n` +
  commits
    .flatMap(({ summary, body }) => [
      summary,
      ...body
        .split("\n")
        .filter((line) => !/^[ \t\r\f\v]*$/.test(line))
        .map((line) => `  * ${line.replace(/^\* ?/, "")}`),
    ])
    .map((line) => `${line}\n`)
    .join("");

/** Whether a guard entry fires, given the file's content after the merge and on the target (`undefined`: absent). */
export const isGuardHit = (entry, merged, target) => {
  const source = entry.split(" ").slice(1).join(" ");
  const has = source
    ? (content) =>
        content !== undefined && new RegExp(source, "m").test(content)
    : (content) => content !== undefined;
  return has(merged) && !has(target);
};

const die = (text) => {
  process.stderr.write(`error: ${text}\n`);
  process.exit(1);
};

// What git itself clears before it works in another repository (`git rev-parse --local-env-vars`).
// A git hook exports some of them, GIT_DIR above all, and they outrank `git -C`: with GIT_DIR set
// and GIT_WORK_TREE unset, `git -C <dir> rev-parse --show-toplevel` answers <dir>. No child here
// should see the hook's repository: git calls name theirs with -C, `git clone` makes its own, and
// gh finds its own from the working directory.
export const REPO_VARS = [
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
  "GIT_SHALLOW_FILE",
  "GIT_COMMON_DIR",
];

/** The environment for a child process, without the variables that pin git to one repository. */
export const repoEnv = () =>
  Object.fromEntries(
    Object.entries(env).filter(([name]) => !REPO_VARS.includes(name))
  );

const spawn = (cmd, args, stdio) => {
  const result = spawnSync(cmd, args, {
    encoding: "utf8",
    env: repoEnv(),
    maxBuffer: 256 * 1024 * 1024,
    stdio,
  });
  // A command that never started, or overran the buffer, printed no message of its own
  if (result.error) die(`${cmd}: ${result.error.message}`);
  return result;
};

// Mirrors `set -e`: the failing command's own stderr is the message.
const run = (cmd, args) => {
  const result = spawn(cmd, args, ["ignore", "pipe", "inherit"]);
  if (result.status !== 0) process.exit(result.status ?? 1);
  return result.stdout.replace(/\n+$/, "");
};

const show = (cmd, args) => {
  const result = spawn(cmd, args, "inherit");
  if (result.status !== 0) process.exit(result.status ?? 1);
};

const succeeds = (cmd, args) =>
  spawn(cmd, args, ["ignore", "ignore", "ignore"]).status === 0;

const tryRead = (cmd, args) => {
  const result = spawn(cmd, args, ["ignore", "pipe", "ignore"]);
  return result.status === 0 ? result.stdout : undefined;
};

const git = (cwd, ...args) => run("git", ["-C", cwd, ...args]);

/** The top of the working tree that holds `dir`. */
export const topLevel = (dir) => git(dir, "rev-parse", "--show-toplevel");

const short = (repo, rev) => git(repo, "rev-parse", "--short=8", rev);

const signFlag = () => (env.SYNC_NO_SIGN === "1" ? "--no-gpg-sign" : "-S");

/** The commit message for `from..to`, read from the repository at `repo`. */
export const message = (repo, from, to) =>
  formatMessage(
    `${UPSTREAM_REMOTE}/${UPSTREAM_BRANCH}`,
    short(repo, from),
    short(repo, to),
    git(repo, "rev-list", "--reverse", `${from}..${to}`)
      .split("\n")
      .filter(Boolean)
      .map((sha) => ({
        summary: git(repo, "log", "-1", "--format=- %h %s", "--abbrev=8", sha),
        body: git(repo, "log", "-1", "--format=%b", sha),
      }))
  );

// Foundation merges PRs by squash or rebase, so the previous upstream tip survives only in the subject.
const syncedTipOf = (repo, ref) => {
  const subject = git(
    repo,
    "log",
    "-1",
    "--format=%s",
    "-E",
    "--grep=^chore\\(upstream\\): (sync|merge [^ ]+) to ",
    ref
  );
  const to = parseSyncedTo(subject);
  if (to === undefined) die(`no upstream sync subject on ${ref}`);
  const sha = tryRead("git", [
    "-C",
    repo,
    "rev-parse",
    "--verify",
    "--quiet",
    `${to}^{commit}`,
  ]);
  if (sha === undefined)
    die(`previous sync point ${to} is unknown; fetch ${UPSTREAM_REMOTE}`);
  return sha.trim();
};

const repoSlug = (repo, remote) =>
  run("gh", [
    "repo",
    "view",
    git(repo, "remote", "get-url", remote),
    "--json",
    "nameWithOwner",
    "--jq",
    ".nameWithOwner",
  ]);

const remoteOwner = (repo, remote) =>
  run("gh", [
    "repo",
    "view",
    git(repo, "remote", "get-url", remote),
    "--json",
    "owner",
    "--jq",
    ".owner.login",
  ]);

// Head branch of an open sync PR from the push remote, so a rerun updates that PR instead of opening another.
const openSyncBranch = (owner, slug) =>
  JSON.parse(
    run("gh", [
      "pr",
      "list",
      "--repo",
      slug,
      "--base",
      TARGET_BRANCH,
      "--state",
      "open",
      "--limit",
      "100",
      "--json",
      "headRefName,headRepositoryOwner,title",
    ])
  ).find(
    (pr) =>
      pr.headRepositoryOwner.login === owner &&
      pr.headRefName.startsWith(`${SYNC_BRANCH_PREFIX}merge-`) &&
      pr.title.startsWith(`${SUBJECT_PREFIX}merge `)
  )?.headRefName;

const worktreeOf = (repo, branch) => {
  let worktree;
  for (const line of git(repo, "worktree", "list", "--porcelain").split("\n")) {
    const [key, value] = line.split(" ");
    if (key === "worktree") worktree = line.slice("worktree ".length);
    if (key === "branch" && value === `refs/heads/${branch}`) return worktree;
  }
  return undefined;
};

const stateDir = (wt) =>
  path.join(
    git(wt, "rev-parse", "--path-format=absolute", "--git-dir"),
    "sync-upstream"
  );

const readState = (state, name) =>
  readFileSync(path.join(state, name), "utf8").replace(/\n+$/, "");

const writeState = (state, name, value) =>
  writeFileSync(path.join(state, name), value);

// client/ is upstream's client, which the fork deleted, so upstream's changes there are dropped.
const restoreClient = (wt, target) => {
  git(wt, "rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", "client");
  if (succeeds("git", ["-C", wt, "cat-file", "-e", `${target}:client`])) {
    git(wt, "reset", "-q", target, "--", "client");
    git(wt, "checkout", "--", "client");
  }
  git(wt, "clean", "-fdq", "--", "client");
};

/**
 * Merges `to` into `wt` from `base` without committing, leaving a merge in progress that `git commit` records with
 * parents HEAD and `to`, and drops upstream's client/ changes; conflicts stay for commitMerge to report.
 */
export const mergeUpstream = (wt, base, to, target, msg) => {
  // `git merge` always takes git's own merge base, which predates the last squash sync
  const { status } = spawn(
    "git",
    [
      "-C",
      wt,
      "merge-recursive",
      // With renames on, git reads the fork's client/ deletion as a rename to client-v2/ and merges upstream's client/ changes there.
      "--no-renames",
      base,
      "--",
      "HEAD",
      to,
    ],
    ["ignore", "ignore", "inherit"]
  );
  // 1 is a merge with conflicts; anything else is a merge that never started
  if (status !== 0 && status !== 1) process.exit(status ?? 1);
  const gitPath = (name) =>
    git(wt, "rev-parse", "--path-format=absolute", "--git-path", name);
  writeFileSync(gitPath("MERGE_HEAD"), `${to}\n`);
  writeFileSync(gitPath("MERGE_MODE"), "no-ff");
  writeFileSync(gitPath("MERGE_MSG"), msg);
  restoreClient(wt, target);
};

/** The upstream commit to merge: `arg` when given, which must be in the upstream branch, else the branch's tip. */
export const upstreamCommit = (repo, arg) => {
  const ref = `${UPSTREAM_REMOTE}/${UPSTREAM_BRANCH}`;
  const tip = git(repo, "rev-parse", ref);
  if (arg === undefined) return tip;
  const sha = tryRead("git", [
    "-C",
    repo,
    "rev-parse",
    "--verify",
    "--quiet",
    `${arg}^{commit}`,
  ]);
  if (sha === undefined) die(`${arg} is not a commit`);
  if (
    !succeeds("git", [
      "-C",
      repo,
      "merge-base",
      "--is-ancestor",
      sha.trim(),
      tip,
    ])
  )
    die(`${arg} is not an ancestor of ${ref}`);
  return sha.trim();
};

const guard = (wt, target) => {
  const hits = GUARDS.filter((entry) => {
    const file = entry.split(" ")[0];
    return isGuardHit(
      entry,
      tryRead("git", ["-C", wt, "show", `:${file}`]),
      tryRead("git", ["-C", wt, "show", `${target}:${file}`])
    );
  });
  if (hits.length > 0)
    die(
      `the merge brings back what ${TARGET_REMOTE}/${TARGET_BRANCH} removed: ${hits
        .map((entry) => `\n  ${entry}`)
        .join("")}`
    );
};

const self = () => process.argv[1];

const commitMerge = (repo, wt) => {
  const state = stateDir(wt);
  if (
    !existsSync(path.join(state, "target")) ||
    !existsSync(path.join(state, "to"))
  )
    die(`no prepared sync in ${wt}; run prepare`);
  const target = readState(state, "target");
  const to = readState(state, "to");
  const mergeHead = tryRead("git", [
    "-C",
    wt,
    "rev-parse",
    "-q",
    "--verify",
    "MERGE_HEAD",
  ]);
  if (mergeHead?.trim() !== to)
    die(`no merge of ${short(repo, to)} in progress in ${wt}; run prepare`);

  const unmerged = git(wt, "diff", "--name-only", "--diff-filter=U")
    .split("\n")
    .filter(Boolean);
  if (unmerged.length > 0)
    die(
      `resolve these in ${wt}, stage them, then run: ${self()} commit ${wt}${unmerged
        .map((file) => `\n  ${file}`)
        .join("")}`
    );
  if (
    !succeeds("git", [
      "-C",
      wt,
      "diff",
      "--cached",
      "--quiet",
      target,
      "--",
      "client",
    ])
  )
    die(
      `client/ differs from ${short(
        repo,
        target
      )}; remove it with: git -C ${wt} rm -r --cached -q -- client`
    );
  guard(wt, target);
  if (git(wt, "rev-parse", "HEAD") !== target)
    die(`${wt} moved off ${short(repo, target)} since prepare; run prepare`);

  show("git", [
    "-C",
    wt,
    "commit",
    "-q",
    signFlag(),
    "-F",
    path.join(state, "message.txt"),
  ]);
  writeState(state, "commit", `${git(wt, "rev-parse", "HEAD")}\n`);
  console.log(
    `merge commit ${git(wt, "rev-parse", "--short=8", "HEAD")} on ${git(
      wt,
      "symbolic-ref",
      "--short",
      "HEAD"
    )} in ${wt}`
  );
  console.log(`next, after the user's go-ahead: ${self()} publish ${wt}`);
};

const prepare = (repo, toArg) => {
  git(repo, "fetch", "--quiet", UPSTREAM_REMOTE, UPSTREAM_BRANCH);
  git(repo, "fetch", "--quiet", TARGET_REMOTE, TARGET_BRANCH);

  const target = git(repo, "rev-parse", `${TARGET_REMOTE}/${TARGET_BRANCH}`);
  const to = upstreamCommit(repo, toArg);
  const from = syncedTipOf(repo, `${TARGET_REMOTE}/${TARGET_BRANCH}`);
  if (from === to)
    die(
      `nothing to sync: ${TARGET_REMOTE}/${TARGET_BRANCH} already has ${short(
        repo,
        to
      )}`
    );
  if (!succeeds("git", ["-C", repo, "merge-base", "--is-ancestor", from, to]))
    die(
      `previous sync point ${short(repo, from)} is not an ancestor of ${short(
        repo,
        to
      )}`
    );
  const to8 = short(repo, to);

  const owner = remoteOwner(repo, PUSH_REMOTE);
  const slug = repoSlug(repo, TARGET_REMOTE);
  const branch =
    openSyncBranch(owner, slug) || `${SYNC_BRANCH_PREFIX}merge-${to8}`;

  // Rebuild from the newest target: the previous merge commit is replaced, never stacked on.
  let wt = worktreeOf(repo, branch);
  if (wt !== undefined) {
    if (
      succeeds("git", ["-C", wt, "rev-parse", "-q", "--verify", "MERGE_HEAD"])
    )
      die(
        `a merge is in progress in ${wt}; finish it with commit or run: git -C ${wt} merge --abort`
      );
    if (git(wt, "status", "--porcelain") !== "")
      die(`${wt} has uncommitted changes`);
    git(wt, "checkout", "-q", "-B", branch, target);
  } else {
    const mainCheckout = path.dirname(
      git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir")
    );
    wt = path.join(
      env.WORKTREE_ROOT || path.join(mainCheckout, ".worktrees"),
      branch
    );
    if (existsSync(wt)) die(`${wt} exists but does not hold ${branch}`);
    show("git", [
      "-C",
      repo,
      "worktree",
      "add",
      "-q",
      "-B",
      branch,
      wt,
      target,
    ]);
  }

  const state = stateDir(wt);
  mkdirSync(state, { recursive: true });
  writeState(state, "target", `${target}\n`);
  writeState(state, "to", `${to}\n`);
  rmSync(path.join(state, "commit"), { force: true });
  // Lease on the remote tip seen now, so publish refuses to overwrite a push made after prepare.
  const lease = git(
    repo,
    "ls-remote",
    PUSH_REMOTE,
    `refs/heads/${branch}`
  ).split("\t")[0];
  writeState(state, "lease", `${lease}\n`);
  const text = message(repo, from, to);
  writeState(state, "message.txt", text);

  const count = git(repo, "rev-list", "--count", `${from}..${to}`);
  console.log(
    `range: ${short(repo, from)}..${to8}, ${count} commits; base ${short(
      repo,
      target
    )}; branch ${branch} in ${wt}`
  );
  mergeUpstream(wt, from, to, target, text);
  process.stdout.write(`\n${text}\n`);
  commitMerge(repo, wt);
};

const publish = (repo, wt) => {
  const state = stateDir(wt);
  if (!existsSync(path.join(state, "commit")))
    die(`no committed sync in ${wt}; run prepare`);
  const commit = readState(state, "commit");
  const branch = git(wt, "symbolic-ref", "--short", "HEAD");
  if (git(wt, "rev-parse", "HEAD") !== commit)
    die(`${branch} moved since prepare; run prepare again`);
  if (!/^gpgsig/m.test(git(wt, "cat-file", "commit", commit)))
    die(
      `${short(
        repo,
        commit
      )} is unsigned; run prepare again without SYNC_NO_SIGN`
    );
  if (
    !succeeds("git", [
      "-C",
      wt,
      "diff",
      "--quiet",
      readState(state, "target"),
      commit,
      "--",
      "client",
    ])
  )
    die(`client/ differs from ${TARGET_REMOTE}/${TARGET_BRANCH}`);

  const lease = readState(state, "lease");
  show("git", [
    "-C",
    wt,
    "push",
    `--force-with-lease=refs/heads/${branch}:${lease}`,
    PUSH_REMOTE,
    branch,
  ]);

  const owner = remoteOwner(wt, PUSH_REMOTE);
  const slug = repoSlug(wt, TARGET_REMOTE);
  const lines = readFileSync(path.join(state, "message.txt"), "utf8").split(
    "\n"
  );
  const title = lines[0];
  const bodyFile = path.join(state, "body.md");
  writeFileSync(bodyFile, lines.slice(2).join("\n"));
  const existing = JSON.parse(
    run("gh", [
      "pr",
      "list",
      "--repo",
      slug,
      "--head",
      branch,
      "--base",
      TARGET_BRANCH,
      "--state",
      "open",
      "--json",
      "url,headRepositoryOwner",
    ])
  ).find((pr) => pr.headRepositoryOwner.login === owner)?.url;
  if (existing) {
    show("gh", [
      "pr",
      "edit",
      existing,
      "--title",
      title,
      "--body-file",
      bodyFile,
    ]);
    console.log(existing);
  } else {
    show("gh", [
      "pr",
      "create",
      "--repo",
      slug,
      "--base",
      TARGET_BRANCH,
      "--head",
      `${owner}:${branch}`,
      "--title",
      title,
      "--body-file",
      bodyFile,
    ]);
  }
};

/** A blob's bytes at `rev`, or `undefined` when the path is absent there. */
export const blobAt = (repo, rev, file) => {
  const result = spawnSync(
    "git",
    ["-C", repo, "cat-file", "blob", `${rev}:${file}`],
    {
      env: repoEnv(),
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    }
  );
  return result.status === 0 ? result.stdout : undefined;
};

const sameBytes = (a, b) =>
  a === undefined || b === undefined ? a === b : a.equals(b);

/** The report an upstream file of a tutorial imported whole goes to: `differs` keeps a copy the fork changed. */
export const wholeImportReport = (localBytes, newBytes) => {
  if (localBytes === undefined) return "whole";
  return sameBytes(localBytes, newBytes) ? "current" : "differs";
};

/** A tutorial's upstream files with its `data.json` last: `assets` reads that file as "imported", so an import that stops midway runs whole again. */
export const dataJsonLast = (name, files) => {
  const dataJson = `tutorials/${name}/data.json`;
  return [
    ...files.filter((file) => file !== dataJson),
    ...files.filter((file) => file === dataJson),
  ];
};

const assets = async (wt, toArg) => {
  const to = toArg
    ? git(wt, "rev-parse", "--verify", `${toArg}^{commit}`)
    : syncedTipOf(wt, "HEAD");
  const old = readFileSync(path.join(wt, ASSETS_COMMIT), "utf8").trim();
  const gitlink = /^160000 commit ([0-9a-f]{40})\t/.exec(
    git(wt, "ls-tree", to, "client/public")
  );
  if (!gitlink) die(`${short(wt, to)} has no client/public gitlink`);
  const next = gitlink[1];
  const tutorials = Object.keys(
    JSON.parse(readFileSync(path.join(wt, MARKDOWN_TUTORIALS), "utf8"))
  );
  // The diff of old..next never visits a file upstream left unchanged, so a tutorial listed after the last run is imported whole
  const enabled = tutorials.filter(
    (name) =>
      !existsSync(path.join(wt, PUBLIC_DIR, "tutorials", name, "data.json"))
  );
  if (next === old && enabled.length === 0) {
    console.log(
      `${ASSETS_COMMIT} already names ${next.slice(
        0,
        8
      )}, the assets commit of ${short(wt, to)}`
    );
    return;
  }

  const missing = OPTIMISER_PACKAGES.filter(
    (name) => !existsSync(path.join(wt, "client-v2/node_modules", name))
  );
  if (missing.length > 0)
    die(
      `${missing.join(" and ")} not installed in ${path.join(
        wt,
        "client-v2"
      )}: run \`yarn setup\` there first`
    );

  const state = stateDir(wt);
  mkdirSync(state, { recursive: true });
  const clone = path.join(state, "assets");
  if (existsSync(clone)) git(clone, "fetch", "--quiet", "origin");
  else show("git", ["clone", "--quiet", ASSETS_URL, clone]);
  for (const rev of [old, next])
    if (!succeeds("git", ["-C", clone, "cat-file", "-e", `${rev}^{commit}`]))
      die(`${rev} is not in ${ASSETS_URL}`);

  const entries = parseImportList(
    readFileSync(path.join(wt, IMPORT_LIST), "utf8")
  );

  const report = {
    written: [],
    whole: [],
    current: [],
    forkOwned: [],
    differs: [],
    skipped: [],
    absent: [],
  };
  // The worktree's own optimiser, so the bytes match what its fixed-point test expects
  const { optimiseImage } = await import(
    pathToFileURL(path.join(wt, OPTIMISE_IMAGE)).href
  );
  const optimised = async (bytes, file) =>
    bytes === undefined ? undefined : optimiseImage(file, bytes);

  // Paths of the tutorials imported whole, which the diff leaves alone
  const wholeFiles = new Set();
  for (const name of enabled) {
    const files = git(
      clone,
      "ls-tree",
      "-r",
      "-z",
      "--name-only",
      next,
      "--",
      `tutorials/${name}/`
    )
      .split("\0")
      .filter(Boolean);
    if (files.length === 0) report.absent.push(name);
    for (const file of dataJsonLast(name, files)) {
      wholeFiles.add(file);
      const local = path.join(wt, PUBLIC_DIR, file);
      const localBytes = existsSync(local) ? readFileSync(local) : undefined;
      const newBytes = await optimised(blobAt(clone, next, file), file);
      const target = wholeImportReport(localBytes, newBytes);
      if (target === "whole") {
        mkdirSync(path.dirname(local), { recursive: true });
        writeFileSync(local, newBytes);
      }
      report[target].push(`A ${file}`);
    }
  }

  const changes = git(clone, "diff", "--no-renames", "--name-status", old, next)
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"))
    .filter(([, file]) => !wholeFiles.has(file));

  for (const [status, file] of changes) {
    const entry = `${status} ${file}`;
    if (!isImported(entries, tutorials, file)) {
      report.skipped.push(entry);
      continue;
    }
    const local = path.join(wt, PUBLIC_DIR, file);
    const localBytes = existsSync(local) ? readFileSync(local) : undefined;
    const newBytes = await optimised(blobAt(clone, next, file), file);
    if (isForkOwned(file)) report.forkOwned.push(entry);
    else if (sameBytes(localBytes, newBytes)) report.current.push(entry);
    // The local copy of an unchanged image is the optimised old blob, not the raw one
    else if (
      !sameBytes(localBytes, await optimised(blobAt(clone, old, file), file))
    )
      report.differs.push(entry);
    else {
      if (newBytes === undefined) rmSync(local);
      else {
        mkdirSync(path.dirname(local), { recursive: true });
        writeFileSync(local, newBytes);
      }
      report.written.push(entry);
    }
  }

  // A data.json marks a Markdown tutorial; a `_` folder is upstream's template.
  const added = changes
    .map(
      ([status, file]) =>
        status === "A" &&
        /^tutorials\/([^_/][^/]*)\/data\.json$/.exec(file)?.[1]
    )
    .filter((name) => name && !tutorials.includes(name))
    .map((name) => {
      const dates = git(
        clone,
        "log",
        "--format=%ad",
        "--date=unix",
        "--diff-filter=A",
        next,
        "--",
        `tutorials/${name}/data.json`
      );
      return `${name}: added ${dates.split("\n").pop()}`;
    });

  writeFileSync(path.join(wt, ASSETS_COMMIT), `${next}\n`);

  const section = (title, lines) =>
    lines.length > 0 &&
    console.log(`\n${title}:${lines.map((line) => `\n  ${line}`).join("")}`);
  const old8 = old.slice(0, 8);
  const next8 = next.slice(0, 8);
  console.log(
    `assets ${old8}..${next8}: ${changes.length} changed, ${
      report.written.length
    } written, ${report.current.length} already current, ${
      report.forkOwned.length + report.differs.length
    } for the user, ${report.skipped.length} not imported, ${
      report.whole.length
    } imported whole`
  );
  section("written", report.written);
  section(
    `imported whole, tutorials ${MARKDOWN_TUTORIALS} lists that had no local data.json`,
    report.whole
  );
  section(
    `fork-owned, not written (upstream's copy: git -C ${clone} show ${next8}:<path>)`,
    report.forkOwned
  );
  section(`changed by the fork since ${old8}, not written`, report.differs);
  section(`not imported, no entry in ${IMPORT_LIST}`, report.skipped);
  section(
    `listed in ${MARKDOWN_TUTORIALS}, absent from upstream at ${next8}`,
    report.absent
  );
  section(
    `new Markdown tutorials, not imported (to enable one, add it to ${MARKDOWN_TUTORIALS} and run this command again with the same arguments)`,
    added
  );
  console.log(`\n${ASSETS_COMMIT}: ${next}; nothing is committed`);
};

const worktreeArg = (arg) => topLevel(arg || process.cwd());

const main = async (args) => {
  const usage = `usage: ${self()} message <from> <to> | synced-to <subject> | prepare [<upstream commit>] | commit [<worktree>] | publish [<worktree>] | assets <worktree> [<upstream commit>]`;
  const repo = () => topLevel(process.cwd());
  switch (args[0]) {
    case "message":
      if (args.length !== 3) die(`usage: ${self()} message <from> <to>`);
      process.stdout.write(message(repo(), args[1], args[2]));
      break;
    case "synced-to": {
      if (args.length !== 2) die(`usage: ${self()} synced-to <subject>`);
      const to = parseSyncedTo(args[1]);
      if (to === undefined) die(`not a sync subject: ${args[1]}`);
      console.log(to);
      break;
    }
    case "prepare":
      if (args.length > 2) die(`usage: ${self()} prepare [<upstream commit>]`);
      prepare(repo(), args[1]);
      break;
    case "commit":
      commitMerge(repo(), worktreeArg(args[1]));
      break;
    case "publish":
      publish(repo(), worktreeArg(args[1]));
      break;
    case "assets":
      if (args.length < 2 || args.length > 3)
        die(`usage: ${self()} assets <worktree> [<upstream commit>]`);
      await assets(worktreeArg(args[1]), args[2]);
      break;
    default:
      die(usage);
  }
};

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename)
  await main(process.argv.slice(2));
