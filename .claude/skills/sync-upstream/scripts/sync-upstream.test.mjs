import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, it } from "node:test";

import {
  blobAt,
  dataJsonLast,
  GUARDS,
  isForkOwned,
  isGuardHit,
  isImported,
  mergeUpstream,
  message,
  parseImportList,
  parseSyncedTo,
  REPO_VARS,
  repoEnv,
  topLevel,
  wholeImportReport,
} from "./sync-upstream.mjs";

// Found without the code under test, so a regression fails its own case instead of the whole file
const repo = execFileSync(
  "git",
  ["-C", import.meta.dirname, "rev-parse", "--show-toplevel"],
  { encoding: "utf8", env: repoEnv() }
).trim();

const MERGED = "a7a8a1f9ed2e9a2cebafd4b59427fe61ab99702a";

const hasCommit = (rev) =>
  spawnSync("git", ["-C", repo, "cat-file", "-e", `${rev}^{commit}`], {
    env: repoEnv(),
  }).status === 0;

// `message` exits the process on a commit it cannot read, so these cases skip where the commits are absent
const withoutHistory = ["86460da5", "6ec9b806", MERGED].every(hasCommit)
  ? false
  : "needs upstream's commits, which a shallow checkout or a clone without solpg lacks";

describe("sync-upstream", () => {
  // A git hook (pre-push runs this suite) exports GIT_DIR, which outranks `git -C`
  describe("inside a git hook", () => {
    const script = pathToFileURL(
      path.join(import.meta.dirname, "sync-upstream.mjs")
    ).href;
    // Runs `call` in a child whose environment points git at an empty repository
    const underHook = (call) => {
      const other = mkdtempSync(path.join(os.tmpdir(), "sync-upstream-hook-"));
      try {
        execFileSync("git", ["init", "--quiet", other], { env: repoEnv() });
        const result = spawnSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `const m = await import(${JSON.stringify(script)});
             console.log(JSON.stringify(${call}));`,
          ],
          {
            encoding: "utf8",
            env: {
              ...process.env,
              GIT_DIR: path.join(other, ".git"),
              GIT_WORK_TREE: other,
              GIT_INDEX_FILE: path.join(other, ".git", "index"),
            },
          }
        );
        assert.equal(result.status, 0, result.stderr);
        return JSON.parse(result.stdout);
      } finally {
        rmSync(other, { recursive: true, force: true });
      }
    };

    it("finds the repository it is given", () => {
      assert.equal(
        underHook(`m.topLevel(${JSON.stringify(import.meta.dirname)})`),
        repo
      );
    });

    it("reads a blob from the repository it is given", () => {
      const file = path.relative(repo, import.meta.filename);
      assert.equal(
        underHook(
          `m.blobAt(${JSON.stringify(repo)}, "HEAD", ${JSON.stringify(
            file
          )})?.toString("utf8").length`
        ),
        execFileSync("git", ["-C", repo, "show", `HEAD:${file}`], {
          encoding: "utf8",
          env: repoEnv(),
        }).length
      );
    });
  });

  it("strips every variable that pins git to a repository, and nothing else", () => {
    const saved = { ...process.env };
    try {
      for (const name of REPO_VARS) process.env[name] = "x";
      const childEnv = repoEnv();
      for (const name of REPO_VARS) assert.equal(childEnv[name], undefined);
      assert.equal(childEnv.PATH, saved.PATH);
      assert.equal(process.env.GIT_DIR, "x");
    } finally {
      for (const name of REPO_VARS)
        if (name in saved) process.env[name] = saved[name];
        else delete process.env[name];
    }
  });

  // A fixture repository on branch `fork`, removed after `body` returns
  const withFixture = (body) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "sync-upstream-merge-"));
    const fixture = (...args) =>
      execFileSync("git", ["-C", dir, ...args], {
        encoding: "utf8",
        env: repoEnv(),
        stdio: "pipe",
      });
    const write = (file, text) => {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    };
    const commit = (subject) => {
      fixture("add", "-A");
      fixture("commit", "--quiet", "-m", subject);
      return fixture("rev-parse", "HEAD").trim();
    };
    try {
      fixture("init", "--quiet", "-b", "fork");
      // In the repository's own config, so the merge mergeUpstream runs has an identity on a runner without one
      fixture("config", "user.name", "test");
      fixture("config", "user.email", "test@example.com");
      fixture("config", "commit.gpgsign", "false");
      body({ dir, fixture, write, commit });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  // Catches a merge from git's own merge base: the squash sync left no merge parent, so git's base predates it
  it("merges from the last synced upstream tip and records both parents", () =>
    withFixture(({ dir, fixture, write, commit }) => {
      write("server.rs", "fn main() {}\n");
      write("README", "base\n");
      commit("base");
      fixture("checkout", "--quiet", "-b", "upstream");
      write("server.rs", "fn main() {}\nfn unused() {}\n");
      const from = commit("upstream adds unused");
      write("README", "upstream\n");
      const to = commit("upstream changes README");
      fixture("checkout", "--quiet", "fork");
      write("server.rs", "fn main() {}\nfn unused() {}\n");
      commit("squash sync to from");
      write("server.rs", "fn main() {}\n");
      const target = commit("fork removes unused");

      mergeUpstream(dir, from, to, target, "merge to\n");

      assert.equal(fixture("show", ":server.rs"), "fn main() {}\n");
      assert.equal(fixture("show", ":README"), "upstream\n");
      fixture("commit", "--quiet", "--no-edit");
      assert.deepEqual(
        fixture("rev-parse", "HEAD^1", "HEAD^2").trim().split("\n"),
        [target, to]
      );
    }));

  // Catches `-X theirs`, which settles a conflict for upstream and reports nothing
  it("leaves a conflict outside client/ unmerged", () =>
    withFixture(({ dir, fixture, write, commit }) => {
      write("README", "base\n");
      const base = commit("base");
      fixture("checkout", "--quiet", "-b", "upstream");
      write("README", "upstream\n");
      const to = commit("upstream");
      fixture("checkout", "--quiet", "fork");
      write("README", "fork\n");
      const target = commit("fork");

      mergeUpstream(dir, base, to, target, "merge\n");

      assert.equal(
        fixture("diff", "--name-only", "--diff-filter=U"),
        "README\n"
      );
    }));

  it("refuses a pinned commit outside the upstream branch", () =>
    withFixture(({ dir, fixture, write, commit }) => {
      write("README", "base\n");
      const base = commit("base");
      write("README", "fork\n");
      const fork = commit("fork");
      fixture("update-ref", "refs/remotes/solpg/master", base);
      const script = pathToFileURL(
        path.join(import.meta.dirname, "sync-upstream.mjs")
      ).href;
      const result = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `const m = await import(${JSON.stringify(script)});
           m.upstreamCommit(${JSON.stringify(dir)}, ${JSON.stringify(fork)});`,
        ],
        { encoding: "utf8", env: repoEnv() }
      );
      assert.equal(result.status, 1);
      assert.match(result.stderr, /is not an ancestor of solpg\/master/);
    }));

  // Catches a merge with rename detection on, which pairs the fork's client/ deletion with its near-copy in client-v2/
  it("merges upstream without letting its client/ edits into client-v2/", () =>
    withFixture(({ dir, fixture, write }) => {
      const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
      const text = (edit) => `${lines.map(edit).join("\n")}\n`;
      write(
        "client/app.ts",
        text((line) => line)
      );
      write("README", "base\n");
      fixture("add", "-A");
      fixture("commit", "--quiet", "-m", "base");
      const base = fixture("rev-parse", "HEAD").trim();
      fixture("checkout", "--quiet", "-b", "upstream");
      write(
        "client/app.ts",
        text((l, i) => (i === 0 ? "upstream" : l))
      );
      write("README", "upstream\n");
      fixture("commit", "--quiet", "-am", "upstream");
      fixture("checkout", "--quiet", "fork");
      fixture("rm", "-r", "--quiet", "client");
      write(
        "client-v2/app.ts",
        text((l, i) => (i === 19 ? "fork" : l))
      );
      fixture("add", "-A");
      fixture("commit", "--quiet", "-m", "fork");
      const target = fixture("rev-parse", "HEAD").trim();

      mergeUpstream(
        dir,
        base,
        fixture("rev-parse", "upstream").trim(),
        target,
        "merge\n"
      );

      assert.equal(fixture("show", ":README"), "upstream\n");
      assert.equal(fixture("ls-files", "--", "client"), "");
      assert.equal(existsSync(path.join(dir, "client")), false);
      assert.equal(
        fixture("diff", "--no-ext-diff", "HEAD", "--", "client-v2"),
        ""
      );
    }));

  it("writes the merge subject", { skip: withoutHistory }, () => {
    assert.equal(
      message(repo, "86460da5", "6ec9b806").split("\n")[0],
      "chore(upstream): merge solpg/master to 6ec9b806 (86460da5..6ec9b806)"
    );
  });

  it(
    "writes the body of the merged commit a7a8a1f9",
    { skip: withoutHistory },
    () => {
      const merged = execFileSync(
        "git",
        ["-C", repo, "log", "-1", "--format=%B", MERGED],
        { encoding: "utf8", env: repoEnv() }
      );
      const body = (text) =>
        text.split("\n").slice(1).join("\n").replace(/\n+$/, "");
      assert.equal(body(message(repo, "86460da5", "6ec9b806")), body(merged));
    }
  );

  it("names a command that could not start", () => {
    const result = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "sync-upstream.mjs"), "prepare"],
      { encoding: "utf8", env: { PATH: path.join(repo, "no-such-dir") } }
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /git: .*ENOENT/);
  });

  for (const [subject, to] of [
    ["chore(upstream): sync to 1bfdfabc (6ec9b806..1bfdfabc)", "1bfdfabc"],
    [
      "chore(upstream): merge solpg/master to 1693239d (1bfdfabc..1693239d)",
      "1693239d",
    ],
  ])
    it(`reads ${to} from "${subject}"`, () => {
      assert.equal(parseSyncedTo(subject), to);
    });

  const compose = GUARDS.find((entry) => entry.startsWith("compose.yaml ^  "));
  const share = GUARDS.find((entry) => entry === "server/src/routes/share.rs");
  const checks = GUARDS.find((entry) =>
    entry.startsWith(".github/workflows/reusable-checks.yml ")
  );
  const build = GUARDS.find((entry) => entry.startsWith("wasm/build.sh "));
  for (const [name, entry, merged, target, hit] of [
    [
      "a service line after the first line",
      compose,
      "services:\n  client:\n",
      "services:\n",
      true,
    ],
    [
      "content the target also has",
      compose,
      "services:\n  client:\n",
      "services:\n  client:\n",
      false,
    ],
    ["a path the target lacks", share, "", undefined, true],
    ["a path the target has", share, "", "", false],
    [
      "a job back in client/",
      checks,
      "      run:\n        working-directory: client\n",
      "",
      true,
    ],
    [
      "a client-v2/ path",
      checks,
      "          node-version-file: client-v2/.nvmrc\n",
      "",
      false,
    ],
    [
      "the update step back in wasm/build.sh",
      build,
      "cd $root_dir/client && yarn install --frozen-lockfile\n",
      "",
      true,
    ],
    [
      "a client-v2/ path in wasm/build.sh",
      build,
      ". ../client-v2/scripts/wasm-stubs.sh\n",
      "",
      false,
    ],
  ])
    it(`guard: ${name} is ${hit ? "a hit" : "no hit"}`, () => {
      assert.equal(isGuardHit(entry, merged, target), hit);
    });

  const entries = parseImportList(
    "# a comment\nrobots.txt\nfonts/ # the fonts\ntutorials/hello-anchor/thumbnail.jpg\n"
  );
  for (const [name, file, imported] of [
    ["a listed file", "robots.txt", true],
    ["a file under a listed folder", "fonts/Hack.woff2", true],
    [
      "a file of an enabled Markdown tutorial",
      "tutorials/bank-simulator/pages/1.md",
      true,
    ],
    [
      "a file of a tutorial that is not enabled",
      "tutorials/battle-coins/pages/1.md",
      false,
    ],
    [
      "an unlisted file beside a listed file",
      "tutorials/hello-anchor/about.md",
      false,
    ],
    ["a comment line", "# a comment", false],
  ])
    it(`import list: ${name} is ${imported ? "" : "not "}imported`, () => {
      assert.equal(isImported(entries, ["bank-simulator"], file), imported);
    });

  for (const [name, local, report] of [
    ["a file the fork lacks", undefined, "whole"],
    ["a copy equal to upstream's", Buffer.from("upstream"), "current"],
    ["a copy the fork changed", Buffer.from("fork"), "differs"],
  ])
    it(`whole import: ${name} is reported as ${report}`, () => {
      assert.equal(wholeImportReport(local, Buffer.from("upstream")), report);
    });

  it("whole import: writes the tutorial's data.json after its other files", () => {
    assert.deepEqual(
      dataJsonLast("bank-simulator", [
        "tutorials/bank-simulator/about.md",
        "tutorials/bank-simulator/data.json",
        "tutorials/bank-simulator/files/data.json",
        "tutorials/bank-simulator/pages/1.md",
      ]),
      [
        "tutorials/bank-simulator/about.md",
        "tutorials/bank-simulator/files/data.json",
        "tutorials/bank-simulator/pages/1.md",
        "tutorials/bank-simulator/data.json",
      ]
    );
  });

  it("imports or owns every tracked file under client-v2/public/", () => {
    const listed = parseImportList(
      readFileSync(
        path.join(repo, "client-v2/scripts/assets-import.txt"),
        "utf8"
      )
    );
    const tutorials = Object.keys(
      JSON.parse(
        readFileSync(
          path.join(repo, "client-v2/src/tutorials/markdown-tutorials.json"),
          "utf8"
        )
      )
    );
    // The working tree's files, untracked ones included and ignored ones left out.
    const tracked = execFileSync(
      "git",
      [
        "-C",
        repo,
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "--",
        "client-v2/public",
      ],
      { encoding: "utf8", env: repoEnv() }
    )
      .split("\n")
      .filter((file) => file && existsSync(path.join(repo, file)))
      .map((file) => file.slice("client-v2/public/".length));
    assert.ok(tracked.length > 0);
    assert.deepEqual(
      tracked.filter(
        (file) => !isImported(listed, tutorials, file) && !isForkOwned(file)
      ),
      []
    );
  });
});
