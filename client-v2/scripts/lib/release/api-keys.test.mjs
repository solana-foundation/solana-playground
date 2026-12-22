import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./api-keys.sh", import.meta.url));
const APP_YAML = `service: playground-server\nenv_variables:\n  PG_BUILD_CONCURRENCY: "10"\nresources:\n  cpu: 12\n`;
const KEYED = { envVariables: { PG_API_KEYS: "made-up" } };
const KEYLESS = { envVariables: { PG_BUILD_CONCURRENCY: "10" } };

/** Runs the script beside a stub `gcloud`; an undefined `secret` or `version` is one gcloud cannot read */
function run(args, { secret, version }) {
  const dir = mkdtempSync(join(tmpdir(), "api-keys-"));
  const answer = (text) =>
    text === undefined ? "exit 1" : `cat <<'STUB'\n${text}\nSTUB`;
  writeFileSync(
    join(dir, "gcloud"),
    `#!/usr/bin/env bash\ncase "$1" in\nsecrets) ${answer(
      secret
    )}\n;;\napp) ${answer(version && JSON.stringify(version))}\n;;\nesac\n`,
    { mode: 0o755 }
  );
  const appYaml = join(dir, "app.yaml");
  const summary = join(dir, "summary");
  writeFileSync(appYaml, APP_YAML);
  writeFileSync(summary, "");
  const { status, stdout, stderr } = spawnSync(
    "bash",
    [SCRIPT, ...args(appYaml)],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        GITHUB_STEP_SUMMARY: summary,
      },
    }
  );
  return {
    status,
    stdout,
    output: stdout + stderr,
    appYaml: readFileSync(appYaml, "utf8"),
    summary: readFileSync(summary, "utf8"),
  };
}
const add = (state) =>
  run((appYaml) => ["add", appYaml, "1-2-3", "PG_API_KEYS"], state);
const report = (version) => run(() => ["report", "1-2-3"], { version });

const NO_KEYS = { missing: undefined, empty: "", separators: " ,\n" };

test("server-release: The secret holds keys", () => {
  const { status, output, appYaml } = add({ secret: 'key-a,k"ey-b' });
  assert.equal(status, 0);
  assert.equal(
    appYaml,
    APP_YAML.replace(
      "env_variables:\n",
      'env_variables:\n  PG_API_KEYS: "key-a,k\\"ey-b"\n'
    )
  );
  // Each key is printed once, in the command that masks it
  assert.equal(output, '::add-mask::key-a\n::add-mask::k"ey-b\n');
});

test("server-release: No keys to pass", () => {
  for (const [name, secret] of Object.entries(NO_KEYS)) {
    for (const version of [undefined, KEYLESS]) {
      const { status, stdout, appYaml } = add({ secret, version });
      assert.equal(status, 0, name);
      assert.match(stdout, /^::error::.*1-2-3 gets no API keys/, name);
      assert.equal(appYaml, APP_YAML, name);
    }
  }
});

test("server-release: No keys for a version that has them", () => {
  for (const [name, secret] of Object.entries(NO_KEYS)) {
    const { status, stdout } = add({ secret, version: KEYED });
    assert.equal(status, 1, name);
    assert.match(stdout, /^::error::.*1-2-3 already runs with API keys/, name);
  }
});

test("server-release: The deployed version has keys", () => {
  const { status, output, summary } = report(KEYED);
  assert.equal(status, 0);
  assert.match(summary, /`1-2-3` has API keys/);
  assert.equal(output, "");
});

test("server-release: The deployed version has no keys", () => {
  const { status, stdout, summary } = report(KEYLESS);
  assert.equal(status, 0);
  assert.match(
    stdout,
    /^::error::1-2-3 is deployed without API keys.*Do not release it/
  );
  assert.match(summary, /deployed without API keys.*Do not release it/);
});
