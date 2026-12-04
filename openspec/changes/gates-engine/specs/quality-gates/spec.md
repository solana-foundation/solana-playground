# Spec Delta

## ADDED Requirements

### Requirement: Bindings in the configuration name how a gate is settled

The `bindings` of `quality.config.json` SHALL tie a gate to the finding kinds of one check, or to one ESLint rule.
A binding SHALL hold a non-empty gate id and exactly one of a check name with distinct kinds and a non-empty rule id.
Its `partly`, when present, SHALL be a boolean. A binding marked `partly` SHALL settle part of its gate. A gate no
binding settles in full SHALL be left to judgement. Each check SHALL export `KINDS`, the finding kinds it reports.
`yarn gates:check` SHALL exit with an error on a binding of any other shape. It SHALL exit with an error on a binding
that names no gate file. It SHALL exit with an error on a gate two bindings settle in full. It SHALL exit with an
error on a gate of weight 1.0 that no binding settles in full. It SHALL exit with an error on a finding kind that a
check exports or returns and no binding names, and on a kind of one check that two bindings name. It SHALL exit with
an error on a kind a binding names that its check does not export.

#### Scenario: A binding that names no gate

- **WHEN** `yarn gates:check` runs over a binding whose gate file does not exist
- **THEN** exits with an error, naming the gate id

#### Scenario: A gate bound in full twice

- **WHEN** two bindings without `partly` name one gate
- **THEN** exits with an error, naming the gate

#### Scenario: A 1.0 gate nothing binds

- **WHEN** `yarn gates:check` runs over a gate of weight 1.0 that only a `partly` binding names
- **THEN** exits with an error, naming the gate

#### Scenario: A finding kind with no binding

- **WHEN** a check returns a finding of a kind no binding names
- **THEN** exits with an error, naming the check and the kind

#### Scenario: A finding kind bound to two gates

- **WHEN** two bindings name one kind of one check
- **THEN** exits with an error, naming the kind and both gates

#### Scenario: A bound kind the check does not export

- **WHEN** a binding names a kind its check does not export
- **THEN** exits with an error, naming the check and the kind

#### Scenario: An exported kind nothing binds

- **WHEN** a check exports a kind no binding names
- **THEN** exits with an error, naming the check and the kind

### Requirement: Every gate file passes the gates linter

`yarn gates:check` SHALL run the gates linter over `.agents/gates/`. It SHALL exit with an error on each file the
linter rejects, a stale `INDEX.md` included, naming the file and the error.

#### Scenario: A gate file the linter rejects

- **WHEN** `yarn gates:check` runs over a gate file whose weight is off the scale
- **THEN** exits with an error, naming the gate

### Requirement: A run executes each check once

`yarn gates:check` SHALL run each check a binding names once, however many gates it settles. With `--base <ref>`, it
SHALL pass the merge base of `<ref>` and `HEAD` to the check. Each finding SHALL name its kind, a stable key, and where it is. Where it is
SHALL carry any detail the gate's fix lacks, such as a count and its limit. The run SHALL report a finding under the
gate its kind is bound to. The run SHALL exit with an error on a finding the exclude list does not name when the
finding's gate weighs 0.6 or more. The run SHALL read a gate's weight as the gates linter reads it, quoted or bare.

#### Scenario: Two gates settled by one check

- **WHEN** two gates are bound to kinds of one check
- **THEN** runs the check once and reports each finding under its own gate

#### Scenario: A finding the list lacks

- **WHEN** a check returns a finding of a gate of weight 0.6 that has no line in the exclude list
- **THEN** exits with an error, printing the finding's place under its gate

#### Scenario: A quoted weight

- **WHEN** a check returns an unlisted finding of a gate whose weight is written `'0.8'`
- **THEN** exits with an error

### Requirement: A light gate's finding warns

`yarn gates:check` SHALL print an unlisted finding with a key of a gate that weighs less than 0.6 as a warning and
SHALL NOT fail on it. A finding without a key SHALL fail the run whatever its gate weighs. The list's own errors and
the bindings' errors SHALL fail the run whatever the gate weighs.

#### Scenario: A finding of a 0.4 gate

