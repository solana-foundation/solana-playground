// Its own file, so its own process under `node --test`: auth.test.mjs opens the
// persistence pool against a database that does not exist, and the pool
// outlives the fresh `auth.mjs` each case here loads
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";

/** Sets each named variable, or deletes it for `undefined`, and returns a restore */
const withEnv = (vars) => {
  const saved = Object.keys(vars).map((name) => [name, process.env[name]]);
  const assign = (entries) => {
    for (const [name, value] of entries) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  assign(Object.entries(vars));
  return () => assign(saved);
};

const load = async () => {
  // Fresh module per case: the auth instance is memoised at module scope
  const url = new URL("./auth.mjs", import.meta.url);
  url.searchParams.set("t", String(Math.random()));
  return import(url.href);
};

// The cases that run a request need a real database
const needsDatabase = process.env.DATABASE_URL ? false : "needs DATABASE_URL";

const HOST = "https://solana-playground-teal.vercel.app";
const PREVIEW_HOST = "solana-playground-pkjmoi7zg-my-team.vercel.app";
const PREVIEW = `https://${PREVIEW_HOST}`;
const BRANCH_HOST = "solana-playground-git-new-face-my-team.vercel.app";
const BRANCH = `https://${BRANCH_HOST}`;
const OTHER = "https://solana-playground-evil-my-team.vercel.app";
const PROXY_SECRET = "proxy-secret-proxy-secret-proxy-secret";
const PREVIEW_HOSTS = `solana-playground-*-my-team.vercel.app,${BRANCH_HOST}`;

/**
 * The environment a preview deploys with: the host's URL, no base URL, and
 * Vercel's two hostnames for it
 */
const asPreview = () => {
  process.env.VERCEL_ENV = "preview";
  process.env.VERCEL_URL = PREVIEW_HOST;
  process.env.VERCEL_BRANCH_URL = BRANCH_HOST;
  process.env.AUTH_OAUTH_PROXY_URL = HOST;
  process.env.AUTH_OAUTH_PROXY_SECRET = PROXY_SECRET;
};

/**
 * The environment the host, the staging sign-in app, deploys with: its own
 * base URL, the host flag, no proxy URL
 */
const asHost = () => {
  process.env.VERCEL_ENV = "production";
  process.env.AUTH_BASE_URL = HOST;
  process.env.AUTH_OAUTH_PROXY_HOST = "true";
  process.env.AUTH_OAUTH_PROXY_PREVIEW_HOSTS = PREVIEW_HOSTS;
  process.env.AUTH_OAUTH_PROXY_SECRET = PROXY_SECRET;
};

/** The proxy's completion endpoint, with a profile that does not decrypt */
const complete = (auth, origin) =>
  auth.handler(
    new Request(
      `${origin}/api/auth/callback/github/oauth-proxy?callbackURL=%2F&profile=x`
    )
  );

/**
 * What `signIn.social` sends from the popup, on `origin`'s host and from the
 * page at `from`. With a cookie, as a browser on a protected preview always
 * has `_vercel_jwt`: Better Auth checks the `Origin` only on a request that
 * carries one.
 */
const signInWith =
  (errorCallbackURL) =>
  (auth, origin, from = origin) =>
    auth.handler(
      new Request(`${origin}/api/auth/sign-in/social`, {
        method: "POST",
        headers: {
          origin: from,
          cookie: "_vercel_jwt=x",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          provider: "github",
          callbackURL: "/api/auth-complete?nonce=n",
          errorCallbackURL,
          disableRedirect: true,
        }),
      })
    );

const signIn = signInWith(undefined);

/**
 * Better Auth over this environment's proxy plugins, with users in memory: a
 * whole proxied sign-in runs without a database
 */
const buildAuth = async () => {
  const { betterAuth } = await import("better-auth");
  const { oauthProxyPlugins, resolveBaseURL } = await load();
  return betterAuth({
    baseURL: resolveBaseURL(),
    secret: process.env.AUTH_SECRET,
    plugins: oauthProxyPlugins(),
    socialProviders: { github: { clientId: "id", clientSecret: "secret" } },
    logger: { disabled: true },
  });
};

