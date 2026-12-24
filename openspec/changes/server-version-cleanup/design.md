# Design

## Context

GitHub Actions is the maintainers' only way to App Engine. `resolve-target.mjs` already reads the version list for
**Server: release**, with tests.

## Decisions

**A workflow of its own, not an input of Server: release.** An empty input there means "roll back"; a delete option
beside it would put two unrelated destructive actions behind one form.

**The deploy lists and does not delete.** `v1-1-4` was gone when the versions were listed after its deploy failed. A
deploy can also run again on an existing tag, where the version it leaves may be a good one.

**Any traffic refuses the delete.** The check is `traffic_split` other than 0, not "holds all traffic", so a version
with a small share of a split is safe. A list in which no version has traffic refuses every delete, since it does
not say which version is live.

**One concurrency group with Server: release, and `queue: max` in both.** A rollback between the check and the delete
could make the named version the last one to roll back to, and App Engine would not refuse it, since it still has no
traffic. By default GitHub keeps one waiting run per group, so a delete could replace a waiting rollback; `queue: max`
keeps up to 100. App Engine's own refusal covers traffic moved in the console.

**The last version to roll back to stays, not the next one.** Refusing whichever version an empty-input rollback would
choose would keep a broken one there for good, and removing those is what the workflow is for. The list does not say
which versions were ever live, so keeping the right one is still the maintainer's choice.

**The job runs in the `playground-server` environment.** The branch check in the workflow only fails early: a branch can
edit its own copy. The environment limits the job to `master` once #201's settings protect it and hold the GCP secrets;
until then GitHub creates it unprotected and the job reads the repository secrets.

**The list tolerates incomplete records, the choice does not.** A half-made version is what the reader of the list
looks for, so a missing field shows as `?`. Choosing a version to delete still refuses a list it cannot fully read.

## Risks

- A rollback waits for a running delete, and every waiting run now runs: two waiting empty-input rollbacks go back two
  versions, where the newer used to replace the older. Cancel a waiting run that is no longer wanted.
- Until #201's settings are in place, a workflow on any branch can sign in with `GCP_KEY`, so granting
  `appengine.versions.delete` before then gives every branch the delete.
