import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./api-keys.sh", import.meta.url));
const CICD = fileURLToPath(
  new URL("../../../../.github/workflows/cicd.yml", import.meta.url)
);
const APP_YAML = `service: playground-server\nenv_variables:\n  PG_BUILD_CONCURRENCY: "10"\nresources:\n  cpu: 12\n`;
const KEYED = ["PG_API_KEYS", "PG_API_KEY"].map((name) => ({
  envVariables: { [name]: "made-up" },
}));
const KEYLESS = { envVariables: { PG_BUILD_CONCURRENCY: "10" } };

const LISTED = [{ id: "1-2-3" }];
/** What App Engine answers of a version it holds, and of one it does not */
const holds = (version) => ({ list: LISTED, describe: version });
const ABSENT = { list: [{ id: "1-2-2" }] };
const SILENT = { list: undefined, "list only": LISTED };

/** Runs the script beside a stub `gcloud`, which fails on what is undefined */
function run(args, secret, { list, describe }) {
  const dir = mkdtempSync(join(tmpdir(), "api-keys-"));
  const answer = (text) =>
    text === undefined ? "exit 1" : `cat <<'STUB'\n${text}\nSTUB`;
  writeFileSync(
    join(dir, "gcloud"),
    `#!/usr/bin/env bash
case "$1 $2 $3" in
"secrets versions access") ${answer(secret)}
;;
"app versions list") ${answer(JSON.stringify(list))}
;;
"app versions describe") ${answer(JSON.stringify(describe))}
;;
*) exit 1 ;;
esac
`,
    { mode: 0o755 }
  );
  const appYaml = join(dir, "app.yaml");
  const keyed = join(dir, "keyed-app.yaml");
  const summary = join(dir, "summary");
  writeFileSync(appYaml, APP_YAML);
  writeFileSync(summary, "");
  const { status, stdout, stderr } = spawnSync(
    "bash",
    [SCRIPT].concat(args(appYaml, keyed)),
    {
      encoding: "utf8",
      env: {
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
    keyed: existsSync(keyed) ? readFileSync(keyed, "utf8") : undefined,
    summary: readFileSync(summary, "utf8"),
  };
}
const add = (secret, appEngine) =>
  run(
    (appYaml, keyed) => ["add", appYaml, keyed, "1-2-3", "PG_API_KEYS"],
    secret,
    appEngine
  );
const report = (appEngine) =>
  run(() => ["report", "1-2-3"], undefined, appEngine);

const NO_KEYS = { missing: undefined, empty: "", separators: " ,\n" };

test("server-release: The secret holds keys", () => {
  const { status, output, appYaml, keyed } = add('key-a,k"ey-b', ABSENT);
  assert.equal(status, 0);
  // The file gcloud uploads with the source stays without keys
  assert.equal(appYaml, APP_YAML);
  assert.equal(
    keyed,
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
    for (const version of [ABSENT, holds(KEYLESS)]) {
      const { status, stdout, keyed } = add(secret, version);
      assert.equal(status, 0, name);
      assert.match(stdout, /^::error::.*1-2-3 gets no API keys/, name);
      assert.equal(keyed, undefined, name);
    }
  }
});

test("server-release: No keys for a version that has them", () => {
  for (const [name, secret] of Object.entries(NO_KEYS)) {
    for (const version of KEYED) {
      const { status, stdout } = add(secret, holds(version));
      assert.equal(status, 1, name);
      assert.match(
        stdout,
        /^::error::.*1-2-3 already runs with API keys/,
        name
      );
    }
  }
});

test("server-release: No keys and no answer from App Engine", () => {
  for (const [name, secret] of Object.entries(NO_KEYS)) {
    for (const list of Object.values(SILENT)) {
      const { status, stdout } = add(secret, { list });
      assert.equal(status, 1, name);
      assert.match(
        stdout,
        /^::error::.*does not say whether 1-2-3 has API keys/,
        name
      );
    }
  }
});

test("server-release: The deployed version has keys", () => {
  for (const version of KEYED) {
    const { status, output, summary } = report(holds(version));
    assert.equal(status, 0);
    assert.match(summary, /`1-2-3` has API keys/);
    assert.equal(output, "");
  }
});

test("server-release: The deployed version has no keys", () => {
  const { status, stdout, summary } = report(holds(KEYLESS));
  assert.equal(status, 0);
  assert.match(
    stdout,
    /^::error::1-2-3 is deployed without API keys.*Do not release it/
  );
  assert.match(
    summary,
    /1-2-3 is deployed without API keys.*Do not release it/
  );
});

test("report says so when the version is not there", () => {
  const { status, stdout } = report(ABSENT);
  assert.equal(status, 0);
  assert.match(stdout, /^::error::App Engine holds no version 1-2-3/);
});

test("cicd.yml deploys with the keys it added, from outside the uploaded folder", () => {
  const steps = readFileSync(CICD, "utf8").split(/^ {6}- /m);
  const indexOf = (text) => steps.findIndex((step) => step.includes(text));
  const addKeys = indexOf(
    'api-keys.sh add server/app.yaml "$RUNNER_TEMP/keyed-app.yaml" '
  );
  const deploy = indexOf("gcloud app deploy app.yaml ");
  assert.ok(
    addKeys > 0 && addKeys < deploy,
    `keys ${addKeys}, deploy ${deploy}`
  );
  assert.match(steps[deploy], /^ {8}working-directory: server$/m);
  assert.match(steps[deploy], /keyed="\$RUNNER_TEMP\/keyed-app\.yaml"/);
  assert.match(steps[deploy], /\$\{keyed:\+--appyaml="\$keyed"\}/);
  // Either would let the deploy run after the step failed, or without it
  assert.doesNotMatch(steps[addKeys], /^ {8}(continue-on-error|if):/m);
  assert.doesNotMatch(steps[deploy], /^ {8}if:/m);
});

test("server-release: The deployed version cannot be read", () => {
  for (const list of Object.values(SILENT)) {
    const { status, stdout, summary } = report({ list });
    assert.equal(status, 0);
    assert.match(
      stdout,
      /^::error::App Engine does not say whether 1-2-3 has API keys/
    );
    assert.match(summary, /does not say whether 1-2-3 has API keys/);
  }
});
