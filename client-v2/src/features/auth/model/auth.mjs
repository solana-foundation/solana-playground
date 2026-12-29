/**
 * Better Auth in database mode, over GitHub.
 *
 * Replaced the hand-rolled PKCE/state/cookie flow that used to live in
 * `api/github-oauth.mjs`, exactly as its own FIXME asked. The scope widens from "" to
 * `read:user` because a stateless sign-in needed no identity of its own and a
 * persisted one does. The stable key is the numeric GitHub id -- never the
 * login, which the user can change.
 *
 * Built lazily so the module can be imported with nothing configured: the
 * probe in `/api/sync` and the dev server both need that.
 */
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { getSessionCookie } from "better-auth/cookies";
import { oAuthProxy } from "better-auth/plugins";

import { authEnv } from "../../../shared/config/server-env.mjs";
import { createServerLogger } from "../../../shared/lib/logger/server.mjs";
// TODO(ui-migration 1.4): a feature importing a feature; the auth database adapter needs persistence's pool
import { getPool, missingDatabaseEnv } from "../../persistence/server.mjs";
import { SIGN_IN_ENV } from "../config.mjs";
import {
  isPreviewHostsValid,
  matchPreviewURLWith,
} from "../lib/preview-hosts.mjs";

const log = createServerLogger("auth:session");

let instance = null;

/**
 * What Better Auth builds its callback and redirect URLs from.
 *
 * Production sets `AUTH_BASE_URL` explicitly: one origin. A preview cannot:
 * every deployment gets its own URL and only learns it once it exists, so there
 * is nothing to put in the variable beforehand. Vercel injects the hostnames at
 * runtime instead -- no scheme -- and a preview answers on two of them: the
 * per-deployment `VERCEL_URL` and the branch alias `VERCEL_BRANCH_URL`, which
 * follows the branch's latest deployment. People open both, so a preview gets
 * Better Auth's dynamic base URL: each request resolves to its own `Host`,
 * provided that host is one of these, and each host carries a session of its
 * own. A request on any other host, or with no `Host`, falls back to
 * `VERCEL_URL`, as every request did before the alias was listed: its sign-in
 * is refused as `INVALID_ORIGIN` and its session reads as signed out, rather
 * than Better Auth throwing on every request there.
 *
 * `undefined` rather than `""` when nothing is set, so local development falls
 * through to Better Auth's own default instead of being handed a base URL that
 * is not one.
 *
 * {@link deploymentOrigins} derives the origins `isAllowedOrigin` accepts from
 * this same value, rather than from a second copy of "where we are deployed"
 * that could drift from it: an origin check keyed off a different answer than
 * the cookie's would be a check of nothing in particular.
 *
 * @returns {string | {
 *   allowedHosts: string[];
 *   protocol: "https";
 *   fallback: string;
 * } | undefined} the base URL, the hosts a preview resolves among, or
 * `undefined` to let Better Auth decide
 */
export const resolveBaseURL = () => {
  const { AUTH_BASE_URL, VERCEL_BRANCH_URL, VERCEL_URL } = authEnv();
  if (AUTH_BASE_URL) return AUTH_BASE_URL;

  const allowedHosts = [VERCEL_BRANCH_URL, VERCEL_URL].filter(Boolean);
  if (!allowedHosts.length) return undefined;
  return {
    allowedHosts,
    protocol: "https",
    fallback: `https://${VERCEL_URL ?? VERCEL_BRANCH_URL}`,
  };
};

/**
 * The origins this deployment serves sign-in on: the one `AUTH_BASE_URL`
 * names, or each of a preview's Vercel hostnames. Empty in local development.
 * Reduced to `URL.origin` because `AUTH_BASE_URL` may legitimately carry a
 * path and an `Origin` header never does.
 *
 * @returns {string[]}
 */
