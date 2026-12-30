import { defineConfig } from "@playwright/test";
import os from "node:os";
import path from "node:path";
import {
  DevServerRefusal,
  decideDevServer,
} from "./scripts/dev-server-owner.mjs";
import {
  DEFAULT_MAX_RUNS,
  acquireSlot,
  describeHolders,
  queuePort,
} from "./scripts/e2e-queue.mjs";
import { CHROMIUM, FIREFOX, WEBKIT } from "./scripts/e2e-projects.mjs";
import { fullSuiteRefusal } from "./scripts/e2e-scope.mjs";
import {
  ANALYTICS_CHOICE_KEY,
  TEST_MEASUREMENT_ID,
} from "./e2e/analytics-choice";

// `craco start` binds `PORT`, so the same variable picks the server the run
// uses. Unset locally, the queue below picks it from the run's slot.
const portFromEnv = (): number | undefined => {
  if (process.env.PORT === undefined) return undefined;
  const value = Number(process.env.PORT);
  if (!(Number.isInteger(value) && value > 0 && value < 65536)) {
    console.error(
      `PORT must be an integer from 1 to 65535, got "${process.env.PORT}".`
    );
    process.exit(1);
  }
  return value;
};
const ownPort = portFromEnv();

const positiveIntegerFromEnv = (name: string, fallback: number): number => {
  const value = Number(process.env[name] ?? fallback);
  if (!(Number.isInteger(value) && value > 0)) {
    console.error(
      `${name} must be a positive integer, got "${process.env[name]}".`
    );
    process.exit(1);
  }
  return value;
};

// Two Chromiums beside the dev server fit a laptop that other worktrees also
// load; Playwright's default is half the cores. CI leaves `workers` unset.
const workers = process.env.CI
  ? undefined
  : positiveIntegerFromEnv("E2E_WORKERS", 2);

// Several worktrees running the suite at once swapped the machine (HOO-2106),
// so a local run waits for a machine-wide slot before it starts its dev
// server. `--list` never takes one. The runner's first evaluation does and
// leaves a marker in the environment, so workers, which evaluate this config
// again, skip the queue.
const QUEUE_SLOT_ENV = "E2E_QUEUE_SLOT";

// `--list`, `--list=...` and the short `-l` only print test titles.
const listing = process.argv.some(
  (arg) => arg === "-l" || arg.startsWith("--list")
);
const queued = !process.env.CI && !listing && !process.env[QUEUE_SLOT_ENV];

// Three full suites at once ran the machine out of memory, and a session
// needs only the specs it touched; the full suite is CI's. A config that
// imports this one inherits the refusal.
const refuseFullSuite = () => {
  const refusal = fullSuiteRefusal({
    args: process.argv.slice(2),
    env: process.env,
    cwd: process.cwd(),
    testDir: path.join(import.meta.dirname, "e2e"),
  });
  if (refusal === null) return;
  console.error(refusal);
  process.exit(1);
};
if (queued) refuseFullSuite();

const takeQueueSlot = () => {
  const max = positiveIntegerFromEnv("E2E_MAX_RUNS", DEFAULT_MAX_RUNS);
  const dir =
    process.env.E2E_QUEUE_DIR ??
    path.join(os.homedir(), ".cache", "solana-playground-e2e");
  // A run without a `PORT` of its own takes its slot's, so two runs never
  // pick the same one; `PORT` set here is what workers and the dev server see.
  const slot = acquireSlot({
    dir,
    max,
    owner: { pid: process.pid, worktree: import.meta.dirname, port: ownPort },
    portForSlot: ownPort === undefined ? queuePort : undefined,
    onWait: (holders) => console.error(describeHolders(holders, max)),
  });
  process.env[QUEUE_SLOT_ENV] = String(slot.slot);
  process.env.PORT = String(slot.port);
  console.error(`e2e queue: got slot ${slot.slot}, port ${slot.port}`);
  process.on("exit", slot.release);
  // Release first, then let the signal take its usual course: our listener
  // is removed, so the re-raised signal ends the process as it would have.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const onSignal = () => {
      slot.release();
      process.off(signal, onSignal);
      process.kill(process.pid, signal);
    };
    process.on(signal, onSignal);
  }
  return slot.port;
};
// A worker reads the `PORT` its runner set; CI and `--list` take `PORT` or
// 3000 and no slot.
const port = queued ? takeQueueSlot() : ownPort ?? 3000;
const origin = `http://localhost:${port}`;

