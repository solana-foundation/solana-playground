/** Temporary repositories for the tests of the quality skills. */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before } from "node:test";
import { promisify } from "node:util";

import { readConfig, rootAbove } from "./config.mjs";
import { gitEnv } from "./git.mjs";

export const BASE = "base";
const NODE_MODULES = "node_modules";

// Every key readConfig requires, so a fixture names only the keys its case reads
const FIXTURE_CONFIG = {
  layout: {
    client: "client-v2",
    gates: ".agents/gates",
    checks: ".claude/skills/quality-gates/checks",
    excludeList: ".claude/skills/quality-gates/excluded.txt",
    reviewer: ".claude/agents/gates-review.md",
    shrinkOnly: [],
    manualRegister: {
      path: ".claude/skills/quality-spec-tests/manual.txt",
      urlPatterns: [],
    },
    specs: {
      main: "openspec/specs",
      changes: "openspec/changes",
      archive: "openspec/changes/archive",
    },
    tests: [],
    importGraph: { roots: ["src"], layers: "client-v2/layers.json" },
  },
  limits: { coupling: 4 },
  bindings: [],
};

/** A complete configuration: {@link FIXTURE_CONFIG} with `layout` merged key by key and the other keys replaced */
export const fixtureConfig = ({ layout = {}, ...rest } = {}) => ({
  ...FIXTURE_CONFIG,
  ...rest,
  layout: { ...FIXTURE_CONFIG.layout, ...layout },
});
const GIT = "git";
// A commit in a fresh repository needs an identity and no signing key
const IDENTITY = [
  "-c",
  "user.name=t",
  "-c",
  "user.email=t@example.invalid",
  "-c",
  "commit.gpgsign=false",
];
const STEPS = {
  init: ["init", "--quiet"],
  addAll: ["add", "."],
  commit: (message) => ["commit", "--quiet", "--allow-empty", "-m", message],
  tag: (name) => ["tag", name],
};

/** Runs `act` in the enclosing describe's `before` hook, so a scenario's THEN asserts only; the getter returns its result */
export const actedBy = (act) => {
  let result;
  before(async () => {
    result = await act();
  });
  return () => result;
};

/** A maker of empty folders under one temporary folder, which `after` removes */
export const tempRoots = (prefix) => {
  const tmp = fs.mkdtemp(path.join(os.tmpdir(), prefix));
  after(async () => fs.rm(await tmp, { recursive: true, force: true }));
  let made = 0;
  return async () => {
    const dir = path.join(await tmp, String(made++));
    await fs.mkdir(dir, { recursive: true });
    return dir;
  };
};

export const writeAll = async (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, text);
  }
};

/** Runs git in `root` without a hook's repository variables, so a test never writes to the repository it runs in */
export const gitIn =
  (root) =>
  (...args) =>
    promisify(execFile)(GIT, [...IDENTITY, ...args], {
      cwd: root,
      env: gitEnv(),
    });

export const commit = async (root, message) => {
  await gitIn(root)(...STEPS.addAll);
  await gitIn(root)(...STEPS.commit(message));
};

/** Links the real client's packages into the client of `root`, so a check finds typescript there */
export const linkClientModules = async (root, client) => {
  const real = await rootAbove(import.meta.dirname);
  const link = path.join(root, client, NODE_MODULES);
  await fs.mkdir(path.dirname(link), { recursive: true });
  await fs.symlink(
    path.join(real, (await readConfig(real)).layout.client, NODE_MODULES),
    link
  );
};

export const commitBase = async (root) => {
  await gitIn(root)(...STEPS.init);
  await commit(root, BASE);
  await gitIn(root)(...STEPS.tag(BASE));
};
