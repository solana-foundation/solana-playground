import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./check-auth-env.mjs", import.meta.url));

/** The check run under exactly `env`, nothing inherited */
const run = (env) =>
  spawnSync(process.execPath, [script], { env, encoding: "utf8" });

const PROXY_SECRET = "proxy-secret-value-1";
const STAGING = "https://playground-signin.vercel.app";
const PREVIEW_HOSTS = "solana-playground-*-my-team.vercel.app";

// Each case's environment is written out in full: client-v2/AGENTS.md, "Tests:
// no spread for creating new shapes"

test("client-v2-preview-sign-in: Production without proxy variables", () => {
  const res = run({ VERCEL_ENV: "production", AUTH_SECRET: "prod-secret" });
  assert.equal(res.status, 0);
});

test("client-v2-preview-sign-in: Production with a proxy variable", () => {
  const res = run({
    VERCEL_ENV: "production",
    AUTH_SECRET: "prod-secret",
    AUTH_OAUTH_PROXY_SECRET: PROXY_SECRET,
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /AUTH_OAUTH_PROXY_SECRET/);
  assert.doesNotMatch(res.stderr, new RegExp(PROXY_SECRET));
});

test("fails production holding a proxy URL", () => {
  const res = run({
    VERCEL_ENV: "production",
    AUTH_SECRET: "prod-secret",
    AUTH_OAUTH_PROXY_URL: STAGING,
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /AUTH_OAUTH_PROXY_URL/);
});

test("passes the staging host: flag and secret, no URL", () => {
  const res = run({
    VERCEL_ENV: "production",
    AUTH_SECRET: "staging-secret",
    AUTH_BASE_URL: STAGING,
    AUTH_OAUTH_PROXY_HOST: "true",
    AUTH_OAUTH_PROXY_PREVIEW_HOSTS: PREVIEW_HOSTS,
    DISALLOW_ROBOTS: "true",
    AUTH_OAUTH_PROXY_SECRET: PROXY_SECRET,
  });
  assert.equal(res.status, 0);
});

// The public site must stay crawlable, so it can never carry the setting the
// host needs: production given the host's variables still fails
test("client-v2-preview-sign-in: Production given the host's variables", () => {
  const res = run({
    VERCEL_ENV: "production",
    AUTH_SECRET: "prod-secret",
    AUTH_BASE_URL: "https://playground.solana.com",
    AUTH_OAUTH_PROXY_HOST: "true",
    AUTH_OAUTH_PROXY_PREVIEW_HOSTS: PREVIEW_HOSTS,
    AUTH_OAUTH_PROXY_SECRET: PROXY_SECRET,
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /DISALLOW_ROBOTS/);
});

test("fails the host without its previews' hostnames", () => {
  const res = run({
    VERCEL_ENV: "production",
    AUTH_SECRET: "staging-secret",
    AUTH_BASE_URL: STAGING,
    AUTH_OAUTH_PROXY_HOST: "true",
    AUTH_OAUTH_PROXY_SECRET: PROXY_SECRET,
    DISALLOW_ROBOTS: "true",
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /without AUTH_OAUTH_PROXY_PREVIEW_HOSTS/);
});

test("fails the host whose list of preview hostnames has no entry", () => {
  const res = run({
    VERCEL_ENV: "production",
    AUTH_SECRET: "staging-secret",
    AUTH_BASE_URL: STAGING,
    AUTH_OAUTH_PROXY_HOST: "true",
    AUTH_OAUTH_PROXY_PREVIEW_HOSTS: " , ",
    AUTH_OAUTH_PROXY_SECRET: PROXY_SECRET,
    DISALLOW_ROBOTS: "true",
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /without AUTH_OAUTH_PROXY_PREVIEW_HOSTS/);
});

test("fails the host whose preview hostnames another team can satisfy", () => {
  const res = run({
    VERCEL_ENV: "production",
    AUTH_SECRET: "staging-secret",
    AUTH_BASE_URL: STAGING,
    AUTH_OAUTH_PROXY_HOST: "true",
    AUTH_OAUTH_PROXY_PREVIEW_HOSTS: `${PREVIEW_HOSTS},*-my-team.vercel.app`,
    AUTH_OAUTH_PROXY_SECRET: PROXY_SECRET,
    DISALLOW_ROBOTS: "true",
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /entry 2 of AUTH_OAUTH_PROXY_PREVIEW_HOSTS/);
});

test("fails production holding the preview hostnames", () => {
  const res = run({
    VERCEL_ENV: "production",
    AUTH_SECRET: "prod-secret",
    AUTH_OAUTH_PROXY_PREVIEW_HOSTS: PREVIEW_HOSTS,
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /AUTH_OAUTH_PROXY_PREVIEW_HOSTS/);
});

test("fails the host without AUTH_BASE_URL", () => {
  const res = run({
    VERCEL_ENV: "production",
    AUTH_SECRET: "staging-secret",
    AUTH_OAUTH_PROXY_HOST: "true",
    AUTH_OAUTH_PROXY_PREVIEW_HOSTS: PREVIEW_HOSTS,
    DISALLOW_ROBOTS: "true",
    AUTH_OAUTH_PROXY_SECRET: PROXY_SECRET,
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /AUTH_BASE_URL/);
});

test("fails the host holding a proxy URL", () => {
  const res = run({
    VERCEL_ENV: "production",
    AUTH_SECRET: "staging-secret",
    AUTH_OAUTH_PROXY_HOST: "true",
    AUTH_OAUTH_PROXY_PREVIEW_HOSTS: PREVIEW_HOSTS,
    DISALLOW_ROBOTS: "true",
    AUTH_OAUTH_PROXY_SECRET: PROXY_SECRET,
    AUTH_OAUTH_PROXY_URL: STAGING,
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /AUTH_OAUTH_PROXY_URL/);
});

test("fails the host flag without the secret", () => {
  const res = run({
    VERCEL_ENV: "production",
    AUTH_SECRET: "staging-secret",
    AUTH_OAUTH_PROXY_HOST: "true",
    AUTH_OAUTH_PROXY_PREVIEW_HOSTS: PREVIEW_HOSTS,
    DISALLOW_ROBOTS: "true",
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /AUTH_OAUTH_PROXY_SECRET/);
});

test("fails a host flag that is not exactly true", () => {
  const res = run({
    VERCEL_ENV: "production",
    AUTH_SECRET: "prod-secret",
    AUTH_OAUTH_PROXY_HOST: "yes",
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /AUTH_OAUTH_PROXY_HOST/);
});

test("passes a preview proxying to the staging host", () => {
  const res = run({
    VERCEL_ENV: "preview",
    AUTH_SECRET: "preview-secret",
    AUTH_OAUTH_PROXY_URL: STAGING,
    AUTH_OAUTH_PROXY_SECRET: PROXY_SECRET,
  });
  assert.equal(res.status, 0);
});

test("fails a preview carrying the host flag", () => {
  const res = run({
    VERCEL_ENV: "preview",
    AUTH_SECRET: "preview-secret",
    AUTH_OAUTH_PROXY_URL: STAGING,
    AUTH_OAUTH_PROXY_SECRET: PROXY_SECRET,
    AUTH_OAUTH_PROXY_HOST: "true",
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /AUTH_OAUTH_PROXY_HOST/);
});

// Without the URL the preview sends GitHub its own callback, which the
// staging app's OAuth app rejects with nothing said here
test("fails a preview holding the secret without the URL", () => {
  const res = run({
    VERCEL_ENV: "preview",
    AUTH_SECRET: "preview-secret",
    AUTH_OAUTH_PROXY_SECRET: PROXY_SECRET,
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /AUTH_OAUTH_PROXY_URL/);
});

test("fails a preview holding the URL without the secret", () => {
  const res = run({
    VERCEL_ENV: "preview",
    AUTH_SECRET: "preview-secret",
    AUTH_OAUTH_PROXY_URL: STAGING,
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /without AUTH_OAUTH_PROXY_SECRET/);
});

test("fails a preview whose AUTH_SECRET is the proxy secret", () => {
  const res = run({
    VERCEL_ENV: "preview",
    AUTH_SECRET: PROXY_SECRET,
    AUTH_OAUTH_PROXY_URL: STAGING,
    AUTH_OAUTH_PROXY_SECRET: PROXY_SECRET,
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /AUTH_SECRET/);
  assert.doesNotMatch(res.stderr, new RegExp(PROXY_SECRET));
});

test("fails the host whose AUTH_SECRET is the proxy secret", () => {
  const res = run({
    VERCEL_ENV: "production",
    AUTH_SECRET: PROXY_SECRET,
    AUTH_OAUTH_PROXY_HOST: "true",
    AUTH_OAUTH_PROXY_PREVIEW_HOSTS: PREVIEW_HOSTS,
    DISALLOW_ROBOTS: "true",
    AUTH_OAUTH_PROXY_SECRET: PROXY_SECRET,
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /AUTH_SECRET/);
  assert.doesNotMatch(res.stderr, new RegExp(PROXY_SECRET));
});

// Vercel's build machine sets CI. A local `vercel pull` does not, and delivers
// a Sensitive variable as "": there "" means held, on Vercel it means unset.

test("passes a local host build whose Sensitive secret was pulled as empty", () => {
  const res = run({
    VERCEL_ENV: "production",
    AUTH_SECRET: "",
    AUTH_BASE_URL: STAGING,
    AUTH_OAUTH_PROXY_HOST: "true",
    AUTH_OAUTH_PROXY_PREVIEW_HOSTS: PREVIEW_HOSTS,
    DISALLOW_ROBOTS: "true",
    AUTH_OAUTH_PROXY_SECRET: "",
  });
  assert.equal(res.status, 0);
});

test("fails a hosted host build whose proxy secret is empty", () => {
  const res = run({
    CI: "1",
    VERCEL_ENV: "production",
    AUTH_SECRET: "staging-secret",
    AUTH_BASE_URL: STAGING,
    AUTH_OAUTH_PROXY_HOST: "true",
    AUTH_OAUTH_PROXY_PREVIEW_HOSTS: PREVIEW_HOSTS,
    DISALLOW_ROBOTS: "true",
    AUTH_OAUTH_PROXY_SECRET: "",
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /without AUTH_OAUTH_PROXY_SECRET/);
});

test("fails a local production build that pulled a Sensitive proxy secret", () => {
  const res = run({
    VERCEL_ENV: "production",
    AUTH_SECRET: "",
    AUTH_OAUTH_PROXY_SECRET: "",
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /AUTH_OAUTH_PROXY_SECRET set on a deployment/);
});

test("passes a hosted production build whose proxy secret is empty", () => {
  const res = run({
    CI: "1",
    VERCEL_ENV: "production",
    AUTH_SECRET: "prod-secret",
    AUTH_OAUTH_PROXY_SECRET: "",
  });
  assert.equal(res.status, 0);
});