export const deploymentOrigins = () => {
  const base = resolveBaseURL();
  if (base === undefined) return [];
  if (typeof base === "string") return [new URL(base).origin];
  return base.allowedHosts.map((host) => `https://${host}`);
};

/**
 * The plugin's before hooks, each held to redirects this host trusts: to
 * itself, or to a hostname in `AUTH_OAUTH_PROXY_PREVIEW_HOSTS`.
 *
 * The hook on `/callback/:id` redirects the profile, the user's GitHub token
 * in it, to a URL it reads from `state` and never checks (better-auth 1.7.15).
 * Every preview holds the secret that seals `state` and opens the
 * profile, so without this whoever holds it picks where the token goes. The
 * check is on the redirect the hook throws, whichever field it came from.
 */
const holdRedirects = (hooks) => {
  const { AUTH_OAUTH_PROXY_PREVIEW_HOSTS = "" } = authEnv();
  const isListedPreview = matchPreviewURLWith(AUTH_OAUTH_PROXY_PREVIEW_HOSTS);
  /** The host's own error page; never a profile, which only a preview opens */
  const isOwnPage = (location) => {
    if (!URL.canParse(location)) return false;
    const { origin, searchParams } = new URL(location);
    return deploymentOrigins().includes(origin) && !searchParams.has("profile");
  };

  return hooks.map((hook) => ({
    ...hook,
    handler: async (ctx) => {
      try {
        return await hook.handler(ctx);
      } catch (e) {
        const location = new Headers(e?.headers).get("location");
        if (
          location === null ||
          isListedPreview(location) ||
          isOwnPage(location)
        ) {
          throw e;
        }
        // Reported: a mistyped entry in the list refuses every preview
        log.warn("OAuth proxy: refused a redirect to an unlisted hostname", {
          report: true,
          context: {
            hostname: URL.canParse(location) ? new URL(location).hostname : "",
          },
        });
        // A new error: the old one carries the location and the profile in it
        throw new APIError("FORBIDDEN", {
          code: "UNTRUSTED_PREVIEW",
          message:
            "The sign-in host does not list this preview's hostname. Open the " +
            "deployment's own URL, or add the hostname to the host's list.",
        });
      }
    },
  }));
};

/** Whether this deployment is the staging sign-in host */
const isSignInHost = ({ AUTH_OAUTH_PROXY_HOST, VERCEL_ENV }) =>
  AUTH_OAUTH_PROXY_HOST === "true" && VERCEL_ENV !== "preview";

/**
 * Better Auth's OAuth proxy, so every preview signs in through one GitHub app:
 * a preview sends GitHub to the host's callback (`AUTH_OAUTH_PROXY_URL`), and
 * the host hands the profile back encrypted with `AUTH_OAUTH_PROXY_SECRET`.
 * The host is a staging app of its own, never production, so a preview holds
 * no secret of production's sign-in (HOO-2816). How it is deployed:
 * `docs/deploy-client-vercel.md`, "Sign-in on previews".
 *
 * Off without the secret. Two roles, each decided by the deployment itself:
 *
 * - A Vercel preview whose proxy URL names another origin completes a
 *   proxied sign-in.
 * - A deployment outside a preview with `AUTH_OAUTH_PROXY_HOST=true` is the
 *   host, and drops the plugin's endpoints, which turn an encrypted payload
 *   into a session: the secret sits in every preview's environment, so on the
 *   host they would let whoever holds one sign in as anyone. It redirects
 *   only to the previews it lists ({@link holdRedirects}).
 *
 * Any other deployment outside a preview installs no proxy at all, so
 * production handed the secret or a preview's settings by mistake neither
 * completes nor hosts a proxied sign-in; `scripts/check-auth-env.mjs` fails
 * its build too. A preview whose proxy URL is one of its own hostnames keeps
 * the plugin without its endpoints, as it would otherwise complete a payload
 * it forged for itself.
 *
 * Exported for tests.
 *
 * @returns {object[]} the plugins to install, empty when the proxy is off
 */