// A plain local run stays on Chromium and its memory budget. Playwright 1.62 has no
// `TestProject.default`, so `firefox` exists only when a `--project` can pick it.
const ALL_PROJECTS_ENV = "E2E_ALL_PROJECTS";
// Workers get no `--project` in their argv; the runner's answer reaches them through the environment.
if (process.argv.some((arg) => arg.split("=", 1)[0] === "--project")) {
  process.env[ALL_PROJECTS_ENV] = "1";
}
const shouldIncludeAllProjects = process.env[ALL_PROJECTS_ENV] === "1";

/** Specs about a Firefox-only failure, which the `chromium` project leaves out */
const FIREFOX_ONLY_SPECS = /-firefox\.e2e\.spec\.ts$/;

/**
 * Specs about WebKit's own behaviour, the only ones the `webkit` project
 * runs: the suite is not kept green on WebKit, and these check what Safari
 * users meet (IndexedDB connections it closes, HOO-3023). The other projects
 * leave them out.
 */
const WEBKIT_ONLY_SPECS = /-webkit\.e2e\.spec\.ts$/;

/** A saved layout with every column but the console open */
const TREE_OPEN_LAYOUT = JSON.stringify({
  v: 2,
  open: { nav: true, files: true, assistant: true, console: false },
});

// Playwright evaluates this config again in every worker, where our own dev
// server is already up. The runner's first evaluation probes the port and
// leaves the decision here, so workers read it instead of probing again.
const DEV_SERVER_DECISION_ENV = "E2E_DEV_SERVER";

const devServerDecision = (): "start" | "reuse" => {
  if (process.env.CI) return "start";
  const cached = process.env[DEV_SERVER_DECISION_ENV];
  if (cached === "start" || cached === "reuse") return cached;
  try {
    const decision = decideDevServer({
      port,
      root: import.meta.dirname,
      fromQueue: ownPort === undefined,
    });
    process.env[DEV_SERVER_DECISION_ENV] = decision;
    return decision;
  } catch (error) {
    if (!(error instanceof DevServerRefusal)) throw error;
    // The message is the whole answer; a stack trace would bury it. Exiting
    // here stops the run before any test.
    console.error(error.message);
    process.exit(1);
  }
};
const decision = devServerDecision();

// The wallet's key origin is compiled into the bundle, so one server cannot
// serve both kinds of spec. `e2e/wallet-key-origin.e2e.spec.ts` needs it on;
// the rest were written against keys in the page. A run whose shell sets
// `REACT_APP_WALLET_KEY_ORIGIN` (`yarn test-e2e:key-origin`, CI's
// `e2e-key-origin` job) runs that spec alone; any other run leaves it out by
// `testIgnore`, not `test.skip`, so the shards report no skip for it and
// `e2e-report` needs no line in `e2e/known-skips.txt`. A second dev server
// for the one spec compiled cold inside a shard's `globalTimeout` (HOO-2680).
const KEY_ORIGIN_SPEC = "**/wallet-key-origin.e2e.spec.ts";
const keyOriginRun = !!process.env.REACT_APP_WALLET_KEY_ORIGIN;
// The e2e helpers' own tests, which vitest runs (`vitest.config.ts`)
const VITEST_FILES = "**/*.test.mts";
// A project's own `testIgnore` replaces this one, so `chromium` repeats it.
const IGNORED_SPECS = keyOriginRun ? [] : [KEY_ORIGIN_SPEC, VITEST_FILES];

/**
 * Browser-level tests. Kept out of `src` so vitest never collects them -
 * its `include` would otherwise try to run `.spec.ts` files under a runner
 * that has no browser.
 */
