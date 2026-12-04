/**
 * `readSession` on a cold instance, in a process of its own: the pool and the
 * auth instance are module-level, so a file that already built them could not
 * show that a signed-out read never does (HOO-3067).
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import { readSession } from "./auth.mjs";

/**
 * A preview on Cloud SQL pointed at the production instance: the pool refuses
 * it before reaching Google, so any attempt to build auth logs and fails
 */
const REFUSED = {
  DB_PROVIDER: "cloud-sql",
  CLOUD_SQL_INSTANCE: "project:region:solpg",
  CLOUD_SQL_DATABASE: "solpg",
  CLOUD_SQL_USER: "vercel-preview@project.iam",
  GCP_PROJECT_NUMBER: "123",
  GCP_WORKLOAD_IDENTITY_POOL_ID: "vercel",
  GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID: "vercel",
  GCP_SERVICE_ACCOUNT_EMAIL: "vercel-preview@project.iam.gserviceaccount.com",
  VERCEL_ENV: "preview",
  GITHUB_CLIENT_ID: "id",
  GITHUB_CLIENT_SECRET: "secret",
  AUTH_SECRET: "a-test-secret-of-at-least-32-bytes!",
  DATABASE_URL: undefined,
};

let saved;
beforeEach(() => {
  saved = Object.keys(REFUSED).map((name) => [name, process.env[name]]);
  for (const [name, value] of Object.entries(REFUSED)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});
afterEach(() => {
  mock.restoreAll();
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("answers signed-out with no session cookie, without building the pool", async () => {
  const logged = mock.method(console, "error", () => {});
  assert.deepEqual(await readSession({ headers: { cookie: "theme=dark" } }), {
    status: "signed-out",
  });
  assert.deepEqual(await readSession({ headers: {} }), {
    status: "signed-out",
  });
  assert.equal(logged.mock.callCount(), 0);
});

test("builds the pool for a request with a session cookie", async () => {
  mock.method(console, "error", () => {});
  assert.deepEqual(
    await readSession({
      headers: { cookie: "__Secure-better-auth.session_token=t" },
    }),
    { status: "unavailable" }
  );
});