export const oauthProxyPlugins = () => {
  const env = authEnv();
  const { AUTH_OAUTH_PROXY_URL, AUTH_OAUTH_PROXY_SECRET } = env;
  if (!AUTH_OAUTH_PROXY_SECRET) return [];
  const isPreviewDeployment = env.VERCEL_ENV === "preview";
  if (!isPreviewDeployment && !isSignInHost(env)) return [];

  const base = resolveBaseURL();
  const fixed = typeof base === "string" ? base : undefined;
  const plugin = oAuthProxy({
    productionURL: AUTH_OAUTH_PROXY_URL ?? fixed,
    // The origin the session cookie is issued for. A preview's depends on the
    // request, so it is left to the plugin, which takes the request's origin
    // only when Better Auth trusts it -- here, one of `allowedHosts`.
    currentURL: fixed,
    secret: AUTH_OAUTH_PROXY_SECRET,
  });

  // Parsed last, so a malformed AUTH_BASE_URL on the host fails in Better
  // Auth's own check, which names the value, rather than here
  const proxiesElsewhere = () => {
    const origins = deploymentOrigins();
    return (
      origins.length > 0 &&
      !origins.includes(new URL(AUTH_OAUTH_PROXY_URL).origin)
    );
  };
  const isPreview =
    isPreviewDeployment &&
    AUTH_OAUTH_PROXY_URL !== undefined &&
    proxiesElsewhere();
  if (isPreview) return [plugin];
  return [
    {
      ...plugin,
      endpoints: {},
      hooks: { ...plugin.hooks, before: holdRedirects(plugin.hooks.before) },
    },
  ];
};

/**
 * Whether a state-changing request came from our own deployment.
 *
 * Every route that acts on a signed-in user's behalf calls this before reading
 * the session. The session cookie is `SameSite=Lax`, which keeps it off a
 * cross-site write. That is Better Auth's default rather than a decision made
 * here, and a same-site origin (a sibling subdomain) or a later
 * `sameSite: "none"` would send it. A JSON body is no defence either:
 * `readJson` ignores `content-type`, so a `text/plain` POST needs no preflight.
 * This is the control written down, so the next person to touch cookie
 * attributes finds it.
 *
 * {@link deploymentOrigins} is empty when neither `AUTH_BASE_URL` nor a Vercel
 * hostname is set, which is local development: there is no deployment
 * origin to compare against, so there is no check to make. On a preview,
 * either of its hostnames is ours.
 *
 * A request carrying no `Origin` at all is allowed through. Every browser
 * sends one on PUT, POST and DELETE, so a missing header is a client that had
 * to attach the session cookie itself -- not the attack this guards against.
 * It also keeps the tests honest: `yarn test-api` calls these handlers
 * directly, and making every body-level case fake a header would have each of
 * them assert the header rather than the thing the case is about.
 *
 * @param {import("node:http").IncomingMessage} req
 */
export const isAllowedOrigin = (req) => {
  const origin = req.headers.origin;
  if (!origin) return true;

  let expected;
  try {
    expected = deploymentOrigins();
  } catch (e) {
    // Refuses every write until fixed; logged, since the 403 names the client
    log.error(new Error("AUTH_BASE_URL is not a URL", { cause: e }), {
      report: true,
    });
    return false;
  }
  if (!expected.length) return true;

  try {
    return expected.includes(new URL(origin).origin);
  } catch {
    // An `Origin` we cannot even parse is not one of ours
    return false;
  }
};

/**
 * Which of the settings sign-in needs are absent or unusable.
 *
 * The same list `getAuth` refuses on, so the two cannot drift, and the reason
 * `/api/auth` gives for a 503. Names only, never values: on a platform where
 * every deployment carries its own environment, "which variable is missing
 * here" is the question a deployment cannot answer from the outside, and the
 * names are already in `.env.example` and in this file. An unconfigured
 * deployment is one that does not hold the secrets to begin with.
 *
 * @returns {string[]} the missing variable names, empty when sign-in can run
 */
