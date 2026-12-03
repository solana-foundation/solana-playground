/**
 * Better Auth's schema check, run against the migrated database. `getAuth`
 * turns the runtime check off (HOO-3067: every new instance waited for it), so
 * this is where a migration that drifts from Better Auth's tables shows up.
 * Skips without `DATABASE_URL`; CI's test job has a migrated Postgres.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { getAuth } from "../src/features/auth/server.mjs";
import { getPool } from "../src/features/persistence/server.mjs";

const DB = process.env.DATABASE_URL;

test(
  "checks the migrated database against Better Auth's schema",
  { skip: !DB && "DATABASE_URL not set" },
  async () => {
    process.env.GITHUB_CLIENT_ID ||= "id";
    process.env.GITHUB_CLIENT_SECRET ||= "secret";
    process.env.AUTH_SECRET ||= "a-test-secret-of-at-least-32-bytes!";
    const auth = await getAuth();
    assert.ok(auth, "sign-in is configured for the check");
    const context = await auth.$context;
    assert.equal(typeof context.explicitSchemaCheck, "function");
    try {
      // Rejects with Better Auth's SchemaMismatchError, naming each difference
      await context.explicitSchemaCheck();
    } finally {
      await (await getPool())?.end();
    }
  }
);
