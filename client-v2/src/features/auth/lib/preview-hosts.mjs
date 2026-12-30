// The hostnames the staging sign-in host may hand a GitHub profile to
// (`AUTH_OAUTH_PROXY_PREVIEW_HOSTS`): comma-separated, each entry one of
//
// - a hostname in full, such as a long-lived branch's alias;
// - `<project>-*-<team>.vercel.app`, where `*` is the nine characters of a
//   deployment hash and nothing else. Not a branch alias: the team
//   `x-<team>` gets `<project>-git-<branch>-x-<team>.vercel.app`. It rules
//   out the URLs Vercel generates for other teams, not a project somebody
//   names to fit it;
// - `*.<domain>`, one label under a domain, which must be the previews'
//   owner's: nothing here can check that.
//
// Any other entry is invalid and matches nothing: Vercel generates names for
// other teams that `*.vercel.app` and `*-<team>.vercel.app` would match.
//
// No imports: `scripts/check-auth-env.mjs` loads it before the build.

const LABEL = /^[a-z0-9-]+$/;
const DEPLOYMENT_HASH = /^[a-z0-9]{9}$/;
const PROJECT = /^[a-z0-9][a-z0-9-]*-$/;
const TEAM = /^-[a-z0-9][a-z0-9-]*\.vercel\.app$/;

const isHostname = (text) => {
  const labels = text.split(".");
  return labels.length > 1 && labels.every((label) => LABEL.test(label));
};

/** What `*` stands for between `before` and `after`; `undefined` where it may not be */
const wildcardOf = (before, after) => {
  if (PROJECT.test(before) && TEAM.test(after)) {
    // `<project>-git-*-<team>` would make `*` a nine-letter branch
    return before.endsWith("-git-") ? undefined : DEPLOYMENT_HASH;
  }
  const isOwnedDomain =
    before === "" && after.startsWith(".") && isHostname(after.slice(1));
  return isOwnedDomain && after !== ".vercel.app" ? LABEL : undefined;
};

/** @returns {((hostname: string) => boolean) | undefined} `undefined` for an invalid entry */
const matchHostnameWith = (entry) => {
  if (isHostname(entry)) return (hostname) => hostname === entry;

  const [before, after, ...rest] = entry.split("*");
  if (after === undefined || rest.length) return undefined;
  const wildcard = wildcardOf(before, after);
  if (!wildcard) return undefined;
  return (hostname) =>
    hostname.startsWith(before) &&
    hostname.endsWith(after) &&
    wildcard.test(hostname.slice(before.length, -after.length));
};

const entriesOf = (hosts) =>
  hosts
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

/**
 * The entries that match nothing because they are not one of the three forms
 *
 * @param {string} hosts
 * @returns {string[]}
 */
export const invalidPreviewHosts = (hosts) =>
  entriesOf(hosts).filter((entry) => !matchHostnameWith(entry));

/**
 * Whether the list holds an entry, and only entries of the three forms
 *
 * @param {string | undefined} hosts
 */
export const isPreviewHostsValid = (hosts) =>
  hosts !== undefined &&
  entriesOf(hosts).length > 0 &&
  invalidPreviewHosts(hosts).length === 0;

/**
 * A test of whether a URL is on one of the listed hostnames, over https on its
 * default port
 *
 * @param {string} hosts
 * @returns {(url: string) => boolean}
 */
export const matchPreviewURLWith = (hosts) => {
  const matchers = entriesOf(hosts).map(matchHostnameWith).filter(Boolean);
  return (url) => {
    if (!URL.canParse(url)) return false;
    const { protocol, port, hostname } = new URL(url);
    return (
      protocol === "https:" &&
      port === "" &&
      matchers.some((matches) => matches(hostname))
    );
  };
};