- **WHEN** a check returns a finding of a gate of weight 0.4 that has no line in the exclude list
- **THEN** prints the finding as a warning under its gate and exits without an error

#### Scenario: A stale line of a 0.4 gate

- **WHEN** a line of the exclude list names a finding of a gate of weight 0.4 that no check returns
- **THEN** exits with an error, naming the line

### Requirement: An ESLint binding names a rule the lint turns on

`yarn gates:check` SHALL exit with an error on an ESLint binding, `partly` or not, when the lint configuration turns
its rule on, at `warn` or `error`, for none of the files `yarn lint` lints. It SHALL read the configuration and lint
nothing.

#### Scenario: A rule the configuration turns on

- **WHEN** a gate is bound to an ESLint rule that is `error` for one linted file
- **THEN** prints the gate as settled by `yarn lint` with the rule id

#### Scenario: A rule nothing turns on

- **WHEN** a gate is bound to an ESLint rule that is off, or absent, for every linted file
- **THEN** exits with an error, naming the gate and the rule

### Requirement: Gates settled elsewhere are listed, not run

`yarn gates:check` SHALL print a gate bound in full to an ESLint rule as settled by `yarn lint` with the rule id. It
SHALL print a gate no binding settles in full as left to `gates-review`, followed by each `partly` binding. It SHALL
run nothing for either.

#### Scenario: An ESLint gate

- **WHEN** `yarn gates:check` runs over a gate bound to an ESLint rule
- **THEN** prints the gate as settled by `yarn lint` with the rule id, and runs no lint

#### Scenario: A gate nothing binds

- **WHEN** `yarn gates:check` runs over a gate that no binding names
- **THEN** prints the gate as left to `gates-review`, and runs no check

#### Scenario: A rule that settles part of a gate

- **WHEN** a gate's only binding is an ESLint rule marked `partly`
- **THEN** prints the gate as left to `gates-review`, partly settled by `yarn lint` with the rule id

### Requirement: One exclude list holds the findings the code has

A committed list, `.claude/skills/quality-gates/excluded.txt`, SHALL name listed findings as `<gate id>: <key>`, one
per line, `#` starting a comment line. `yarn gates:check` SHALL exit with an error on a line that names no current
finding, on a line written twice, on a line without `: `, and on a finding without a key. `--update-excluded` SHALL
rewrite the list from the current findings, sorted, under a header comment. While a finding kind has no binding or a
binding has an error, `--update-excluded` SHALL leave the list unchanged, print the errors, and exit with an error.

#### Scenario: A stale line

- **WHEN** a line names a finding no check returns
- **THEN** exits with an error, naming the line to remove

#### Scenario: A duplicate line

- **WHEN** the list holds one line twice
- **THEN** exits with an error, naming the line

#### Scenario: A finding no line can hold

- **WHEN** a check returns a finding without a key
- **THEN** exits with an error whatever the list holds

#### Scenario: Rewriting the list

- **WHEN** `yarn gates:check --update-excluded` runs
- **THEN** writes every current finding with a key to the list, sorted, under a header comment

#### Scenario: Rewriting the list over an unbound kind

- **WHEN** `yarn gates:check --update-excluded` runs while a check returns a finding of a kind no binding names
- **THEN** exits with an error naming the check and the kind
- **AND** leaves the list unchanged

### Requirement: The exclude list only shrinks

With `--base <ref>`, `yarn gates:check` SHALL compare the list with its copy at the merge base of `<ref>` and `HEAD`.
It SHALL exit with an error on a line whose finding's kind and key that copy lacks. A line is exempt when the merge
base does not compare its finding's kind, or when the kind's check accepts the line as new. The merge base compares a
kind that its `quality.config.json`, read with `git show`, binds to a check. A line of its copy holds each kind its
bindings give the line's gate there. Until `master` holds the configuration, a merge base without it compares the
kinds the head binds to a gate that its map, `.claude/skills/quality-gates/settled-by.json`, settles by a check. Until
the reader of the old lists is removed, the merge base also compares the kind whose old list it holds, one key per
line.

#### Scenario: A line the base branch removed after the head branched

