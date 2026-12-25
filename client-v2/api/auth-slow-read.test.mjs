/** A session read the server is slow to answer is reported while it hangs (HOO-3212) */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import {
  initServerLogger,
  resetServerLogger,
} from "../src/shared/lib/logger/server.mjs";
import { authHandler } from "./auth.mjs";

const makeRes = () => ({ statusCode: 0, setHeader() {}, end() {} });

let entries;
beforeEach(() => {
  entries = [];
  initServerLogger({ providers: [{ log: (entry) => entries.push(entry) }] });
  mock.method(console, "error", () => {});
  mock.timers.enable({ apis: ["setTimeout"] });
});
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
  resetServerLogger();
});

/** Asks for `path` while auth is still being built; `finish` fails the build */
const send = (path) => {
  const build = Promise.withResolvers();
  const res = makeRes();
  const headers = { cookie: "__Secure-better-auth.session_token=abc" };
  const answered = authHandler({ getAuth: () => build.promise })(
    { method: "GET", url: `/api/auth/${path}`, headers },
    res
  );
  const finish = async () => {
    build.reject(new Error("the pool could not be built"));
    await answered;
    return res;
  };
  return { finish };
};

const reported = () => entries.filter((entry) => entry.report);

describe("client-v2-auth: The server is slow to answer a session read", () => {
  it("reports it after 8 s, while it is still unanswered", async () => {
    const request = send("get-session");

    mock.timers.tick(7_999);
    assert.deepEqual(reported(), []);
    mock.timers.tick(1);

    assert.deepEqual(
      reported().map((entry) => entry.error.message),
      ["session read unanswered after 8000 ms"]
    );
    await request.finish();
  });
});

it("reports nothing once the read is answered", async () => {
  const res = await send("get-session").finish();
  mock.timers.tick(60_000);

  assert.equal(res.statusCode, 503);
  assert.deepEqual(reported(), []);
});

it("does not time another auth route", async () => {
  const request = send("list-sessions");
  mock.timers.tick(60_000);

  assert.deepEqual(reported(), []);
  await request.finish();
});