/** GitHub's three endpoints a sign-in calls, answered in memory */
const GITHUB_ANSWERS = {
  "https://github.com/login/oauth/access_token": {
    access_token: "gho_test",
    token_type: "bearer",
    scope: "read:user,user:email",
  },
  "https://api.github.com/user": {
    id: 1,
    login: "ada",
    name: "Ada",
    email: "ada@example.com",
    avatar_url: "https://avatars.example/ada",
  },
  "https://api.github.com/user/emails": [
    { email: "ada@example.com", primary: true, verified: true },
  ],
};

const withGithub = (t) =>
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    assert.ok(GITHUB_ANSWERS[url], `unexpected request to ${url}`);
    return Response.json(GITHUB_ANSWERS[url]);
  });

/**
 * GitHub's answer to a sign-in started on `origin`, as the host receives it:
 * the `state` is sealed with the secret every preview holds, so whoever holds
 * it picks the origin
 */
const callbackFrom = async (origin, errorCallbackURL) => {
  asPreview();
  const hostname = new URL(origin).host;
  process.env.VERCEL_URL = hostname;
  process.env.VERCEL_BRANCH_URL = hostname;
  // Not read by the host. Named elsewhere, or a sign-in that starts on the
  // host's own origin would skip the proxy
  process.env.AUTH_OAUTH_PROXY_URL = "https://signin.example";
  const preview = await buildAuth();
  const res = await signInWith(errorCallbackURL)(preview, origin);
  assert.equal(res.status, 200);
  const state = new URL((await res.json()).url).searchParams.get("state");

  delete process.env.AUTH_OAUTH_PROXY_URL;
  asHost();
  const url = new URL(`${HOST}/api/auth/callback/github`);
  url.searchParams.set("state", state);
  return { preview, cookie: res.headers.get("set-cookie"), url };
};

/**
 * Where the host sends the user back to after GitHub: the `callbackURL` the
 * proxy seals into the `state` it hands GitHub, as the host decrypts it
 */
const returnURL = async (res) => {
  const { symmetricDecrypt } = await import("better-auth/crypto");
  const { hkdf } = await import("@noble/hashes/hkdf.js");
  const { sha256 } = await import("@noble/hashes/sha2.js");
  const { bytesToHex, utf8ToBytes } = await import("@noble/hashes/utils.js");
  // Since 1.7.7 the proxy seals each payload with its own HKDF key (`derivePurposeKey`, not exported)
  const keyFor = (purpose) =>
    bytesToHex(
      hkdf(
        sha256,
        utf8ToBytes(PROXY_SECRET),
        utf8ToBytes("better-auth:oauth-encryption:v1"),
        utf8ToBytes(`better-auth:${purpose}:v1`),
        32
      )
    );
  const state = new URL((await res.json()).url).searchParams.get("state");
  const openFor = (purpose) => async (data) =>
    JSON.parse(await symmetricDecrypt({ key: keyFor(purpose), data }));
  const { stateCookie } = await openFor("oauth-proxy-package")(state);
  return new URL((await openFor("oauth-proxy-state")(stateCookie)).callbackURL);
};