- **GIVEN** a base branch that removed a line of the list after the head branched from it
- **WHEN** `yarn gates:check --base <ref>` runs over a head that still lists the line
- **THEN** passes the comparison

#### Scenario: A kind re-bound to a gate the base does not compare

- **GIVEN** a base branch whose configuration binds a check's kind to one gate
- **WHEN** `yarn gates:check --base <ref>` runs over a new line for that kind, bound to another gate
- **THEN** exits with an error, naming the line

#### Scenario: A line the base list lacks

- **GIVEN** a base branch whose list lacks a line the head's list has, for a gate its configuration binds to a check
- **WHEN** `yarn gates:check --base <ref>` runs
- **THEN** exits with an error, naming the line

#### Scenario: The pull request that adds a scripted gate

- **GIVEN** a base branch whose configuration binds none of the kinds of a gate and that holds no old list of it
- **WHEN** `yarn gates:check --base <ref>` runs over lines for that gate
- **THEN** passes the comparison

#### Scenario: A base branch with only the map

- **GIVEN** a base branch with no configuration, whose map settles a gate by a check and whose list lacks a line of
  that gate
- **WHEN** `yarn gates:check --base <ref>` runs
- **THEN** exits with an error, naming the line

#### Scenario: A base branch with only the old scenario list

- **GIVEN** a base branch with no configuration, no map, and no shared list, whose old scenario list lacks a
  scenario's line
- **WHEN** `yarn gates:check --base <ref>` runs over the shared list holding that scenario's line under
  `specs/scenario-has-test`
- **THEN** exits with an error, naming the line

### Requirement: A shrink-only list only shrinks

`layout.shrinkOnly` of `quality.config.json` SHALL name JSON files that each hold an array of strings. With
`--base <ref>`, `yarn gates:check` SHALL exit with an error on each entry of such a file that the file at the merge
base of `<ref>` and `HEAD` lacks, naming the file and the entry. A file that the configuration at the merge base or
at the head declares SHALL count. A file that the merge base does not hold SHALL be compared with nothing.

#### Scenario: An entry the base copy lacks

- **GIVEN** a base branch whose copy of a shrink-only list lacks an entry the head's copy has
- **WHEN** `yarn gates:check --base <ref>` runs
- **THEN** exits with an error, naming the list and the entry

#### Scenario: A list the head no longer declares

- **GIVEN** a base branch whose configuration declares a shrink-only list that the head's configuration drops
- **WHEN** `yarn gates:check --base <ref>` runs over an entry the base's copy lacks
- **THEN** exits with an error, naming the list and the entry

#### Scenario: A base without the list

- **GIVEN** a base branch that holds no copy of a shrink-only list
- **WHEN** `yarn gates:check --base <ref>` runs
- **THEN** passes the comparison

### Requirement: The report is one block per gate

`yarn gates:check` SHALL print one block per gate, sorted by weight from highest, then by id, each headed by the gate
id, its weight, and how it is settled. A block with unlisted findings SHALL print, once, the rule and the `Fix:` line
of the gate file, then each finding's place. The last line SHALL count the findings per gate and the lines on the
list. `yarn gates:check` SHALL exit with an error on a gate a check settles whose file has no `Fix:` line.

#### Scenario: A failing gate's block

- **WHEN** a check returns an unlisted finding for a gate of weight 0.8
- **THEN** prints the gate id with `(weight 0.8)`, then the rule and the fix of its gate file, above the finding's place

#### Scenario: A checked gate without a fix

- **WHEN** a check settles a gate whose file has no `Fix:` line
- **THEN** exits with an error, naming the gate

## MODIFIED Requirements

### Requirement: A gate's weight sets what a violation costs

A reviewer SHALL rate a violation by its gate's weight. A violation of a 0.2 or 0.4 gate SHALL be worth fixing. The
author SHALL fix it in the same pull request or in a follow-up pull request, and it SHALL NOT block the merge. A
violation of a 0.6 or 0.8 gate SHALL be important. A violation of a 1.0 gate SHALL block the merge. A violation with
a concrete production failure SHALL be critical at any weight. Violations SHALL NOT be summed into a score.

