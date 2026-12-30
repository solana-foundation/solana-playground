# Design

## Context

`cicd.yml` parks a version, and `server-release.yml` moves traffic, with checks before and after the move. Both work and
both are started by hand. Every successful deploy so far was a dispatch, since tags are pushed after the merge.

## Decisions

- **`cicd.yml` calls `server-release.yml`.** The traffic move, its target checks and its read-back stay in one place,
  and whatever follows a release by hand follows this one too. A second copy of the steps would drift.
- **The version is named after the commit, never a tag.** A merge has no tag yet. A deploy under an existing name
  replaces that version in place, live or not, before any check; the commit and the run attempt make the name new.
- **The health check builds a program.** App Engine already waits until the instance answers. In HOO-3097 the server
  answered and built, and every cluster refused what it built, so the check reads the program's sBPF version too. It
  deploys to no cluster: that needs a funded wallet, and a cluster's outage must not hold back a server fix.
- **No keys, no release.** `docs/server-release.md` forbids releasing a version without API keys. The version stays
  parked, so a person can still decide to release it by hand.
- **An unhealthy version is stopped.** An empty-input rollback picks the newest serving version older than the live one,
  so after the next release it would pick the unhealthy one. A stopped version is never picked.
- **A guard against older code, inside the release's concurrency group.** Deploys queue, but GitHub does not guarantee
  their order, and an old run can be run again. The release compares its commit's `server/` with that of `master`, and
  moves nothing when they differ. It compares content, so a change that was reverted does not block a release.
- **One version is kept to roll back to.** It covers a fault found after the release. A fault the kept version has too
  needs a fix, not an older version. The cleanup knows its own versions by their label, and stops them instead of
  deleting them, since a delete cannot be undone.
- **A manual deploy compares the tag's server with the one it builds.** It builds `master` under the latest tag's name,
  and replaces the version that has the name. Merges need no tag, so the latest tag falls behind sooner. Requiring the
  tag on the exact commit would also refuse a deploy after a client-only merge.
- **CI tags a released merge, in a job of its own.** Only that job can write to the repository. A rollback needs no tag,
  so a failure to tag is a warning.

## Risks

- A merge now changes production. The check covers one template on one instance; a fault it misses reaches users, and a
  rollback is one **Server: release** run with an empty input.
- A rollback lasts until the next merge that changes `server/`. The bad change has to be reverted on `master` too.
- Until the deploy account can read the keys' secret, every server merge ends in a red run with its version parked.