describe("oauthProxyPlugins", () => {
  // Cleared for each case: `yarn test-api` loads `.env`
  let restore;
  beforeEach(() => {
    restore = withEnv({
      AUTH_BASE_URL: undefined,
      VERCEL_ENV: undefined,
      VERCEL_URL: undefined,
      VERCEL_BRANCH_URL: undefined,
      AUTH_OAUTH_PROXY_URL: undefined,
      AUTH_OAUTH_PROXY_SECRET: undefined,
      AUTH_OAUTH_PROXY_HOST: undefined,
      AUTH_OAUTH_PROXY_PREVIEW_HOSTS: undefined,
      AUTH_SECRET: "a-test-secret-of-at-least-32-bytes!",
      GITHUB_CLIENT_ID: "id",
      GITHUB_CLIENT_SECRET: "secret",
    });
  });
  afterEach(() => restore());

  test("serves a preview on both of its hostnames", async () => {
    asPreview();
    const { deploymentOrigins } = await load();
    assert.deepEqual(deploymentOrigins(), [BRANCH, PREVIEW]);
  });

  test("serves a preview with no branch alias on its deployment URL", async () => {
    asPreview();
    delete process.env.VERCEL_BRANCH_URL;
    const { deploymentOrigins } = await load();
    assert.deepEqual(deploymentOrigins(), [PREVIEW]);
  });

  test("serves AUTH_BASE_URL alone wherever it is set", async () => {
    asHost();
    process.env.VERCEL_URL = PREVIEW_HOST;
    process.env.VERCEL_BRANCH_URL = BRANCH_HOST;
    const { deploymentOrigins } = await load();
    assert.deepEqual(deploymentOrigins(), [HOST]);
  });

  test("allows writes from either of a preview's hostnames", async () => {
    asPreview();
    const { isAllowedOrigin } = await load();
    const from = (origin) => isAllowedOrigin({ headers: { origin } });
    assert.equal(from(BRANCH), true);
    assert.equal(from(PREVIEW), true);
    assert.equal(from(OTHER), false);
  });

  test("is off without the secret", async () => {
    process.env.VERCEL_URL = PREVIEW_HOST;
    process.env.AUTH_OAUTH_PROXY_URL = HOST;
    const { oauthProxyPlugins } = await load();
    assert.deepEqual(oauthProxyPlugins(), []);
  });

  test("serves the completion endpoint on a preview", async () => {
    asPreview();
    const { oauthProxyPlugins } = await load();
    const [plugin] = oauthProxyPlugins();
    assert.ok(plugin.endpoints.oAuthProxyCompletion);
  });

  // The secret sits in every preview's environment; on the host the endpoint
  // would turn a payload anyone holding it can forge into a session there
  test("client-v2-preview-sign-in: The staging app is the host", async () => {
    asHost();
    const { oauthProxyPlugins } = await load();
    const [plugin] = oauthProxyPlugins();
    assert.deepEqual(plugin.endpoints, {});
    assert.ok(plugin.hooks.before.length > 0);
  });

  test("is the host when the proxy URL names this deployment", async () => {
    asHost();
    process.env.AUTH_OAUTH_PROXY_URL = `${HOST}/`;
    const { oauthProxyPlugins } = await load();
    const [plugin] = oauthProxyPlugins();
    assert.deepEqual(plugin.endpoints, {});
  });

  // A preview whose proxy URL is one of its own hostnames would otherwise complete a payload it forged for itself
  for (const [label, url] of [
    ["branch alias", BRANCH],
    ["deployment URL", PREVIEW],
  ]) {
    test(`drops the completion endpoints when the proxy URL is its ${label}`, async () => {
      asPreview();
      process.env.AUTH_OAUTH_PROXY_URL = url;
      const { oauthProxyPlugins } = await load();
      const [plugin] = oauthProxyPlugins();
      assert.deepEqual(plugin.endpoints, {});
    });
  }

  // Fails closed: production given the preview's settings by mistake installs
  // no proxy at all, neither its endpoints nor its hooks (HOO-2816)
  test("is off outside a preview without the host flag", async () => {
    asPreview();
    process.env.VERCEL_ENV = "production";
    const { oauthProxyPlugins } = await load();
    assert.deepEqual(oauthProxyPlugins(), []);
  });

  // Production holds the secret by mistake: it must not become the host
  test("client-v2-preview-sign-in: Production handed the secret by mistake", async () => {
    asHost();
    delete process.env.AUTH_OAUTH_PROXY_HOST;
    const { oauthProxyPlugins } = await load();
    assert.deepEqual(oauthProxyPlugins(), []);
  });

  test('is off with a host flag that is not exactly "true"', async () => {
    asHost();
    process.env.AUTH_OAUTH_PROXY_HOST = "1";
    const { oauthProxyPlugins } = await load();
    assert.deepEqual(oauthProxyPlugins(), []);
  });

  describe("client-v2-preview-sign-in: A listed preview signs in", () => {
    for (const [label, origin] of [
      ["deployment URL", PREVIEW],
      ["listed branch alias", BRANCH],
    ]) {
      test(`signs in on a ${label}`, async (t) => {
        withGithub(t);
        const { preview, cookie, url } = await callbackFrom(origin);
        url.searchParams.set("code", "c");
        const back = await (await buildAuth()).handler(new Request(url));
        assert.equal(back.status, 302);
        const location = new URL(back.headers.get("location"));
        assert.equal(location.origin, origin);
        assert.ok(location.searchParams.get("profile"));

        const done = await preview.handler(
          new Request(location, { headers: { cookie: cookie ?? "" } })
        );
        assert.equal(done.status, 302);
        assert.match(done.headers.get("set-cookie"), /session_token=/);
      });
    }
  });

  // The redirect carries the user's GitHub token, sealed with a secret that
  // every preview holds
  describe("client-v2-preview-sign-in: A forged callback origin", () => {
    for (const [label, origin] of [
      ["another site", "https://evil.example"],
      ["a hostname no entry covers", OTHER],
      [
        "a team whose slug ends in ours",
        "https://solana-playground-pkjmoi7zg-evil-my-team.vercel.app",
      ],
    ]) {
      test(`hands no profile to ${label}`, async (t) => {
        withGithub(t);
        const { url } = await callbackFrom(origin);
        url.searchParams.set("code", "c");
        const res = await (await buildAuth()).handler(new Request(url));
        assert.equal(res.status, 403);
        assert.equal(res.headers.has("location"), false);
        assert.doesNotMatch(await res.text(), /profile=/);
      });
    }
  });

  // GitHub answers `error` with no code when the user declines
  test("redirects an error to the host's own page", async () => {
    const { url } = await callbackFrom("https://evil.example");
    url.searchParams.set("error", "access_denied");
    const res = await (await buildAuth()).handler(new Request(url));
    assert.equal(res.status, 302);
    assert.equal(new URL(res.headers.get("location")).origin, HOST);
  });

  test("sends no error to an unlisted hostname", async () => {
    const evil = "https://evil.example";
    const { url } = await callbackFrom(evil, `${evil}/error`);
    url.searchParams.set("error", "access_denied");
    const res = await (await buildAuth()).handler(new Request(url));
    assert.equal(res.status, 403);
    assert.equal(res.headers.has("location"), false);
  });

  // Nothing on the host opens a profile, so one never lands in its URLs
  test("hands no profile to the host itself", async (t) => {
    withGithub(t);
    const { url } = await callbackFrom(HOST);
    url.searchParams.set("code", "c");
    const res = await (await buildAuth()).handler(new Request(url));
    assert.equal(res.status, 403);
  });

  for (const [label, hosts] of [
    ["missing", undefined],
    ["with an entry another team can satisfy", "*-my-team.vercel.app"],
  ]) {
    test(`reports a host's preview hostnames ${label}`, async () => {
      asHost();
      if (hosts) process.env.AUTH_OAUTH_PROXY_PREVIEW_HOSTS = hosts;
      else delete process.env.AUTH_OAUTH_PROXY_PREVIEW_HOSTS;
      const { missingConfig } = await load();
      assert.ok(missingConfig().includes("AUTH_OAUTH_PROXY_PREVIEW_HOSTS"));
    });
  }

  // The flag decides the role, not the URL: a host handed a proxy URL by
  // mistake still never completes a payload (the build check refuses it too)
  test("drops the completion endpoints on a host whose URL names another origin", async () => {
    asHost();
    process.env.AUTH_OAUTH_PROXY_URL = OTHER;
    const { oauthProxyPlugins } = await load();
    const [plugin] = oauthProxyPlugins();
    assert.deepEqual(plugin.endpoints, {});
  });

  test("reports nothing missing on a complete host", async () => {
    asHost();
    const { missingConfig } = await load();
    assert.deepEqual(
      missingConfig().filter((name) => name.startsWith("AUTH_OAUTH_PROXY")),
      []
    );
  });

  test("reports a preview holding the secret without the URL", async () => {
    asPreview();
    delete process.env.AUTH_OAUTH_PROXY_URL;
    const { missingConfig } = await load();
    assert.ok(missingConfig().includes("AUTH_OAUTH_PROXY_URL"));
  });

  test("reports nothing missing on a preview with no proxy variable", async () => {
    asPreview();
    delete process.env.AUTH_OAUTH_PROXY_URL;
    delete process.env.AUTH_OAUTH_PROXY_SECRET;
    const { missingConfig } = await load();
    assert.deepEqual(
      missingConfig().filter((name) => name.startsWith("AUTH_OAUTH_PROXY")),
      []
    );
  });

  // The flag never makes a preview the host: it still completes, and its
  // build fails on the flag (scripts/check-auth-env.mjs)
  test("keeps the completion endpoint on a preview with the host flag", async () => {
    asPreview();
    process.env.AUTH_OAUTH_PROXY_HOST = "true";
    const { oauthProxyPlugins } = await load();
    const [plugin] = oauthProxyPlugins();
    assert.ok(plugin.endpoints.oAuthProxyCompletion);
  });

  test('reports a host flag that is not exactly "true"', async () => {
    asHost();
    process.env.AUTH_OAUTH_PROXY_HOST = "yes";
    const { missingConfig } = await load();
    assert.ok(missingConfig().includes("AUTH_OAUTH_PROXY_HOST"));
  });

  test("reports the host flag without its secret", async () => {
    asHost();
    delete process.env.AUTH_OAUTH_PROXY_SECRET;
    const { missingConfig } = await load();
    assert.ok(missingConfig().includes("AUTH_OAUTH_PROXY_SECRET"));
  });

  test("reports a proxy URL without its secret", async () => {
    asPreview();
    delete process.env.AUTH_OAUTH_PROXY_SECRET;
    const { missingConfig } = await load();
    assert.ok(missingConfig().includes("AUTH_OAUTH_PROXY_SECRET"));
  });

  test("reports a proxy URL that is not a URL", async () => {
    asPreview();
    process.env.AUTH_OAUTH_PROXY_URL = "solana-playground-teal.vercel.app";
    const { missingConfig } = await load();
    assert.ok(missingConfig().includes("AUTH_OAUTH_PROXY_URL"));
  });

  test(
    "sends a preview's GitHub callback to the host",
    { skip: needsDatabase },
    async () => {
      asPreview();
      const { getAuth } = await load();
      const res = await signIn(await getAuth(), PREVIEW);
      assert.equal(res.status, 200);

      const github = new URL((await res.json()).url);
      assert.equal(
        github.searchParams.get("redirect_uri"),
        `${HOST}/api/auth/callback/github`
      );
    }
  );

  // A single base URL made the other hostname answer INVALID_ORIGIN; the
  // session must also come back to the hostname the user is on, since a
  // cookie set on the other one would leave them signed out here
  for (const [label, origin] of [
    ["branch alias", BRANCH],
    ["deployment URL", PREVIEW],
  ]) {
    test(
      `signs in on a preview's ${label} and returns there`,
      { skip: needsDatabase },
      async () => {
        asPreview();
        const { getAuth } = await load();
        const res = await signIn(await getAuth(), origin);
        assert.equal(res.status, 200);
        assert.equal((await returnURL(res)).origin, origin);
      }
    );
  }

  for (const [label, origin, from] of [
    ["on a host that is not the preview's", OTHER, OTHER],
    ["from a page on another site", BRANCH, "https://evil.example"],
  ]) {
    test(`refuses sign-in ${label}`, { skip: needsDatabase }, async () => {
      asPreview();
      const { getAuth } = await load();
      const res = await signIn(await getAuth(), origin, from);
      assert.equal(res.status, 403);
    });
  }

  // Falls back to the deployment URL rather than throwing, which answered a
  // 500 on /api/auth and "try again" from every route that reads the session
  test(
    "reads no session on a host that is not the preview's",
    { skip: needsDatabase },
    async () => {
      asPreview();
      const { readSession } = await load();
      const host = new URL(OTHER).host;
      // A session cookie, or the read stops before the base URL is resolved
      const cookie = "better-auth.session_token=t";
      assert.deepEqual(await readSession({ headers: { host, cookie } }), {
        status: "signed-out",
      });
    }
  );

  // The control for the case below: the same request reaches the endpoint
  test(
    "routes the completion endpoint on a preview",
    { skip: needsDatabase },
    async () => {
      asPreview();
      const { getAuth } = await load();
      const res = await complete(await getAuth(), PREVIEW);
      assert.notEqual(res.status, 404);
    }
  );

  test(
    "404s the completion endpoint on the host",
    { skip: needsDatabase },
    async () => {
      asHost();
      const { getAuth } = await load();
      const res = await complete(await getAuth(), HOST);
      assert.equal(res.status, 404);
    }
  );
});
