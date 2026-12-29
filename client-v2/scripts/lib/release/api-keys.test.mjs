import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

/** Runs the script on `yaml` beside a stub `gcloud`, which fails on what is undefined */
function run(args, secret, { list, describe }, yaml) {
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
  const summary = join(dir, "summary");
  writeFileSync(appYaml, yaml);
  writeFileSync(summary, "");
  const { status, stdout, stderr } = spawnSync(
    "bash",
    [SCRIPT].concat(args(appYaml)),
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
    summary: readFileSync(summary, "utf8"),
  };
}
const add = (secret, appEngine) =>
  run(
    (appYaml) => ["add", appYaml, "1-2-3", "PG_API_KEYS"],
    secret,
    appEngine,
    APP_YAML
  );
const report = (appEngine, yaml) =>
  run((appYaml) => ["report", appYaml, "1-2-3"], undefined, appEngine, yaml);

const NO_KEYS = { missing: undefined, empty: "", separators: " ,\n" };

test("server-release: The secret holds keys", () => {
  const { status, output, appYaml } = add('key-a,k"ey-b', ABSENT);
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
    for (const version of [ABSENT, holds(KEYLESS)]) {
      const { status, stdout, appYaml } = add(secret, version);
      assert.equal(status, 0, name);
      assert.match(stdout, /^::error::.*1-2-3 gets no API keys/, name);
      assert.equal(appYaml, APP_YAML, name);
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
    const { status, output, summary } = report(holds(version), APP_YAML);
    assert.equal(status, 0);
    assert.match(summary, /`1-2-3` has API keys/);
    assert.equal(output, "");
  }
});

test("server-release: The deployed version has no keys", () => {
  const { status, stdout, summary } = report(holds(KEYLESS), APP_YAML);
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

test("server-release: The deploy passed keys the version may not have", () => {
  const { appYaml } = add("key-a", ABSENT);
  for (const version of KEYED) {
    assert.equal(report(holds(version), appYaml).status, 0);
  }
  for (const [appEngine, message] of [
    [holds(KEYLESS), /1-2-3 is deployed without API keys/],
    [ABSENT, /App Engine holds no version 1-2-3/],
    [{ list: undefined }, /App Engine does not say whether 1-2-3 has API keys/],
  ]) {
    const { status, stdout, summary } = report(appEngine, appYaml);
    assert.equal(status, 1, String(message));
    assert.match(stdout, /^::error::/);
    assert.match(stdout, message);
    assert.match(summary, message);
  }
});

test("keeps the committed app.yaml free of keys", () => {
  // Else every deploy without keys would fail as one that lost them
  const committed = readFileSync(
    new URL("../../../../server/app.yaml", import.meta.url),
    "utf8"
  );
  assert.equal(report(holds(KEYLESS), committed).status, 0);
});

test("adds the keys before the deploy and reports after it in cicd.yml", () => {
  const steps = readFileSync(CICD, "utf8").split(/^ {6}- /m);
  const indexOf = (text) => steps.findIndex((step) => step.includes(text));
  const addKeys = indexOf('api-keys.sh add server/app.yaml "$VERSION_TAG" ');
  const deploy = indexOf("gcloud app deploy app.yaml ");
  const reported = indexOf('api-keys.sh report server/app.yaml "$VERSION_TAG"');
  assert.ok(
    addKeys > 0 && addKeys < deploy && deploy < reported,
    `keys ${addKeys}, deploy ${deploy}, report ${reported}`
  );
  assert.match(steps[deploy], /^ {8}working-directory: server$/m);
  // gcloud ignores it beside an app.yaml, and would deploy without keys
  assert.doesNotMatch(steps[deploy], /--appyaml/);
  // Either would let the deploy run after the step failed, or without it
  for (const step of [addKeys, deploy, reported]) {
    assert.doesNotMatch(steps[step], /^ {8}(continue-on-error|if):/m);
  }
});

test("server-release: The deployed version cannot be read", () => {
  for (const list of Object.values(SILENT)) {
    const { status, stdout, summary } = report({ list }, APP_YAML);
    assert.equal(status, 0);
    assert.match(
      stdout,
      /^::error::App Engine does not say whether 1-2-3 has API keys/
    );
    assert.match(summary, /does not say whether 1-2-3 has API keys/);
  }
});

test("server-release: A merged change deployed without API keys", () => {
  const required = (yaml) =>
    run((appYaml) => ["require", appYaml, "1-2-3"], undefined, ABSENT, yaml);
  const refused = required(APP_YAML);
  assert.equal(refused.status, 1);
  assert.match(
    refused.stdout,
    /^::error::1-2-3 has no API keys, so it stays parked/
  );
  assert.equal(required(`${APP_YAML}  PG_API_KEYS: "made-up"\n`).status, 0);
});

test("releases in cicd.yml only after the keys and the health were checked", () => {
  const workflow = readFileSync(CICD, "utf8");
  const [deployJob, releaseJob] = workflow
    .slice(workflow.indexOf("\n  deploy_server:"))
    .split("\n  release:");
  const steps = deployJob.split(/^ {6}- /m);
  const indexOf = (text) => steps.findIndex((step) => step.includes(text));
  const required = indexOf("api-keys.sh require server/app.yaml ");
  const health = indexOf("check-health.mjs server/app.yaml");
  assert.ok(
    indexOf("gcloud app deploy") < required && required < health,
    `required ${required}, health ${health}`
  );
  // Either would let the release follow a failed check
  assert.doesNotMatch(deployJob, /continue-on-error/);
  assert.match(releaseJob, /^ {6}- deploy_server$/m);
  assert.doesNotMatch(releaseJob, /always\(\)|failure\(\)|cancelled\(\)/);
  assert.match(releaseJob, /^ {6}skip_if_superseded: true$/m);
});
