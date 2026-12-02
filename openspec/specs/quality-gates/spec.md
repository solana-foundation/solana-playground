# quality-gates Specification

## Purpose
**Area:** review of every pull request outside upstream's code, by agents, Greptile, and people (CI)

States review rules as weighted gates, one checkable rule per file, so every reviewer applies the same rule at the
same cost, and routes review through them.

## Requirements

### Requirement: A gate is one file with a weight and a test

A gate SHALL be one Markdown file at `.agents/gates/<topic>/<name>.md`, its id being the path under
`.agents/gates/` without `.md`. Its YAML frontmatter SHALL hold `weight`, one of 0.2, 0.4, 0.6, 0.8, and 1.0, and
`test`, either `judgement` or a check that settles the gate. The gates linter SHALL exit with an error on a gate
that breaks this format.

#### Scenario: A well-formed gate

- **WHEN** the gates linter runs over a gate at `writing/<name>.md` with `weight: 0.8` and `test: judgement`
- **THEN** reports no error for that gate

#### Scenario: A weight off the scale

- **WHEN** the gates linter runs over a gate with `weight: 0.5`
- **THEN** exits with an error, naming the gate id and the allowed weights

#### Scenario: A gate without a test

- **WHEN** the gates linter runs over a gate whose frontmatter has no `test`
- **THEN** exits with an error, naming the gate id

#### Scenario: A gate outside a topic folder

- **WHEN** the gates linter runs over a gate file directly under `.agents/gates/`
- **THEN** exits with an error, naming the file and the `<topic>/<name>.md` layout

#### Scenario: A gate that names one repository (manual)

- **WHEN** a pull request adds a gate whose rule names a path, symbol, or tool of this repository
- **THEN** fails review, because the gates folder is portable between repositories

### Requirement: A 1.0 gate is settled by a test

A gate of weight 1.0 blocks the merge, so its `test` SHALL be a check other than `judgement`. The gates linter SHALL
exit with an error on a 1.0 gate whose `test` is `judgement`.

#### Scenario: A 1.0 gate settled by judgement

- **WHEN** the gates linter runs over a gate with `weight: 1.0` and `test: judgement`
- **THEN** exits with an error, naming the gate id

### Requirement: The gate index is generated from the gate files

`.agents/gates/INDEX.md` SHALL hold every gate's id, weight, test, and rule, sorted by id, and no other file of the
folder, so a reviewer that takes one file per rule source reads every gate. The gates linter SHALL write it on
request and SHALL exit with an error while the committed file differs from what it would write.

#### Scenario: Writing the index

- **WHEN** the gates linter writes the index over a folder that holds `README.md` and one gate
- **THEN** writes the gate's id, weight, test, and rule, and leaves out the text of `README.md`

#### Scenario: A gate the index misses

- **WHEN** the gates linter runs over a folder with a gate that `INDEX.md` does not hold
- **THEN** exits with an error, naming `INDEX.md` and the command that regenerates it

### Requirement: A gate's weight sets what a violation costs

A reviewer SHALL rate a violation by its gate's weight: 0.2 acceptable and noted, 0.4 a suggestion, 0.6 and 0.8
important, 1.0 blocking the merge. A violation with a concrete production failure SHALL be critical at any weight.
Violations SHALL NOT be summed into a score.

#### Scenario: A violation of a 0.6 gate (manual)

- **WHEN** a reviewer finds a violation of a 0.6 gate with no production failure
- **THEN** reports it as important, not as blocking the merge

#### Scenario: A low-weight violation with a production failure (manual)

- **WHEN** a reviewer finds a violation of a 0.2 gate that causes a concrete production failure
- **THEN** reports it as critical

### Requirement: The gates reviewer judges only changed lines

