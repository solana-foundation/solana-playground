import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./server-changed.sh", import.meta.url));

/** A repository whose second commit changes `files`, and the script's run over the two commits */
function runAfterChanging(files, args) {
  const cwd = mkdtempSync(join(tmpdir(), "server-changed-"));
  const git = (...rest) => {
    const { status, stderr } = spawnSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com"].concat(rest),
      { cwd, encoding: "utf8" }
    );
    assert.equal(status, 0, stderr);
  };
  const commit = (paths, text) => {
    for (const path of paths) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), text);
    }
    git("add", "-A");
    git("-c", "core.hooksPath=/dev/null", "commit", "-qm", text);
  };
  git("init", "-q");
  commit(["server/src/main.rs", "server/README.md", "docs/a.md"], "before");
  commit(files, "after");
  return spawnSync("bash", [SCRIPT].concat(args), { cwd, encoding: "utf8" });
}

const COMMITS = ["HEAD^", "HEAD"];

test("server-release: A push that changes the server", () => {
  for (const file of ["server/src/main.rs", "server/app.yaml"]) {
    const { status, stdout } = runAfterChanging([file, "docs/a.md"], COMMITS);
    assert.equal(status, 0);
    assert.equal(stdout, "true\n");
  }
});

test("server-release: A push that leaves the server alone", () => {
  for (const file of ["docs/a.md", "server/README.md"]) {
    const { status, stdout } = runAfterChanging([file], COMMITS);
    assert.equal(status, 0);
    assert.equal(stdout, "false\n");
  }
});

test("fails, and answers neither way, on a commit it cannot read", () => {
  const { status, stdout } = runAfterChanging(
    ["docs/a.md"],
    ["0".repeat(40), "HEAD"]
  );
  assert.notEqual(status, 0);
  assert.equal(stdout, "");
});
