# Design

## Context

`StartFromScratch` (`features/new-project/ui`) lists `PgFramework.all` as a
`Segmented` row on the `/new` page and creates a project from
`PgFramework.get(name).getDefaultFiles()`, sending `new_project_started` or
`new_project_start_failed` with `framework`. The navigation's "New project"
button routes to `/new`; Home's New project tile unfolds the same row.

Upstream (`solpg/master`) gives each framework `versions` and
`getTemplateFiles(version)` (`client/src/frameworks/create.ts`): versions come
from the names of `<framework>-<version>` templates that `generate-templates.mjs`
copies from `server/templates` into `public/templates`, and
`CreateWorkspace.tsx` sorts them newest first with `PgCommon.compareVersion`
and creates the project from the chosen one. client-v2 has none of this.

Oak (https://playground-oak-prototype.vercel.app) puts the version in the
New project dialog's footer beside Create on a desktop, and under the
framework list on a phone, the newest chosen.

A client project (no program, the "Client project" bar) already opens from a
link or an import (`project-without-program`); nothing creates one from New
project.

## Goals / Non-Goals

**Goals:**

- A framework's second version is a change to that framework's definition,
  not to `features/new-project`.
- The version shown is the version the project is made from.

**Non-Goals:**

- Upstream's template pipeline (`server/templates` → `public/templates`,
  `PgTemplate`). It is ported with the second template; until then each
  framework's one version is its existing starter files.
- Oak's card grid, tabs and other redesign; Pinocchio and Quasar.
- Showing or changing a project's version after creation: the version is
  fixed in the project's `Cargo.toml` when it is created.

## Decisions

**`versions` and `getTemplateFiles(version)` on `FrameworkParam`, as
upstream names them.** `createFramework` defaults `getTemplateFiles` to the
framework's `files` module for any version in `versions`, and throws for one
outside it. Anchor sets `versions: [ANCHOR_VERSION]` from
`shared/config/build-server.ts`; Native sets none. `getDefaultFiles` stays
for its other callers (Home's quick start, `example.ts`,
`CreateWorkspace.tsx`). Alternative: the full upstream port. Rejected for
now (user, 2026-12-02): Anchor has one template, and the port changes which
files a new Anchor project gets.

**The sort is semver's.** The dialog sorts with `semver/functions/rcompare`,
newest first. A framework may declare its versions in any order. Each version
must be valid semver, since `rcompare` throws on any other string.
Alternative: upstream's hand-written `PgCommon.compareVersion`. Rejected: it
sorted `rc.10` before `rc.2`.

**The dialog is a `Base` pair in `features/new-project`.**
`BaseNewProjectDialog` takes the starts, the versions and callbacks;
`NewProjectDialog` connects it to `PgFramework`, the explorer, the router and
the tracker. It is built on the installed `dialog` and `radio-group`
primitives, and `select` for the version. The open state lives in the slice's
model (`openNewProject(entry)`), so the navigation, Home and `/new` open it
without importing each other.

**TypeScript client is a start, not a framework.** It is not added to
`PgFramework`: it has no program to recognise on import. The dialog creates
it from a starter in the slice (`client/client.ts`), and the project opens
as a client project. `framework` in the events widens to
`OfferedFramework | "TypeScript client"`.

**Seahorse stays a framework but is not a start.** `OfferedFramework`
excludes it, as Start from scratch did, so the dialog and its events never
name it. Seahorse projects and tutorials still open and build.

**Follow a tutorial is a button under the list, as in Oak.** It reads
"Follow a tutorial" with an arrow after the name, and "New to Solana? Learn
step by step." under it. One press closes the dialog and opens `/tutorials`.
The radio list holds only starts that create a project, so the Name field
and Create never change shape.

- A fourth radio with a "Browse tutorials" button: rejected (Almaz,
  2026-12-03). Picking it hid the Name field, the dialog changed height, and
  the user pressed twice to leave.

**Every start's icon is monochrome.** Native's framework logo is the coloured
Solana mark, so the dialog draws the same mark as an inline SVG filled with
`currentColor`. The framework logo stays as it is everywhere else.

## Risks / Trade-offs

- [The funnel table names `StartFromScratch` as the New project step's
  location.] → The task that moves the events updates the `funnel-events`
  row in the same commit.
- [`ui-migration` still describes Home's tile unfolding Start from scratch
  and "New project is measured" with Start.] → Edited in this change.
- [A framework from the upstream sync has no `versions`.] → It shows no
  version and creates from its files, as Native does.

## Open Questions

- The TypeScript client starter: which file, and what it calls. Until
  decided, a `client/client.ts` that logs the cluster's version.
- Whether Native shows a version (the build server's Solana,
  `SOLANA_VERSION`), with Almaz.
