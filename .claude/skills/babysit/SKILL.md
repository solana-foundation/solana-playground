---
name: babysit
description: >
  Watches the open PR of the current branch until nothing but a human review blocks the merge: no merge
  conflict, CI green as `client-v2/CLAUDE.md` "Before a PR" defines it, Greptile at 5/5 with no unresolved thread, and every item under
  the body's `## Checklist` ticked with evidence or struck as not applicable, except the two manual-test items,
  which are the author's. Fixes CI failures and Greptile
  findings with the user's approval for each commit and push; reports a conflict and stops. Covers PRs on
  solana-foundation/solana-playground and feature PRs on hoodieshq/solana-playground. One pass per run;
  `/loop /babysit` repeats passes until all four hold or the user is needed. Use for /babysit, "babysit the PR",
  "watch the PR until it is green", "keep the checklist true", "tick the PR checklist", "CI is red on my PR, fix it", and after every
  push, greploop run, or CI result on an open PR. Runs /sx:review-pr for the checklist's review item once the rest
  holds; a review with no PR to watch is /sx:review-pr itself.
argument-hint: "[pr-number | owner/repo#pr-number]"
---

# Babysit

A PR is done when all four hold:

- GitHub reports no merge conflict and nothing but a missing review blocks the merge: `mergeable` is
  `MERGEABLE`, `isDraft` is false, `reviewDecision` is not `CHANGES_REQUESTED`, and `mergeStateStatus` is
  `CLEAN`, `UNSTABLE`, or `HAS_HOOKS`, or `BLOCKED` where step 7 finds only the review missing. Check results are the second condition's. No `pull_request` workflow runs while a
  conflict exists, so green checks on a conflicted head say nothing about the merge.
- CI is green on the head commit, as the green rule in `client-v2/CLAUDE.md` "Before a PR" defines it. An empty
  check list is pending, not green.
- Greptile's score for the head commit is 5/5 and no review thread is unresolved. Greptile reviews only PRs into
  `master` (`greptile.json`) on the foundation repository (root `CLAUDE.md`, "This is a fork"); for any other PR
  this condition holds by default.
- No `- [ ]` item is left under `## Checklist` in the PR body on GitHub, not the local file, except the
  "Tested on production after the merge" item, which stays open until after the merge.

What "Before a PR" exempts from green, the Vercel preview included, does not count against the second condition. The
report lists it as expected, never as a failure to fix. A skip "Before a PR" does not exempt is never expected,
whatever the job's `if:` says.

## The PR template

The PR body is [`.github/pull_request_template.md`](../../../.github/pull_request_template.md) filled in by the
author. The skill works from that body and never from a structure of its own:

- The checklist is the template's `## Checklist`, item for item; the table in "5. Walk the checklist" says how
  to mark it. An item that does not apply is struck, as the template's comment says, never deleted: a struck
  item shows the reviewer it was considered, a deleted one does not.
- The filled sections are the author's statement of the PR's scope. Judge each item against them: what
  `## TLDR` and `## Blast radius` say the PR changes, what `## Not in this PR` says it leaves out, and what
  `## Evidence` already names.
- A section the author filled stays as written. The skill edits only checklist states and the lines it adds
  under `## Evidence`. A filled section that the head no longer matches (a bundle row that moved, a file
  added outside the stated blast radius) is reported, not rewritten.
- A body that does not follow the template (a section missing or renamed) is reported and the pass stops:
  ticking items against a different structure would hide the gap.

## Repository

PRs into `master` open on `solana-foundation/solana-playground` from `hoodieshq:<branch>`. Feature PRs into
`scope/<stage>` open on `hoodieshq/solana-playground` (root `CLAUDE.md`, "This is a fork"). `<repo>` is the
repository step 1 finds the PR on, or the one the argument names as `owner/repo#<n>`.

Every GitHub command names `<repo>` explicitly: `--repo <repo>` on `gh pr` and `gh run`, `repos/<repo>/...` in
`gh api`, and the same in each command `/greploop` runs. The local `gh` default and the `origin` remote point at
hoodieshq, so an implicit command reads the wrong repository for a foundation PR.

## Commits

Every commit this skill makes, for a CI fix or a Greptile fix, follows one rule:

