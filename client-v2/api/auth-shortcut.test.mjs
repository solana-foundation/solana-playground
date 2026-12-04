/**
 * The route answers a signed-out session read itself (HOO-3067). This checks
 * that answer against Better Auth's own for the same read. Its own file, so
 * its own process: the auth instance and the pool are cached per module.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { getAuth } from "../src/features/auth/server.mjs";
import handler from "./auth.mjs";

test("answers a signed-out session read as Better Auth does", async () => {
  Object.assign(process.env, {
    // Unreachable: neither answer may need the database
    DATABASE_URL: "postgres://u:p@127.0.0.1:1/none",
    GITHUB_CLIENT_ID: "id",
    GITHUB_CLIENT_SECRET: "secret",
    AUTH_SECRET: "a-test-secret-of-at-least-32-bytes!",
  });
  for (const name of ["DB_PROVIDER", "CLOUD_SQL_INSTANCE"]) {
    delete process.env[name];
  }
  const res = {
    statusCode: 0,
    headers: {},
    body: "",
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(body) {
      this.body = body ?? "";
    },
  };
  await handler(
    { method: "GET", url: "/api/auth/get-session", headers: {} },
    res
  );
  const own = await (
    await getAuth()
  ).handler(new Request("http://localhost/api/auth/get-session"));
  assert.equal(res.statusCode, own.status);
  assert.equal(res.body, await own.text());
  assert.deepEqual(res.headers, Object.fromEntries(own.headers));
});