export const missingConfig = () => {
  const env = authEnv();
  // The database's variables depend on `DB_PROVIDER` and belong to the
  // persistence slice. An unknown `DB_PROVIDER` is reported as `DB_PROVIDER`:
  // the pool still refuses it by name for sync, but sign-in answers 503
  // naming the setting rather than failing on the pool
  const database = missingDatabaseEnv((name) => !!process.env[name]);
  const present = {
    GITHUB_CLIENT_ID: !!env.GITHUB_CLIENT_ID,
    GITHUB_CLIENT_SECRET: !!env.GITHUB_CLIENT_SECRET,
    // Signs the session cookie; a deployment must never fall back to a default
    AUTH_SECRET: !!env.AUTH_SECRET,
  };
  // The OAuth proxy's settings are optional, so not in `SIGN_IN_ENV`; only a
  // half-set or malformed proxy is reported
  const proxyURL = env.AUTH_OAUTH_PROXY_URL;
  return [
    ...database,
    ...SIGN_IN_ENV.filter((name) => !present[name]),
    // A host flag that is not exactly "true" makes no host: say so where the
    // secret shows one was meant. Without it the proxy is off either way, and
    // production's own sign-in must not go down for a stray flag
    env.AUTH_OAUTH_PROXY_SECRET &&
    env.AUTH_OAUTH_PROXY_HOST !== undefined &&
    env.AUTH_OAUTH_PROXY_HOST !== "true"
      ? "AUTH_OAUTH_PROXY_HOST"
      : undefined,
    // A proxy URL alone leaves the proxy off, and the preview then sends GitHub
    // its own callback, which GitHub rejects with nothing said here. So does
    // the host flag alone: the staging app then hosts nothing
    (proxyURL || env.AUTH_OAUTH_PROXY_HOST === "true") &&
    !env.AUTH_OAUTH_PROXY_SECRET
      ? "AUTH_OAUTH_PROXY_SECRET"
      : undefined,
    // A host with none refuses every preview; an entry of no known form
    // matches nothing
    isSignInHost(env) &&
    !isPreviewHostsValid(env.AUTH_OAUTH_PROXY_PREVIEW_HOSTS)
      ? "AUTH_OAUTH_PROXY_PREVIEW_HOSTS"
      : undefined,
    // Unparseable, it would throw from `getAuth` on every request. Absent on
    // a preview holding the secret, the preview sends GitHub its own
    // callback, which the host's OAuth app rejects
    (proxyURL && !URL.canParse(proxyURL)) ||
    (!proxyURL && env.AUTH_OAUTH_PROXY_SECRET && env.VERCEL_ENV === "preview")
      ? "AUTH_OAUTH_PROXY_URL"
      : undefined,
  ].filter(Boolean);
};

/**
 * The user fields taken from a GitHub profile at sign-in, beyond Better Auth's
 * own `name`, `email` and `image`.
 *
 * `githubCreatedAt` decides the user's tier on `/api/agent`: an account
 * younger than `PG_AI_NEWCOMER_AGE_DAYS` is a `newcomer`. A date GitHub sends
 * malformed is left out rather than stored as an invalid one, and
 * `/api/agent` looks it up after the user's next turn.
 *
 * Exported for tests.
 *
 * @param {{ login?: string; created_at?: string }} profile GitHub's `/user`
 * @returns {{ login?: string; githubCreatedAt?: Date }}
 */
export const mapGithubProfile = (profile) => {
  const created = new Date(profile.created_at ?? NaN);
  return {
    login: profile.login,
    githubCreatedAt: Number.isNaN(created.getTime()) ? undefined : created,
  };
};

/**
 * The auth instance, created on first use.
 *
 * Async because the pool is: a provider may need a network round trip before
 * it has one, and rejects when it cannot build one.
 *
 * @returns {Promise<ReturnType<typeof betterAuth> | null>} the instance, or
 * `null` when the database or the GitHub credentials are missing
 */
