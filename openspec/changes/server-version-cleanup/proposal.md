# Proposal

## Why

The deploy of `v1.1.4` failed its health check, and nothing in GitHub said whether App Engine had kept the failed
version. Finding out took a **Server: release** run with a made-up version name. The list it printed held old
versions as well (`loadtest`, two `manual-f64aaff4` ones), which only someone with GCP access can delete. A version
that is still serving keeps its VMs running, and an empty-input rollback can choose it.

## What Changes

- A failed **Server: deploy** run lists every version with its traffic, status and creation time.
- A new manual workflow, **Server: delete version**, shows the same list and deletes a version named by its tag or
  label. It refuses a version that receives any traffic, and the last one to roll back to.
- Telemetry: no slice under `features/` or `widgets/` changes, so no event is added, renamed or removed.

User-visible consequence: none in the app.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `server-release`: listing versions, and deleting one that has no traffic.

## Impact

- **Code:** `.github/workflows/cicd.yml`, a new `.github/workflows/server-delete-version.yml`,
  `client-v2/scripts/lib/release/resolve-target.mjs`, `docs/server-release.md`, the production runbook.
- **GCP:** the deploy account needs `appengine.versions.delete`; runbook step 10 says how to check it. Grant it
  only after #201's environment settings are in place.
- **Out of scope:** deleting a failed version automatically, deleting several versions in one run, the rollback's
  choice of version, and the Landlock check that stopped `v1.1.4`.