- Stage only the paths the fix changed, by name: `git add -- <path>...`. Never `git add -A` or `git add .`: the
  checkout holds untracked files that must not reach the PR.
- Show `git diff --cached`, then ask before the commit and again before the push. A "no" to a commit, a push, or a
  rebase is a stop, and the report names the staged paths or the unpushed commits it leaves.
- After the yes to a push and before the push, reopen the ticks: run step 2 if this pass has not, write every
  `- [x]` item as `- [ ]`, and apply the body as step 6 says. When the body cannot be applied, stop without pushing.
  No evidence names the new head yet, and a pass that ends after the push must not leave ticks nobody checked.
- A commit counts as pushed only when `git push` exits 0 and `git rev-parse HEAD` differs from the `headRefOid`
  step 1 read: after a failed commit, a push of the old head also exits 0. Write its `push` line at once ("Stops and
  waits").
- When a push does not count, read `headRefOid` again, because the branch may have moved all the same:
  - It equals the local head: the push landed although the command failed. Treat the commit as pushed.
  - It equals the one step 1 read: the old ticks still hold. Put the previous body back in `<body-file>`, apply it as
    step 6 says, then stop. When that fails too, the `Stopped:` line names each item whose tick was lost.
  - Anything else: someone else moved the branch. Leave the ticks open, report the head, and stop.
- The message is one conventional-commit line with no trailer.
- Never force-push without `--force-with-lease`.

## Stops and waits

These terms hold for the whole skill:

- "Stop" means: skip the remaining steps, go to step 7, and report the reason on its `Stopped:` line. A stop is
  blocked on the user.
- "End the pass as pending" means: skip the remaining steps and go to step 7.
- A `gh` or `git` command that exits non-zero, or a failed read or write of the waits file, is an error: report its
  message and stop. The only exceptions are the exits a step gives another meaning.

A condition is pending only while it waits for something in this table. Any other unmet condition is blocked on
the user. `gh run view <run-id> --repo <repo> --json status,jobs` tells the first two rows apart by each job's
`status`.

| Waits for | Limit | `<wait>` |
| --- | --- | --- |
| A workflow run with a job `in_progress` | None here: the job's `timeout-minutes` ends it. | no line |
| A workflow run that is not `completed` and has no job `in_progress` | One hour | `queued <workflow file>` |
| A workflow run that does not exist yet for the head | One hour | `missing <workflow file>` |
| `mergeable` or `mergeStateStatus` of `UNKNOWN` | One hour | `unknown` |
| GitHub to show the commit this skill pushed last as `headRefOid` | One hour | `push <pushed SHA>` |
| Greptile's review of the head | One hour | `greptile` |

Two conditions take their state from others:

- A `BLOCKED` merge is pending while the workflow run or the Greptile review that holds it is.
- An open checklist item is pending while what it lacks waits for something in the table, or when the pass ended
  before step 5. Any other open item is blocked on the user.

The waits file, `.github/reviews/<slug>.babysit-waits.txt`, keeps the start of each wait that has a limit, because a
report in the conversation is lost when the context is compacted. `<slug>` is step 2's. Run
`mkdir -p .github/reviews` before the first write: the folder is ignored by git and may not exist. A missing file means
no wait has started. Each line is one wait, with `<wait>` spelled as the table says, so a later pass finds it:

```text
<headRefOid> <UTC time first found> <wait>
```

- `<headRefOid>` is the one step 1 read. For a `push` line that is the head before the push, not the pushed SHA.
- The hour starts at the time in the line, and later passes never change it. A wait past its limit is blocked on the
  user.
- Each pass deletes the lines of another head and of waits that ended, after step 1 looked for a `push` line.
- A pass that ends done or blocked on the user deletes the file, so the next `/babysit` starts every limit again.

## 1. Find the PR

Run in the branch the PR is open from. With `owner/repo#<n>`, use that PR. Otherwise look on the foundation
repository first, then on hoodieshq. With a bare number, run
`gh pr view <n> --repo <repo> --json number,state,headRefName,headRepositoryOwner` on each; "Could not resolve
to a PullRequest" is no match on that repository. Without an argument:

```sh
gh pr list --repo <repo> --head <branch> --state open --json number,state,headRefName,headRepositoryOwner
```

On both paths, a match is an open PR whose `headRepositoryOwner.login` is `hoodieshq` and whose `headRefName` is
the current branch: `--head` matches the branch name in any fork. More than one match, on one repository or on
both: report them and stop. No match on either: stop and say so. Any other `gh` error (an expired login) is
reported as an error, never as "no open PR".

```sh
gh pr view <n> --repo <repo> --json number,url,createdAt,headRefName,headRefOid,baseRefName,mergeable,isDraft,mergeStateStatus,reviewDecision,changedFiles,body
```

The local head must equal `headRefOid`. A different head means unpushed commits or a stale checkout: report
it and stop, since the checks would describe other code. When the waits file holds a `push` line with the local head's
SHA, GitHub has not read the push yet: end the pass as pending.

- `mergeable` of `CONFLICTING`: report it and stop.
- `isDraft` true: report that the draft blocks the merge, and walk the other conditions.
- `mergeStateStatus` of `BEHIND`: the branch needs a rebase onto its base, never a merge ("Before a PR"; a branch
  stacked on a squash-merged PR uses the `--onto` form described there). Run step 2 first. With a clean tracked tree
  (`git status --porcelain --untracked-files=no` prints nothing), fetch `<baseRefName>` from the remote of
  `<repo>`, not `origin` for a foundation PR, and ask before the rebase. With a dirty one, report the files and
  stop. On a conflict, run `git rebase --abort` and stop. After the rebase, the push follows "Commits".
- `mergeable` or `mergeStateStatus` of `UNKNOWN`: GitHub is still computing it. The condition is pending, and the
  pass continues.
- `mergeStateStatus` of `BLOCKED` with `CHANGES_REQUESTED`: blocked on the user, and the pass continues.
- `mergeStateStatus` of `BLOCKED` otherwise: look for unsigned commits when
  `gh api repos/<repo>/rules/branches/<baseRefName> --jq '.[].type'` prints `required_signatures`. The REST list of a
  PR's commits is capped, so the query is GraphQL:

  ```sh
  gh api graphql --paginate -F owner=<owner> -F repo=<name> -F number=<n> -f query='
  query($owner: String!, $repo: String!, $number: Int!, $endCursor: String) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        commits(first: 100, after: $endCursor) {
          pageInfo { hasNextPage endCursor }
          nodes { commit { oid signature { isValid } } }
        }
      }
    }
  }' --jq '.data.repository.pullRequest.commits.nodes[].commit | select(.signature.isValid | not) | .oid'
  ```

  Each printed commit needs a signature from the user: report them as blocked on the user, and continue the pass.
  Step 7 judges any other `BLOCKED` merge, after steps 3 and 4 had the chance to clear it.

## 2. Sync the body file

The body lives in an untracked `.github/*.pr.md` file; never `git add` it. Look for `.github/<slug>.pr.md` first,
where `<slug>` is the branch name with `/` replaced by `-`, then for a file whose `## TLDR` matches the remote
body's.

- File matches the remote body: continue.
- File differs from the remote body: the pass cannot tell a local edit from a remote one. Report each section
  that differs and stop; the user picks the version.
- No such file, and no other `.github/*.pr.md` exists: write the remote body into `.github/<slug>.pr.md` and say
  in the report that it was created.
- No such file, but other `.github/*.pr.md` files exist: list them and stop; the user names the file.

The file chosen here is `<body-file>` for the rest of the pass.

## 3. Checks

This step judges the workflows the green rule in "Before a PR" names. For each of their files, read the latest run
on the head, then its checks, those whose `link` holds the run's `databaseId`:

```sh
gh run list --repo <repo> --workflow <file> --commit <headRefOid> --event pull_request --limit 1 --json databaseId,status,conclusion
gh pr checks <n> --repo <repo> --json name,workflow,bucket,state,link,description
```

GitHub does not say which PR a run of a fork's branch belongs to, so another open PR with the same head could supply
these results. When this command prints any number but `<n>`, report those PRs and stop:

```sh
gh pr list --repo <repo> --state open --limit 1000 --json number,headRefOid --jq '.[] | select(.headRefOid == "<headRefOid>") | .number'
```

A check of an older run on the same head does not count: a run made while the PR was a draft leaves skipped checks
beside those of the run that replaced it. Any other check (Vercel, CodeQL, `Preview`) is listed as information, and
Greptile's belongs to step 4.

With `--json`, the state comes from `bucket` only: the command exits 0 even with a red check. Exit 1 with
"no checks reported" means no check has started on the head, which is not an error.

Judge each run by its `status` and `conclusion` as well as by its checks: a run between two jobs lists only passed
checks, and a run with a broken workflow file fails without creating any.

Work through the bullets in this order. A failure comes before a pending run, so it is not left unread while other
jobs run:

- A `completed` run whose `conclusion` is not `success` and that has no `fail` or `cancel` check: blocked on the user.
  Its workflow file may be broken, or the run may need an approval.
- `skipping`: a skip "Before a PR" exempts goes under `expected`. A job skipped because a job it needs failed or was
  cancelled has that job's state. Any other skip goes under `skipped` and is blocked on the user.
- `fail` or `cancel`: read the log of every such check before acting on one, and find each cause before touching code.
  - In a `completed` run, use `gh run view <run-id> --repo <repo> --log-failed`; the run id is in `link`.
  - In an unfinished run, that command refuses. The job id is the end of `link`, and the log is too long to print, so
    write it to a file and read its end:

    ```sh
    mkdir -p .github/reviews
    gh api --allow-escape-sequences repos/<repo>/actions/jobs/<job-id>/logs > .github/reviews/<slug>.<job-id>.log
    ```

  - A cancelled run has no failed-step log: read `gh run view <run-id> --repo <repo> --json jobs` for the job that
    stopped.
- A real failure: fix it locally, run the failing step's command from its workflow file, then commit and push as
  "Commits" says. The push starts every run again, so a flake beside it needs no rerun.
- A flake (network, runner, timeout with no code path involved), when no real failure is left: run
  `gh run rerun <run-id> --repo <repo> --failed`, only once the run is `completed` and only when
  `gh run view <run-id> --repo <repo> --json attempt` reports attempt 1. Until the run completes, the flake is
  pending with it. After the rerun, end the pass as pending. A failure on a later attempt is not a flake: with a cause
  in the code it is a real failure, and without one it is blocked on the user.
- A missing run in a repository whose workflows do not run on PRs never arrives. When the PR is more than an hour old
  and `gh run list --repo <repo> --event pull_request --limit 1 --json createdAt` prints no run or one older than the
  PR's `createdAt`, report that at once as blocked on the user.
- Any other run that is missing or not `completed`: in loop mode, end the pass as pending. Outside loop mode, run this
  with `run_in_background`, then read the runs and their checks again. `<files>` are the workflow files this step
  judges. `<minutes>` is 60, or the minutes left until the first limit in the waits file when that is less, with this
  step's own waits written there first. If a run is still missing or unfinished after it, its wait decides: blocked on
  the user past the limit, otherwise end the pass as pending:

  ```sh
  end=$(($(date +%s) + <minutes> * 60))
  while [ "$(date +%s)" -lt "$end" ]; do
    unfinished=0
    for file in <files>; do
      state=$(gh run list --repo <repo> --workflow "$file" --commit <headRefOid> --event pull_request --limit 1 \
        --json status --jq '.[0].status // "missing"') || exit 1
      [ "$state" = completed ] || unfinished=1
    done
    [ "$unfinished" = 0 ] && break
    sleep 60
  done
  ```

A push in this pass, from a CI fix, a rebase, or `/greploop`, makes every result read so far describe the old
head. After it, go back to step 1 and read everything again: the head, `mergeable`, and the checks of the new head.

## 4. Greptile

Skip this step unless the PR's base is `master` on the foundation repository.

Read the score and the unresolved threads as `/greploop` steps B and F do, trusting only its bot logins. A score
counts only when the commit link in its "Last reviewed commit" footer ends in `headRefOid`; the link text is the
commit title. No review of the head is pending, not a low score: Greptile reviews every push on its own, so wait
for that review instead of running `/greploop`. The unresolved threads still count: one started by a person is blocked
on the user, and one started by a Greptile bot login waits with the review. Then continue with step 5.

When Greptile has reviewed the head, and its score is below 5/5 or a thread is unresolved, run `/greploop` on the PR,
before the checklist walk, because its fixes move the head and invalidate evidence. Under `/babysit`, `/greploop` runs one
iteration, steps B to F, and never step A: Greptile has already reviewed this head, and it reviews the push of step
E on its own. These overrides apply:

- Step E follows "Commits" instead of its own commands.
- Step F's replies that link a commit run only after that commit is pushed.
- Replies and resolutions run without asking only on threads whose first comment is by a Greptile bot login.
  An unresolved thread started by a person is blocked on the user.
- Resolve each thread in a call of its own, only after the reply on it succeeded.
- A thread resolved without a commit (informational, or a false positive) goes on a `Resolved:` line of the report
  with its URL and the reason, so the user can reopen it.
- A score below 5/5 with nothing actionable left is blocked on the user; the report lists the remaining items.

When it pushed, restart from step 1 as step 3 says. When it did not, read the unresolved threads again: this step's
result is what that read returns, not what the resolutions were meant to do.

## 5. Walk the checklist

Read the filled template sections and the changed files first:

```sh
gh api repos/<repo>/pulls/<n>/files --paginate --jq '.[].filename'
```

GitHub computes that list against the PR's real base. A local `git diff` against `origin` would use hoodieshq's
`master`, not the foundation's. When the command fails, or the number of files differs from `changedFiles`
(the endpoint stops at 3000 files), report it and stop the pass: a short list would make items look not
applicable.

Each item under `## Checklist` ends in exactly one of three states. Never reword, reorder, add, or delete an item.

| State | Form | When |
| --- | --- | --- |
| Done | `- [x] Item` | Evidence exists for this head commit. |
| Not applicable | `- ~~[ ] Item~~` | The diff does not touch what the item governs (no file under `db/migrations` for the migration item, no moved component for the ids item), and no filled section claims it does. No reason appended. |
| Open | `- [ ] Item` | The work is running or not done. The report says what is left. |

An item's quoted section name, such as "Before a PR", points at that section of `client-v2/CLAUDE.md`, which
defines what counts as done. Evidence is a local command run on this head, a passing CI job that runs the same
command, or a report file. For an item no command proves, it is the PR's diff at this head, or the author's statement
in a filled section, such as who answered whether to close the change. A CI step that stands in for a local one counts: the "Bundle change report" in the
`client-v2 / build` log is evidence for the bundle item when no bundle comment is posted.

A local command counts only from a clean tracked tree: `git status --porcelain --untracked-files=no` prints
nothing. For each item the skill ticks, it writes one line under `## Evidence` naming the evidence and the head SHA
it ran at, in place of the line it wrote for that item before. Every pass re-verifies those ticks against `headRefOid`; one whose line names an older SHA is open
again. A tick the author set stands unless its own evidence line names an older SHA. A push by this skill reopens
every tick ("Commits"), and each item is then walked like any other. The `check` script item needs a local run,
recorded the same way.

Run every local command an open item needs to its end in this pass, before step 6. When it fails, the item stays open
and the report names the failure.

The `/sx:review-pr` item is this skill's to run when the `sx:review-pr` skill is available, and it runs last: a push
after the review leaves its evidence on an older head.

- Run it on `headRefOid` only when the conditions of steps 3 and 4 hold, every other item is ticked or struck, and the
  tracked tree is clean. Until then the item is open and waits for what is missing.
- "Before a PR" says which findings are fixed in the PR. A fix follows "Commits". Which important findings the PR needs
  is the user's call: list them and stop.
- With no critical finding open and no important one left to decide, tick the item. The line
  `sx:review-pr @ <sha>: <n> critical open` that "Before a PR" defines stays the author's to write, because it lets some
  PRs merge without a human approval.
- Without the `sx:review-pr` skill, strike the item.

The Greptile item takes step 4's result as its evidence: tick it when the score for `headRefOid` is 5/5 and no
review thread is unresolved. On a PR that step 4 skips, strike it.

The two manual-test items are the developer's, never the skill's: it neither ticks nor strikes them. "Tested by
hand before the merge" stays open until the author ticks it, and the report names it as left to the author. "Tested
on production after the merge" stays open and holds nothing: the report lists it as after the merge.

## 6. Apply the body

When the local file changed in this pass, read `headRefOid` and `body` again with `gh pr view`. When the head differs
from the one step 1 read, or the body from the one this pass read or applied last, someone changed the PR during the
pass: report it and stop without writing. Otherwise apply the file:

```sh
gh pr edit <n> --repo <repo> --body-file <body-file>
```

A non-zero exit is reported as "Body: edit failed", never as applied, and stops the pass.

When the file was not applied, for either reason, write the body GitHub holds back into `<body-file>`. Otherwise the
next pass stops in step 2 on a difference this skill made.

Invoking `/babysit` authorises this command, `gh run rerun --failed` on a first attempt (step 3), the
`/greploop` replies and resolutions step 4 allows, and the `/sx:review-pr` run step 5 allows. It also authorises
writing the waits file and the job logs under `.github/reviews/`, and deleting the waits file. Every rebase, commit,
and push still needs a yes.

## 7. Report and continue

A pass that neither stopped nor ended as pending reads the merge again, because steps 3 and 4 may have cleared what
held it:

```sh
gh pr view <n> --repo <repo> --json headRefOid,mergeable,isDraft,mergeStateStatus,reviewDecision,latestReviews
```

Judge the merge by this result. A `headRefOid` other than step 1's means someone pushed during the pass: that is a
stop. When the merge is `BLOCKED`, take the first entry that matches:

1. `reviewDecision` is `CHANGES_REQUESTED`, or a commit is unsigned: blocked on the user. When step 1 did not look for
   unsigned commits, because it read another state, look now as step 1 says.
2. The condition of step 3 or 4 does not hold: the merge has that condition's state.
3. The review is missing: `reviewDecision` is `REVIEW_REQUIRED`, or it is empty and fewer `latestReviews` are `APPROVED`
   than this command prints. GitHub leaves the decision empty on some PRs that still need an approval:

   ```sh
   gh api repos/<repo>/rules/branches/<baseRefName> --jq '[.[] | select(.type == "pull_request") | .parameters.required_approving_review_count] | max // 0'
   ```

4. Otherwise a rule this skill does not judge holds the merge: blocked on the user. The report names the parameters that
   are on in the branch's `pull_request` rule, such as `require_last_push_approval`.

Report in a few lines:

```text
PR #<n> on <repo> at <short-sha>
  Stopped:   <step or section>: <reason>
  Merge:     mergeable | conflicting | draft | behind | review required | changes requested | unsigned (<shas>) | blocked | unknown
  Checks:    <pass>/<total> pass, <pending> pending, <failed> failed (<names>), skipped (<names>); expected: <name> <state>
  Greptile:  <score>/5, <unresolved> unresolved | pending (no review of <short-sha>), <unresolved> unresolved | not reviewed (base is not foundation master)
  Resolved:  <thread url>: <why no commit was needed>
  Checklist: <ticked> ticked, <struck> struck, <open> open
  Open:      <item>: <what is left>
  Body:      applied | unchanged | created | edit failed
  Waiting:   <what> since <UTC time from the waits file; left out for a wait with no limit>
```

`Stopped:`, `Resolved:`, `Open:`, and `Waiting:` repeat once per entry and are left out when there is none. When
the pass ended early, on a stop or as pending, leave out the lines it did not read. A restart from step 1 keeps the
`Resolved:` entries gathered before it.

Then, in loop mode, the first entry that matches ends the pass:

1. Done (all four conditions in "Babysit" hold): end the loop.
2. Blocked on the user, as "Stops and waits" defines it, even while another condition is pending: end the loop and say
   what is needed.
3. Pending, within its limit: schedule the next pass, with `noop: true` when nothing changed. Pick the delay from the
   longest running job, not a fixed short interval, and no longer than what is left of the shortest limit.

How the loop ends and continues depends on how it was started:

- `/loop /babysit`: `ScheduleWakeup` schedules the next pass, and `ScheduleWakeup` with `stop: true` ends the loop.
- `/loop <interval> /babysit`: a cron job starts each pass, so entry 3 schedules nothing. End the loop by deleting that
  job: `CronList` shows its id and `CronDelete` cancels it.