export const getAuth = async () => {
  if (missingConfig().length) return null;
  const pool = await getPool();

  if (!instance) {
    const env = authEnv();
    instance = betterAuth({
      database: pool,
      baseURL: resolveBaseURL(),
      secret: env.AUTH_SECRET,
      plugins: oauthProxyPlugins(),
      account: ACCOUNT_OPTIONS,
      // The one endpoint that lets a signed-in user write their own user
      // fields. The panel never calls it, and `githubCreatedAt` must not be
      // the user's to set: it decides how much they may spend on
      // `/api/agent`. With it gone, a user field is written only from the
      // GitHub profile at sign-in, which is what lets the fields below be
      // `input: true` -- Better Auth 1.7.5 drops an `input: false` field
      // that `mapProfileToUser` returns (`parseAdditionalUserInputFromProviderProfile`),
      // so `login` had never been stored.
      disabledPaths: ["/update-user"],
      // Better Auth 1.7 checks the tables against its schema on each new
      // instance, and requests wait for that check until it first passes: a
      // connection through the Cloud SQL connector and a scan of the catalog,
      // a signed-out session read included (HOO-3067). dbmate owns the schema
      // (`db/migrations`); `api/auth-schema.test.mjs` runs the same check against the
      // migrated database in CI, and a column missing in production still
      // fails the query that needs it.
      advanced: { database: { validateSchema: false } },
      user: {
        additionalFields: {
          // The @handle. Better Auth's core schema has `name` and `image` but
          // not the login, and the account row and menu render it. Never an identity
          // key -- a login can be changed; ownership keys off `user.id`.
          login: { type: "string", required: false, input: true },
          // GitHub's `created_at`, for the tier on `/api/agent`
          githubCreatedAt: { type: "date", required: false, input: true },
        },
      },
      socialProviders: {
        github: {
          clientId: env.GITHUB_CLIENT_ID,
          clientSecret: env.GITHUB_CLIENT_SECRET,
          // Not applied to a sign-in through the OAuth proxy, whose payload
          // carries only Better Auth's own user fields: a preview's user has
          // no `login` (see "Sign-in on previews" in the deploy doc), and
          // `/api/agent` learns its `githubCreatedAt` after a turn.
          //
          // Runs on every sign-in, but Better Auth stores what it returns
          // only when it creates the user (`overrideUserInfoOnSignIn` is
          // off). A user created before these fields gets them from neither
          // path here; `/api/agent` covers `githubCreatedAt` the same way.
          mapProfileToUser: mapGithubProfile,
          // Scope is deliberately not set. Better Auth already requests
          // `read:user user:email`, and the option appends rather than
          // replaces -- passing `["read:user"]` only duplicated it in the
          // authorize URL. `user:email` is not droppable either: the `email`
          // column it fills is `not null unique`, so sign-in fails without it
          // for any account whose email is private.
        },
      },
    });
  }
  return instance;
};

/**
 * How Better Auth stores the provider's tokens: encrypted with `AUTH_SECRET`,
 * which lives in the deployment's environment and never in the database, so a
 * row read through a leak, a backup or an operator holds no usable GitHub
 * token (HOO-2881). Every sign-in rewrites the row's token under this option;
 * rows written before it are encrypted by `scripts/db/encrypt-github-tokens.mjs`,
 * and until then read back as they are. Rotating `AUTH_SECRET` makes every
 * encrypted token unreadable: `readGithubToken` answers `NoGithubGrant` with
 * reason `unreadable`, and the user's next sign-in stores a fresh one.
 *
 * Exported for tests.
 */
export const ACCOUNT_OPTIONS = Object.freeze({ encryptOAuthTokens: true });

