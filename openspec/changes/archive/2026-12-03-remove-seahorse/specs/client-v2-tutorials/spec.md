## MODIFIED Requirements

### Requirement: The Tutorials page leads with a heading, a search and a filter

The Tutorials page and Home SHALL list only the tutorials of the start
ladder, Hello Anchor (Beginner), Lumberjack (Intermediate) and Zero Copy
(Advanced), in that order; every other tutorial stays registered (its link
and New project's Tutorials list keep it) but leaves the start. Home shows
the three and its link to the Tutorials page reads "All 3".

The Tutorials page SHALL open with the heading "Tutorials" (its only `h1`),
a search field whose placeholder reads "Search <n> tutorials" with `n` the
number of tutorials listed ("Search 3 tutorials"; "Search <framework>
tutorials" while a framework is picked), labelled "Search tutorials", and a
framework filter button beside it, drawn only while the list holds two or
more frameworks. The filter button SHALL be labelled "Filter by framework" while no
framework is picked and "Framework: <name>" while one is, and SHALL open a
menu titled "Framework" with All, Anchor and Native. The search
SHALL match a tutorial's name and description, and the filter its framework;
both apply together. While a search or a filter is on, a status line SHALL
say "<n> results" ("1 result"), or "No tutorials match “<query>”" ("No
<framework> tutorials match …"; "No <framework> tutorials yet" with no
query) when nothing matches.

#### Scenario: The start lists the three v2 lessons

- **WHEN** a user opens Tutorials
- **THEN** Beginner holds Hello Anchor, Intermediate Lumberjack and Advanced
  Zero Copy, the search reads "Search 3 tutorials", and no framework filter
  shows, since all three are Anchor

#### Scenario: Filtering by framework

- **WHEN** the list holds Anchor and Native tutorials and a user opens
  "Filter by framework" and picks Native
- **THEN** only Native tutorials show, the button is labelled
  "Framework: Native", the search reads "Search Native tutorials", and
  a status line gives the count

#### Scenario: A search with no match

- **WHEN** a user types "zzz" in the Tutorials page's search field
- **THEN** the status line reads "No tutorials match “zzz”" and no card shows

### Requirement: The Tutorials page is measured

The catalog SHALL send `catalog_filtered` with `page` `tutorials` and
`framework` (`all`, `Anchor` or `Native`) when the framework
filter changes, and `catalog_banner_opened` with `banner_state` (`fresh`,
`started` or `completed`) when the banner's action opens its tutorial; a failed
open from the banner SHALL send `catalog_open_failed` with `page`
`tutorials` and be reported, as a card's does.

#### Scenario: Measuring the filter

- **WHEN** a user picks Anchor in the Tutorials page's framework filter
- **THEN** `catalog_filtered` is sent once with `page` `tutorials` and
  `framework` `Anchor`

### Requirement: The About page introduces the tutorial

A tutorial's About page SHALL show "Go back to tutorials", the tutorial's
name as its heading, "by" and its authors, its description, and its details:
Level as a coloured tag ("BEGINNER" in green for Beginner), Framework and
Languages each as an icon and its name in title case ("Native",
"Rust", "TypeScript") in a soft box, not the upper-case tag the level uses. Its action SHALL read "Start",
"Continue" once started, or "Completed" with a tick once completed, in that
case, beside the heading from 768 px and pinned full width at the foot of
the page below. A tutorial with a conversation definition has no About
page: it opens on its intro card (`tutorial-flow-v2`,
`tutorial-conversation`).

#### Scenario: Starting from the About page

- **WHEN** a user opens Hello Solana's About page and presses Start
- **THEN** the tutorial starts at its first page

#### Scenario: The details read as text

- **WHEN** a user opens Hello Solana's About page
- **THEN** Level shows "BEGINNER" and Framework and Languages read
  "Native", "Rust" and "TypeScript" (manual: green tag, title-case
  boxes)

## ADDED Requirements

### Requirement: Beside a tutorial not started, the files column is empty and the assistant names it when no project is open

While a tutorial that is not started is on screen, the files column SHALL
hold nothing (no callout, no "Create a new project", no other project's
files). While, in addition, no project is open, the assistant's head SHALL
read the tutorial's name and its empty conversation SHALL be titled "Ask
about <tutorial>"; an open project keeps the assistant under its own name,
since the conversation and the tools still act on it. Once the tutorial
starts, both follow the tutorial's project as for any project.

#### Scenario: The assistant beside Hello Solana

- **WHEN** a user with no project opens Hello Solana's About page
- **THEN** the assistant's head reads "Hello Solana", its empty state
  reads "Ask about Hello Solana", and the files column shows no "Create a
  new project"

#### Scenario: Beside another project

- **WHEN** a user whose project e2e-project is open opens Hello Solana's
  About page
- **THEN** the assistant's head reads "e2e-project" and the files column
  shows neither e2e-project's files nor "Create a new project"


### Requirement: The Playground has no Seahorse tutorial

No tutorial SHALL have the framework Seahorse: the tutorial definition's
`framework` SHALL be one of Anchor and Native. The link to the removed Hello
Seahorse tutorial, `/tutorials/hello-seahorse`, SHALL show "Tutorial not
found: Hello Seahorse", as any unknown tutorial's link does. A user who had
started Hello Seahorse keeps its project, named "Hello Seahorse", among their
projects, where it behaves as any Seahorse project (`client-v2-layout`).

#### Scenario: The old tutorial link

- **WHEN** a user opens `/tutorials/hello-seahorse`
- **THEN** the page reads "Tutorial not found: Hello Seahorse"

## REMOVED Requirements

### Requirement: Beside a tutorial not yet started, the files column is empty and the assistant names it when no project is open

**Reason**: Its scenarios opened Hello Seahorse, which is removed; the
requirement returns unchanged as "Beside a tutorial not started, …" with
scenarios on Hello Solana.

**Migration**: None; the behaviour is the same.
