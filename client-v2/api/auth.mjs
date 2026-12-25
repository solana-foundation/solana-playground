/**
 * Better Auth's catch-all. Every `/api/auth/...` path lands here.
 *
 * Not by file name: Vercel's zero-config `api/` routing gives each file
 * exactly one route, and a bracketed segment -- `[id]`, `[...all]`, it makes no
 * difference -- compiles to `([^/]+)`, a single segment. No file can serve a
 * subtree, so `/api/auth/sign-in/social` is unreachable however it is spelled.
 * `vercel.json` rewrites the subtree here instead, which is the one mechanism
 * that spans segments. `api-routing.test.mjs` holds the rule.
 *
 * The dev server arrives the other way, dispatching on the first path segment
 * (see `resolveApiRoute` in `scripts/api-route.mjs`).
 */
import { toNodeHandler } from "better-auth/node";

import {
  warnAboutMissingObservabilityIds,
  withObservability,
} from "../src/features/api/server.mjs";
import {
  AUTH_NOT_CONFIGURED,
  getAuth,
  hasSessionDataCookie,
  isKnownSignedOut,
  missingConfig,
} from "../src/features/auth/server.mjs";
import { createServerLogger } from "../src/shared/lib/logger/server.mjs";

const log = createServerLogger("api:auth");

/**
 * How long a session read may take before it is reported. Under the browser's
 * own limit (`READ_TIMEOUT_MS` in `features/auth/model/session.ts`), which only
 * counts the read it gives up on: that may be the visitor's connection, while a
 * read slow here is ours (HOO-3212).
 */
const SLOW_READ_MS = 8_000;

/**
 * Put the requested path back on the request.
 *
 * Better Auth routes on the path alone and 404s anything that is not below its
 * `/api/auth` base, so what the rewrite did with the sub-path matters. The
 * rewrite carries it in `authPath` (Vercel appends the captured parameter to
 * the destination query), which is the one copy we know arrives -- a rewritten
 * request may reach the function under the destination path rather than the
 * one the browser asked for.
 *
 * Rebuilding from the hint is idempotent: when the original path did survive,
 * this writes back what is already there.
 *
 * @param {import("node:http").IncomingMessage} req
 */
export const restorePath = (req) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const subPath = url.searchParams.get("authPath");
  if (!subPath) return;

  url.searchParams.delete("authPath");
  req.url = `/api/auth/${subPath}${url.search}`;
};

/**
 * Whether the request reads the session (`get-session`). Called after
 * `restorePath`, so the path is the one the browser asked for. The dev
 * servers (`scripts/api-route.mjs`) mount the routes on `/api` and leave the
 * rest in `req.url`, so the mount is put back in front. The path is Better
 * Auth's default `basePath` with its endpoint; `getAuth` sets none.
 *
 * @param {import("node:http").IncomingMessage & { baseUrl?: string }} req
 */
const isSessionRead = (req) =>
  req.method === "GET" &&
  new URL(`${req.baseUrl ?? ""}${req.url ?? "/"}`, "http://localhost")
    .pathname === "/api/auth/get-session";

/**
 * Whether the request is a session read Better Auth would answer with nobody
 * without reading a row or setting a cookie: known signed out
 * (`isKnownSignedOut`), with no session-data cookie for it to clear.
 *
 * @param {import("node:http").IncomingMessage & { baseUrl?: string }} req
 */
const isAnonymousSessionRead = (req) =>
  isSessionRead(req) && isKnownSignedOut(req) && !hasSessionDataCookie(req);

/**
 * Better Auth's answer, or a 503 where auth cannot be built or is not set up
 *
 * @param {{ getAuth: typeof getAuth }} deps
 */
const answerWith = (deps) => async (req, res) => {
  let auth;
  try {
    auth = await deps.getAuth();
  } catch (e) {
    // The pool could not be built: the Cloud SQL gate refused, or the token
    // exchange or the connector failed. The cause is in the function log
    // only; the body says nothing, since it may name the infrastructure
    // eslint-disable-next-line no-console -- server-side: Vercel's function log is where this goes
    console.error("auth: the database is unavailable", {
      message: e instanceof Error ? e.message : String(e),
    });
    res.statusCode = 503;
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    return res.end(
      JSON.stringify({ error: "Authentication is temporarily unavailable" })
    );
  }
  if (!auth) {
    // `missing` names the variables this deployment lacks. Every deployment
    // carries its own environment and none of it is visible from the outside,
    // so without this the only way to tell a misconfigured preview from a
    // broken one is another deploy. See `missingConfig` for why the names are
    // safe to say out loud.
    res.statusCode = 503;
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    return res.end(
      JSON.stringify({
        error: AUTH_NOT_CONFIGURED,
        missing: missingConfig(),
      })
    );
  }

  return toNodeHandler(auth)(req, res);
};

/**
 * The route, with the auth builder injected so a test can hold it open.
 *
 * @param {{ getAuth: typeof getAuth }} deps
 */
export const handleWith = (deps) => async (req, res) => {
  warnAboutMissingObservabilityIds();
  restorePath(req);
  // Every visitor's page reads the session, signed in or not. Answered here,
  // a signed-out read never waits for the pool, which a cold function builds
  // first (HOO-3067). Status, body and headers are Better Auth's own for the
  // same read, which `auth-shortcut.test.mjs` compares.
  if (isAnonymousSessionRead(req)) {
    res.statusCode = 200;
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.setHeader("pragma", "no-cache");
    return res.end("null");
  }
  const answer = answerWith(deps);
  if (!isSessionRead(req)) return answer(req, res);

  // Reported while it hangs: a function killed at its limit reports nothing
  const slow = setTimeout(() => {
    log.error(new Error(`session read unanswered after ${SLOW_READ_MS} ms`), {
      report: true,
    });
  }, SLOW_READ_MS);
  try {
    return await answer(req, res);
  } finally {
    clearTimeout(slow);
  }
};

export default withObservability("auth", handleWith({ getAuth }));
