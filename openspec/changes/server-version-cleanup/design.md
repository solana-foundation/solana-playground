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

**One concurrency group with Server: release.** No release can give a version traffic between the check and the
delete. Traffic moved in the console can, and App Engine's own refusal covers that.

**The list tolerates incomplete records, the choice does not.** A half-made version is what the reader of the list
looks for, so a missing field shows as `?`. Choosing a version to delete still refuses a list it cannot fully read.

## Risks

- GitHub keeps one waiting run per group: a newer delete or release replaces a waiting one. The replaced run shows as
  cancelled.
