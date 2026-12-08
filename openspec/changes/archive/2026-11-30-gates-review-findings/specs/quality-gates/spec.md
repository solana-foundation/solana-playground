# Spec Delta

## MODIFIED Requirements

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