/**
 * Whether a request carries a session cookie at all: Better Auth's
 * session-token cookie under its default name, with or without the
 * `__Secure-` prefix it adds on HTTPS. Says nothing about whether the session
 * is valid; only Better Auth, with the database, can say that. `getAuth` sets
 * no cookie prefix or name, and `auth.test.mjs` checks that the name the
 * instance issues is one this recognises.
 *
 * @param {{ headers: import("node:http").IncomingHttpHeaders }} req
 */
export const hasSessionCookie = (req) => {
  const cookie = req.headers.cookie;
  if (!cookie) return false;
  return Boolean(getSessionCookie(new Headers({ cookie })));
};

/**
 * Whether a request carries Better Auth's session-data cookie (the cookie
 * cache), whole or in chunks, under the same default name and prefix as
 * `hasSessionCookie`. A session read clears a leftover one, so only Better
 * Auth may answer such a read.
 *
 * @param {{ headers: import("node:http").IncomingHttpHeaders }} req
 */
export const hasSessionDataCookie = (req) =>
  (req.headers.cookie ?? "").split(";").some((pair) => {
    const name = pair
      .split("=")[0]
      .trim()
      .replace(/^__Secure-/, "");
    return (
      name === "better-auth.session_data" ||
      name.startsWith("better-auth.session_data.")
    );
  });

/**
 * Whether the request is known to be signed out before auth is built: sign-in
 * is configured and no session cookie came with it, so every session lookup
 * would answer nobody before reading a row. Asked first because building auth
 * is what costs: on a cold function it opens the pool, which on Cloud SQL
 * loads Google's libraries and calls Google before the first query (HOO-3067).
 * A deployment without sign-in is never known signed out, so it keeps saying
 * it is not configured.
 *
 * @param {{ headers: import("node:http").IncomingHttpHeaders }} req
 */
export const isKnownSignedOut = (req) =>
  missingConfig().length === 0 && !hasSessionCookie(req);

/**
 * Who a request is signed in as. Never throws: `unavailable` when building auth
 * or the lookup threw, `unconfigured` when sign-in lacks its settings.
 *
 * A request with no session cookie is `signed-out` without a lookup
 * (`isKnownSignedOut`), even while the database is down: whoever sent it is
 * signed out either way, and the outage still reaches the log from every
 * request that does need the database, a sign-in among them.
 *
 * With a session cookie, `unavailable` is never `signed-out`: a route that
 * spends something on the user's behalf answers it with "try again", not
 * "sign in", since signing in needs the same lookup. Unverified:
 * which Better Auth failures throw rather than answer `null`; a database outage
 * is assumed to throw.
 *
 * @param {import("node:http").IncomingMessage} req
 * @returns {Promise<
 *   | { status: "signed-in"; user: { id: string } }
 *   | { status: "signed-out" }
 *   | { status: "unavailable" }
 *   | { status: "unconfigured" }
 * >}
 */
export const readSession = async (req) => {
  try {
    if (isKnownSignedOut(req)) return { status: "signed-out" };
    // Inside the `try`: building the instance opens the pool, and a route such
    // as `/api/mcp` must keep serving signed-out callers when that throws
    const auth = await getAuth();
    if (!auth) return { status: "unconfigured" };

    const { fromNodeHeaders } = await import("better-auth/node");
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    return session?.user
      ? { status: "signed-in", user: { id: String(session.user.id) } }
      : { status: "signed-out" };
  } catch (e) {
    log.error(e, { report: true, context: { op: "readSession" } });
    return { status: "unavailable" };
  }
};

/**
 * The signed-in user for a request, or `null`.
 *
 * Fails closed: a failed lookup or unconfigured sign-in reads as signed out,
 * after `readSession` has logged a failure. Use `readSession` where they need
 * different answers.
 *
 * @param {import("node:http").IncomingMessage} req
 * @returns {Promise<{id: string} | null>}
 */
export const requireUser = async (req) => {
  const session = await readSession(req);
  return session.status === "signed-in" ? session.user : null;
};
