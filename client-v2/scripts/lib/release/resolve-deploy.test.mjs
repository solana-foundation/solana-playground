import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./resolve-deploy.sh", import.meta.url));
const FOUNDATION = "1003072868";
const MASTER = "refs/heads/master";

/**
 * Runs the script on the last commit of a repository with one commit per entry
 * of `history`: the file it changes, and the tags it gets
 */
function resolve(history, { event, before, repositoryId, ref }) {
  const cwd = mkdtempSync(join(tmpdir(), "resolve-deploy-"));
  const git = (...args) => {
    const { status, stdout, stderr } = spawnSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com"].concat(args),
      { cwd, encoding: "utf8" }
    );
    assert.equal(status, 0, stderr);
    return stdout.trim();
  };
  git("init", "-q");
  mkdirSync(join(cwd, "server"));
  mkdirSync(join(cwd, "docs"));
  for (const [index, { file, tags }] of history.entries()) {
    writeFileSync(join(cwd, file), String(index));
    git("add", "-A");
    git(
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      file
    );
    for (const tag of tags) git("-c", "tag.gpgsign=false", "tag", tag);
  }
  const output = join(cwd, "output");
  writeFileSync(output, "");
  const sha = git("rev-parse", "HEAD");
  const { status, stdout } = spawnSync("bash", [SCRIPT], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      EVENT_NAME: event,
      BEFORE: before,
      GITHUB_REPOSITORY: "made-up/repository",
      GITHUB_REPOSITORY_ID: repositoryId,
      GITHUB_REF: ref,
      GITHUB_SHA: sha,
      GITHUB_RUN_ATTEMPT: "2",
      GITHUB_OUTPUT: output,
    },
  });
  return { status, stdout, sha, output: readFileSync(output, "utf8") };
}

const PUSH = {
  event: "push",
  before: "HEAD^",
  repositoryId: FOUNDATION,
  ref: MASTER,
};
const DISPATCH = {
  event: "workflow_dispatch",
  before: "",
  repositoryId: FOUNDATION,
  ref: MASTER,
};
const server = (...tags) => ({ file: "server/main.rs", tags });
const docs = (...tags) => ({ file: "docs/a.md", tags });

test("names and releases the version of a push that changes the server, tagged or not", () => {
  for (const last of [server(), server("v1.2.3")]) {
    const { status, output, sha } = resolve([docs(), last], PUSH);
    assert.equal(status, 0);
    assert.equal(
      output,
      `version_tag=m-${sha.slice(0, 12)}-2\nreleases=true\n`
    );
  }
});

test("judges the last commit alone when the one before the push is gone", () => {
  const push = {
    event: "push",
    before: "0".repeat(40),
    repositoryId: FOUNDATION,
    ref: MASTER,
  };
  assert.match(resolve([docs(), server()], push).output, /releases=true/);
  assert.equal(resolve([server(), docs()], push).output, "version_tag=\n");
});

test("parks a tagged push that leaves the server alone, and deploys nothing without a tag", () => {
  assert.equal(
    resolve([server(), docs("v1.2.3")], PUSH).output,
    "version_tag=v1-2-3\n"
  );
  assert.equal(
    resolve([server("v1.2.3"), docs()], PUSH).output,
    "version_tag=\n"
  );
});

test("server-release: The latest tag holds the server being deployed", () => {
  for (const history of [[server("v1.2.3")], [server("v1.2.3"), docs()]]) {
    const { status, output } = resolve(history, DISPATCH);
    assert.equal(status, 0);
    assert.equal(output, "version_tag=v1-2-3\n");
  }
});

test("server-release: The server changed since the latest tag", () => {
  const { status, stdout, output } = resolve(
    [server("v1.2.3"), server(), docs()],
    DISPATCH
  );
  assert.equal(status, 1);
  assert.match(stdout, /^::error::server\/ has changed since v1\.2\.3/);
  assert.equal(output, "");
});

test("server-release: The latest tag marks a released merge", () => {
  const released = "server-m-0123456789ab-1";
  assert.equal(
    resolve([server("v1.2.3"), docs(released)], DISPATCH).output,
    "version_tag=v1-2-3\n"
  );
  assert.equal(resolve([server(released)], DISPATCH).status, 1);
  assert.equal(
    resolve([server(), docs(released)], PUSH).output,
    "version_tag=\n"
  );
});

test("server-release: A deploy dispatched from another branch", () => {
  const { status, stdout, output } = resolve([server("v1.2.3")], {
    event: "workflow_dispatch",
    before: "",
    repositoryId: FOUNDATION,
    ref: "refs/heads/some-branch",
  });
  assert.equal(status, 1);
  assert.match(
    stdout,
    /^::error::Deploy from master; refs\/heads\/some-branch deploys nothing/
  );
  assert.equal(output, "");
});

test("deploys nothing from a fork, and fails a dispatch there", () => {
  const push = {
    event: "push",
    before: "HEAD^",
    repositoryId: "42",
    ref: MASTER,
  };
  const dispatch = {
    event: "workflow_dispatch",
    before: "",
    repositoryId: "42",
    ref: MASTER,
  };
  const pushed = resolve([docs(), server("v1.2.3")], push);
  assert.equal(pushed.status, 0);
  assert.equal(pushed.output, "version_tag=\n");
  const dispatched = resolve([server("v1.2.3")], dispatch);
  assert.equal(dispatched.status, 1);
  assert.equal(dispatched.output, "");
});