The `gates-review` agent SHALL read the gates and the added lines, either from a gate text file and a changed-lines
file or from a review context and a rules bundle whose `.agents/gates/INDEX.md` block holds the gates. It SHALL report
one line per violation,
`<path>: <symbol> | breaks <gate id> (weight <w>): <what is wrong> | <consequence> | <severity> | <fix direction>`,
sorted by weight, highest first, with no line number. The severity SHALL follow the weight: 0.2 and 0.4 a suggestion,
0.6 and 0.8 important, 1.0 important with a sixth field
`blocks: "A violation of a gate of weight 1.0 blocks the merge." (AGENTS.md)`, and critical at any weight for a
concrete production failure. It SHALL judge only added lines, apply a gate whose `test` is not `judgement` by that
test alone, and edit nothing.

#### Scenario: A changed line that breaks a gate (manual)

- **WHEN** `gates-review` reads an added line that breaks a 0.8 gate
- **THEN** prints one line naming the path, the symbol or a quoted fragment, the gate id, `(weight 0.8)`, what is
  wrong, the consequence, `important`, and a fix, and no line number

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

### Requirement: The quality-gates skill judges a pull request by the gates at its merge base

`/quality-gates` SHALL read the gates at the merge base of `HEAD` and the base branch, so a pull request cannot
weaken the gates that judge it, and SHALL warn, naming each file, when the range edits a gate. With no gate at the
merge base it SHALL read the working tree and say so. It SHALL stop on a range holding a `chore(upstream): sync`
commit.

#### Scenario: A pull request that edits a gate (manual)

- **WHEN** `/quality-gates` runs on a branch that changes a gate's rule
- **THEN** judges the changed lines by the rule at the merge base and warns, naming the gate file

#### Scenario: The pull request that adds the gates (manual)

- **WHEN** `/quality-gates` runs on a branch whose merge base has no `.agents/gates/`
- **THEN** reads the gates from the working tree and prints `gates read from the working tree: none on <base> yet`

#### Scenario: An upstream sync (manual)

- **WHEN** `/quality-gates` runs on a range with a commit whose subject starts `chore(upstream): sync`
- **THEN** prints `quality-gates: skipped, upstream sync range` and stops

#### Scenario: No merge base (manual)

- **WHEN** `/quality-gates` finds no merge base with the base branch
- **THEN** stops with `no merge base with <base>` and reviews no line

### Requirement: The quality-gates skill reports and changes nothing

`/quality-gates` SHALL collect the added lines of a pull request, the lines of named files, or a draft text, leave
out `client/`, `server/`, and `wasm/`, run `gates-review` on them, and end with one summary line naming the highest
open weight and the number of violations. It SHALL edit no file and block nothing.

#### Scenario: A pull request with findings (manual)

- **WHEN** `/quality-gates` runs on a pull request with two violations, of weights 0.8 and 0.4
- **THEN** prints both findings, then `quality-gates @ <short sha>: highest open weight 0.8, 2 violations`

#### Scenario: A change under upstream's folders (manual)

- **WHEN** `/quality-gates` runs on a pull request that changes lines under `server/`
- **THEN** leaves those lines out of the review

#### Scenario: A draft text (manual)

- **WHEN** `/quality-gates draft` runs on a text in the conversation
- **THEN** judges it by the gates whose id starts `writing/` only

### Requirement: Review is routed to the gates

The `## Review` section of the root `AGENTS.md` SHALL name `gates-review`, run on every pull request except on paths
under `server/` and `wasm/` and on `chore(upstream): sync` pull requests. It SHALL name `.agents/gates/INDEX.md` as
the contract of `gates-review` and SHALL hold the sentence `A violation of a gate of weight 1.0 blocks the merge.` Its
`## Blast radius` section SHALL rate `.agents/gates/**` tier L, SHALL list the repository's modules on a `Modules:`
line, and SHALL rate a pull request that changes more than three of them at least M on a `Spread:` line.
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
- **THEN** rates the pull request M or higher

#### Scenario: Greptile reviews a pull request (manual)

- **WHEN** Greptile reviews a pull request into `master`
- **THEN** reads the gate format and every gate from `.agents/gates/README.md` and `.agents/gates/INDEX.md`