export default defineConfig({
  testDir: "./e2e",
  // Playwright's own default, unless this is a key-origin run (above)
  testMatch: keyOriginRun
    ? KEY_ORIGIN_SPEC
    : "**/*.@(spec|test).?(c|m)[jt]s?(x)",
  testIgnore: IGNORED_SPECS,
  // The dev server is slow to boot: wasm chunks plus the generate step
  //
  // Per test. 30s was under what the slowest specs actually need: the
  // migration ones seed a config, reload, and wait for a whole workspace to
  // come back, and measure 38-47s on their own. They passed only when the
  // machine was otherwise idle, so the suite failed in a different place on
  // each sequential run -- which reads as flakiness and trains you to ignore
  // it. Raised to cover them with room, since a genuine hang still fails,
  // just a minute later. Override either way - tighter to catch a stall
  // sooner, looser when slowMo paces the run:
  //   E2E_TIMEOUT=15000 yarn test-e2e
  //   SLOWMO=800 E2E_TIMEOUT=120000 yarn test-e2e --headed
  timeout: Number(process.env.E2E_TIMEOUT ?? 60_000),
  // Deliberately well under the test timeout, so an assertion that will never
  // pass fails naming its locator rather than as a bare "test timeout". 10s
  // was not enough for the first assertion in a spec: that one waits on the
  // explorer's async init, which on a loaded machine running the suite
  // sequentially takes longer than everything that follows it.
  //   E2E_EXPECT_TIMEOUT=40000 yarn test-e2e
  expect: { timeout: positiveIntegerFromEnv("E2E_EXPECT_TIMEOUT", 20_000) },
  // CI's `--shard` splits by test; with a file as one group, the biggest
  // spec alone is 11 minutes on one worker, whatever the shard count. The
  // flag is unconditional, so a test that depends on its file's order fails
  // locally, where it gets fixed, not only on the runner.
  fullyParallel: true,
  // A committed `.only` runs just the focused tests; the rest never reach the
  // report, so the known-skips check cannot flag them.
  forbidOnly: !!process.env.CI,
  workers,
  // One retry in CI, none locally. The runner is three times slower than a
  // laptop and reorders what lands first, so a spec can fail there on timing
  // alone; red on every such run would block unrelated PRs and train people
  // to ignore the job. A pass on the retry is not a pass: Playwright reports
  // it as "flaky", the trace of the failed attempt is kept, and the
  // `e2e-report` job names it in the annotations as work to do. Locally a flake
  // fails outright, which is where it gets fixed. Quarantine is still an
  // explicit `test.skip`/`test.fixme` with the reason, never a retry.
  retries: process.env.CI ? 1 : 0,
  // `github` turns each failure into a PR annotation (Checks tab, inline
  // when the line is in the diff); `list` is the log a reviewer reads in
  // the job output; `json` is what the `e2e-report` job reads, since
  // neither of the other two prints a skip's reason.
  reporter: process.env.CI
    ? [
        ["list"],
        ["github"],
        ["json", { outputFile: "test-results/report.json" }],
      ]
    : "line",
  // Under the `e2e` shard job's `timeout-minutes` (reusable-client-v2.yml), so
  // Playwright itself ends a hung shard and still prints its summary; a
  // GitHub cancel keeps the traces but not the line saying which test was
  // running. 25 minutes, not 15: on run 42259738085 (2026-11-06, seven
  // shards) the slowest shard's `Browser tests` step took 14.7 minutes, so
  // 15 would end a healthy shard. Lower it when the shards are measured well
  // under 15 again.
  globalTimeout: process.env.CI ? 25 * 60_000 : 0,
  use: {
    baseURL: origin,
    // Every page starts as a visitor who left the file tree docked, as a
    // first visit opens it (client-v2-editor-head); a spec about a first
    // visit removes it and reloads (`client-v2-editor-head.e2e.spec.ts`,
    // `first-run.e2e.spec.ts`). At the default window the code area is under
    // 1100 px, so the docked tree has no column and "Files" opens it as the
    // dropdown; a spec that drives the column sets `DOCK_DESK`
    // (`e2e/viewports.ts`) itself.
    storageState: {
      cookies: [],
      origins: [
        {
          origin,
          localStorage: [
            { name: "layout", value: TREE_OPEN_LAYOUT },
            // Already answered, so the consent banner does not sit over the
            // console bar and the composer; `analytics-consent.e2e.spec.ts`
            // forgets it to see the banner
            { name: ANALYTICS_CHOICE_KEY, value: "declined" },
          ],
        },
      ],
    },
    // Every failed attempt keeps its trace, a flaky test's first attempt
    // included; CI uploads them as the shard job's artifact, and locally
    // `yarn playwright show-trace test-results/<test>/trace.zip` opens one.
    trace: "retain-on-failure",
    // Without this, an action inherits the whole test timeout and reports a
    // bare "test timeout" - naming no locator. Fail fast and say which one.
    actionTimeout: 10_000,
    // Watch the flow at human speed: SLOWMO=600 yarn test-e2e --headed
    launchOptions: { slowMo: Number(process.env.SLOWMO ?? 0) },
  },
  projects: [
    {
      name: CHROMIUM,
      use: { browserName: CHROMIUM },
      testIgnore: [...IGNORED_SPECS, FIREFOX_ONLY_SPECS, WEBKIT_ONLY_SPECS],
    },
    ...(shouldIncludeAllProjects
      ? [
          {
            name: FIREFOX,
            use: { browserName: FIREFOX },
            testIgnore: [...IGNORED_SPECS, WEBKIT_ONLY_SPECS],
          },
          {
            name: WEBKIT,
            use: { browserName: WEBKIT },
            testMatch: WEBKIT_ONLY_SPECS,
          },
        ]
      : []),
  ],
  webServer: {
    // `dev` runs `generate-fast`, then `generate-dev-crates`, which skips on
    // the stubs and on CI finds the restored crates current by key. A machine's
    // first local run generates them for about ten minutes, longer than the
    // local timeout below: run `yarn generate-dev-crates` once first
    command: "yarn dev",
    url: origin,
    // Only this worktree's own dev server is reused. Any other server on the
    // port fails the run in `decideDevServer` (HOO-2106: a run reused another
    // worktree's server on :3000 and reported false passes). CI always starts
    // its own.
    reuseExistingServer: decision === "reuse",
    // A minute on a laptop; a 2-vCPU runner compiles the same bundle several
    // times slower, and a boot that times out fails the whole job for nothing
    timeout: process.env.CI ? 600_000 : 300_000,
    // CRA prints "Failed to compile" to stdout, which Playwright drops by
    // default. A broken bundle still serves index.html, so without this
    // every test fails at its first locator with the cause nowhere in the
    // job log. Locally too: "Something is already running on port N" also
    // goes to stdout, and without it a start that fails says only "exited
    // early".
    stdout: "pipe",
    stderr: "pipe",
    // Blank, not unset: dotenv keeps a variable already set, so the platform
    // RPC URLs from `.env` stay out and Mainnet, Devnet and Testnet fall back
    // to the public endpoints the specs stub.
    // `TUTORIAL_TEST_DOCS`: a tutorial that lists no doc pages of its own gets
    // the test pages (`scripts/generate-tutorials.mjs`), so the doc tests
    // still run should Hello Anchor's list go. Hello Anchor lists its own
    // today, and the tests run on those
    env: {
      BROWSER: "none",
      PORT: String(port),
      // `.env.development` turns the wallet's key origin on for `yarn dev`;
      // the specs were written against keys in the page, so a server started
      // here keeps them there unless the shell sets these, and a shell that
      // sets them runs the key-origin spec alone (`keyOriginRun`). A reused
      // server (`decideDevServer`: this worktree's own `yarn dev`) was started
      // without this env, so on it every spec runs with the key origin on
      REACT_APP_WALLET_KEY_ORIGIN:
        process.env.REACT_APP_WALLET_KEY_ORIGIN ?? "",
      REACT_APP_WALLET_APP_ORIGIN:
        process.env.REACT_APP_WALLET_APP_ORIGIN ?? "",
      // `.env.development` turns Kora deploys on for `yarn dev`; the deploy
      // specs were written for the own-SOL path and must never reach the
      // live deployer, so a server started here keeps them off unless the
      // shell turns them on
      REACT_APP_KORA_DEPLOY: process.env.REACT_APP_KORA_DEPLOY ?? "false",
      // A made-up GA4 id, so the consent banner and the gtag path exist in
      // the bundle; the choice stored above keeps every other spec off Google
      REACT_APP_GA_MEASUREMENT_ID: TEST_MEASUREMENT_ID,
      REACT_APP_DEVNET_RPC_URL: "",
      REACT_APP_MAINNET_RPC_URL: "",
      REACT_APP_TESTNET_RPC_URL: "",
      TUTORIAL_TEST_DOCS: "1",
    },
  },
});