#### Scenario: A violation of a 0.6 gate (manual)

- **WHEN** a reviewer finds a violation of a 0.6 gate with no production failure
- **THEN** reports it as important, not as blocking the merge

#### Scenario: A low-weight violation with a production failure (manual)

- **WHEN** a reviewer finds a violation of a 0.2 gate that causes a concrete production failure
- **THEN** reports it as critical

### Requirement: The quality-gates skill judges a pull request by the gates at its merge base

`/quality-gates` SHALL read the gates at the merge base of `HEAD` and the base branch. It SHALL warn, naming each
file, when the range edits a gate. With no gate index at the merge base, it SHALL read the working tree's index and
say so. It SHALL stop on a range holding a `chore(upstream): sync` commit.

#### Scenario: A pull request that edits a gate (manual)

- **WHEN** `/quality-gates` runs on a branch that changes a gate's rule
- **THEN** judges the changed lines by the rule at the merge base and warns, naming the gate file

#### Scenario: The pull request that adds the gates (manual)

- **WHEN** `/quality-gates` runs on a branch whose merge base has no `.agents/gates/INDEX.md`
- **THEN** reads the gates from the working tree and prints `gates read from the working tree: none on <base> yet`

#### Scenario: An upstream sync (manual)

- **WHEN** `/quality-gates` runs on a range with a commit whose subject starts `chore(upstream): sync`
- **THEN** prints `quality-gates: skipped, upstream sync range` and stops

#### Scenario: No merge base (manual)

- **WHEN** `/quality-gates` finds no merge base with the base branch
- **THEN** stops with `no merge base with <base>` and reviews no line

### Requirement: The quality-gates skill reports and changes nothing

`/quality-gates` SHALL collect the added lines of a pull request, the lines of named files, or a draft text. It SHALL
leave out `server/` and `wasm/`, and in a pull request `.github/reviews/` too. It SHALL run `gates-review` on the
lines and end with one summary line naming the highest open weight and the number of violations. It SHALL edit no
file and block nothing.

#### Scenario: A pull request with findings (manual)

- **WHEN** `/quality-gates` runs on a pull request with two violations, of weights 0.8 and 0.4
- **THEN** prints both findings, then `quality-gates @ <short sha>: highest open weight 0.8, 2 violations`

#### Scenario: A change under upstream's folders (manual)

- **WHEN** `/quality-gates` runs on a pull request that changes lines under `server/`
- **THEN** leaves those lines out of the review

#### Scenario: A draft text (manual)

- **WHEN** `/quality-gates draft` runs on a text in the conversation
- **THEN** judges it by the gates whose id starts `writing/` only

### Requirement: The gate index is generated from the gate files

`.agents/gates/INDEX.md` SHALL hold every gate's id, weight, test, how the bindings of `quality.config.json` settle
it, and rule, sorted by id, and no other file of the folder. The gates linter SHALL write it on request. The linter
SHALL exit with an error while the committed file differs from what it would write.

#### Scenario: Writing the index

- **WHEN** the gates linter writes the index over a folder that holds `README.md` and one gate
- **THEN** writes the gate's id, weight, test, how its bindings settle it, and rule, and leaves out the text of
  `README.md`

#### Scenario: A gate the index misses

- **WHEN** the gates linter runs over a folder with a gate that `INDEX.md` does not hold
- **THEN** exits with an error, naming `INDEX.md` and the command that regenerates it

### Requirement: The gates reviewer judges only changed lines

The `gates-review` agent SHALL read the gates and the added lines, either from a copy of `.agents/gates/INDEX.md` and
a changed-lines file or from a review context and a rules bundle whose `.agents/gates/INDEX.md` block holds the gates.
It SHALL report one line per violation,
`<path>: <symbol> | breaks <gate id> (weight <w>): <what is wrong> | <consequence> | <severity> | <fix direction>`,
sorted by weight, highest first, with no line number. The severity SHALL follow the weight: 0.2 and 0.4 a suggestion,
0.6 and 0.8 important, 1.0 important with a sixth field
`blocks: "A violation of a gate of weight 1.0 blocks the merge." (AGENTS.md)`, and critical at any weight for a
concrete production failure. It SHALL judge only added lines. It SHALL skip a gate whose index line says
`settled by` and not `left to gates-review`, and judge every other gate. It SHALL edit nothing.

