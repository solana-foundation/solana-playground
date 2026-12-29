# Proposal

## Why

A merge that fixes the build server fixes nothing for users until someone deploys a tag by hand and then runs
**Server: release** by hand. The postmortem of the December 2026 outage (HOO-3097) names this as a cause, and its action
10 asks for releases and rollbacks from CI (HOO-3232).

## What Changes

- A push to `master` that changes `server/` deploys a version named after its commit, checks it, and sends it all
  traffic. Users get a server fix without a manual step.
- The check runs before traffic moves, on the version's own URL: a build without an API key is refused, and a build of
  the Anchor template gives a program the clusters accept. A version that fails is stopped, and traffic stays where it
  was.
- A version deployed without API keys is not released by CI, because its build routes would be open.
- A release that a newer server change on `master` has overtaken moves nothing.
- After such a release, the versions of earlier merges are stopped, except the one that was live before.
- **Server: release** can be called by another workflow, and its waiting runs queue instead of replacing each other.
- After such a release, CI tags the commit `server-<version>`, so git lists what went live.
- A tagged commit, and a **Server: deploy** run by hand, still park a version. The manual run fails when `server/` has
  changed since the tag it takes the version's name from.
- Telemetry: no event changes.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `server-release`: the release after a merge, its checks, and which deploys stay parked.

## Impact

- Code: `.github/workflows/cicd.yml`, `.github/workflows/server-release.yml`, `client-v2/scripts/lib/release/`.
- GCP: the deploy account must read the API keys' secret, and move traffic, which releases by hand already need.
- Cost: the version that was live before keeps an instance of its own running, to roll back to.
- Out of scope: stopping a version made by hand, and deleting any (#293 adds the delete); a deploy to a cluster, which
  HOO-3234 checks after a release; alerts to Slack (HOO-3226).