#### Scenario: A changed line that breaks a gate (manual)

- **WHEN** `gates-review` reads an added line that breaks a 0.8 gate
- **THEN** prints one line naming the path, the symbol or a quoted fragment, the gate id, `(weight 0.8)`, what is
  wrong, the consequence, `important`, and a fix, and no line number

#### Scenario: A gate a script settles (manual)

- **WHEN** `gates-review` reads an added line that breaks a gate whose index line says `settled by` a check or
  `yarn lint`, and not `left to gates-review`
- **THEN** reports no finding for it

#### Scenario: A violation of a 1.0 gate (manual)

- **WHEN** `gates-review` reads an added line that breaks a 1.0 gate with no production failure
- **THEN** prints the finding as `important`, with the sixth field
  `blocks: "A violation of a gate of weight 1.0 blocks the merge." (AGENTS.md)`

#### Scenario: A violation in unchanged text (manual)

- **WHEN** a line next to an added line breaks a gate and did not change
- **THEN** reports no finding for it

#### Scenario: A removed line (manual)

- **WHEN** a review context's `changed-lines.tsv` holds a removed line that breaks a gate
- **THEN** reports no finding for it

#### Scenario: A review context (manual)

- **WHEN** a review tool launches `gates-review` with a review context and a rules bundle
- **THEN** judges the `+` lines of `diff.patch` and the files under `new/` by the gates of the
  `.agents/gates/INDEX.md` block

#### Scenario: No violation (manual)

- **WHEN** no added line breaks a gate
- **THEN** prints exactly `no violations`

### Requirement: Review is routed to the gates

The `## Review` section of the root `AGENTS.md` SHALL name `gates-review`, run on every pull request except on paths
under `server/` and `wasm/` and on `chore(upstream): sync` pull requests. It SHALL name `.agents/gates/INDEX.md` as
the contract of `gates-review` and SHALL hold the sentence `A violation of a gate of weight 1.0 blocks the merge.` Its
`## Blast radius` section SHALL rate `.agents/gates/**` and `quality.config.json` tier L, SHALL list the repository's
modules on a `Modules:` line, and SHALL rate a pull request that changes more than three of them at least M on a
`Spread:` line.
`greptile.json` SHALL give Greptile `AGENTS.md`, `.agents/gates/README.md`, and `.agents/gates/INDEX.md` as context.

#### Scenario: A pull request into client-v2 (manual)

- **WHEN** a review tool that reads `AGENTS.md` reviews a pull request that changes `client-v2/`
- **THEN** runs `gates-review` on the changed lines

#### Scenario: A 1.0 violation in a review tool

- **WHEN** a review tool looks in the `## Review` section of the root `AGENTS.md` for the sentence a `gates-review`
  finding quotes in its `blocks:` field
- **THEN** finds `A violation of a gate of weight 1.0 blocks the merge.`

#### Scenario: A review tool holds the merge on a 1.0 violation (manual)

- **WHEN** `/sx:review-pr` gets a `gates-review` finding whose `blocks:` field quotes
  `A violation of a gate of weight 1.0 blocks the merge.`
- **THEN** holds the merge

#### Scenario: The blast radius of a gate change (manual)

- **WHEN** a review tool that reads `AGENTS.md` rates a pull request that changes a file under `.agents/gates/`
- **THEN** rates its blast radius L or higher

#### Scenario: A pull request across modules

- **WHEN** the `Spread:` line of the root `AGENTS.md` rates a pull request that changes four modules of its `Modules:`
  line, each module an existing folder
- **THEN** parses its `Modules:` and `Spread:` lines, finds every module an existing folder, and finds four modules over
  the `Spread:` threshold at a tier of M or higher

#### Scenario: Greptile reviews a pull request (manual)

- **WHEN** Greptile reviews a pull request into `master`
- **THEN** reads the gate format and every gate from `.agents/gates/README.md` and `.agents/gates/INDEX.md`
