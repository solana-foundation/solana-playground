# Design

## Context

The archived `new-project-dialog` change gave each framework `versions` and
`getTemplateFiles(version)` (`frameworks/create.ts`), with every version
started from the framework's own `files` module. Its Non-Goals left
upstream's template pipeline for "the second template".

Upstream (`c112101b9`) copies `server/templates` into `client/public/templates`
with `scripts/generate-templates.mjs`, writes a `paths.json` per template,
fetches a template with `PgTemplate.getFiles`, and converts it with the
framework's `convertToPlayground`. Its `convertToPlaygroundCommon` keeps a
`Cargo.toml` that has a `src/` beside it as the project's root `Cargo.toml`.
`CreateWorkspace.tsx` shows the versions only while
`experimental.unstable` is on, and since 1797c06f a build on unstable sends
the root `Cargo.toml` and `Cargo.lock`.

The unstable server (`server/src/routes/unstable/build.rs`) accepts
`src/**/*.rs`, `Cargo.toml` and `idls/*.json`, refuses any other path
(`Cargo.lock` included), and picks the template whose
`<template>/<program_dir>/Cargo.toml` equals the sent `Cargo.toml` byte for
byte; with none sent it builds with `legacy`. The stable server refuses any
path but a Rust source.

## Goals / Non-Goals

**Goals:**

- With `experimental.unstable` off, nothing a user sees or makes changes.
- `features/new-project` holds no framework's version list.
- A template project's root `Cargo.toml` is the template's program manifest
  verbatim, so the unstable server matches it.

**Non-Goals:**

- Changing `convertToPlaygroundCommon`, which every import goes through.
- Upstream's build-time recovery that rewrites an unmatched manifest.
- An export that keeps a template's versions.

## Decisions

**`unstableVersions` on the framework, beside `versions`.** `versions`
stays the stable list; `unstableVersions` names the template versions,
which only the unstable routes build. The dialog reads
`PgSettings.experimental.unstable` and adds `unstableVersions` while it is
on; it knows no version itself. Alternative: upstream's `TEMPLATES`, a
build-time define listing `public/templates`. Rejected: the define would
offer every template copied, including ones no framework here can convert,
and a test can hold the explicit lists against `server/templates`.

**`getTemplateFiles` reads a template for an unstable version.** For a
version in `versions` it returns the `files` module as today. For one in
`unstableVersions` it fetches `/templates/<framework>-<version>/` through
`paths.json`, converts the files with the framework's `convertToPlayground`,
and appends the program crate's manifest (the template's one `Cargo.toml`
with a `src/` beside it) as `Cargo.toml`. The mapping lives in the template
path only, not in `convertToPlaygroundCommon`: an imported repository's
manifest would otherwise ride into every imported project and, on unstable,
fail every build with "Failed to find a build template".

**The generator copies only templates a framework can name.**
`generate-templates.mjs` copies each `server/templates/<name>` whose name
starts with a framework folder under `src/frameworks/` and a dash, so
`legacy`, Pinocchio and Quasar stay out of the bundle until a framework
claims them. It runs in `generate` and `generate-fast`, so the production
build (`build:bundle`), `yarn build-fast` and `yarn dev` all have the
files. `client-v2/public/templates/` is gitignored.

**The unstable build sends `Cargo.toml` only.** Upstream also sends
`Cargo.lock`; the unstable server refuses that path, and no template project
holds a root lock. Seahorse's build compiles Python into fresh files and
sends no manifest, as before.

**The root `Cargo.toml` and the rest of the client:**

- Export (`frameworks/*/export.ts`) keeps only `src/`, `client/` and
  `tests/` and writes its own manifests, so the root `Cargo.toml` is dropped,
  never duplicated. The export is the stable layout, at the build server's
  versions.
- An export without conversion zips the project as it is; importing it runs
  the framework's import, which keeps no `Cargo.toml`. The re-imported
  project builds with `legacy` on unstable.
- Sync (`isSyncedPath`) treats `Cargo.toml` as any root file: it syncs.
- The explorer lists only folders at a project's root
  (`views/sidebar/explorer/Component/Folders.tsx`), so the manifest is
  stored and synced but not shown in the tree, as any root file is today.
  That also keeps the file the server matches byte for byte out of casual
  edits; listing root files is a follow-up.
- `getIsCurrent` reads only Rust sources, so detection is unchanged.

## Risks / Trade-offs

- [Anchor 1.2.2's test imports `@anchor-lang/core`, which the Playground's
  test runner does not provide, and 1.2.2 is the version the dialog picks
  first with the setting on.] → Documented in the proposal; the package is
  a follow-up.
- [A user who edits the root `Cargo.toml` gets "Failed to find a build
  template" from the unstable server.] → The build fails with the server's
  message; upstream's recovery is a follow-up.
- [The Build stage's "Your code changed" compares `src/` only, so an edit to
  the root `Cargo.toml` after a build does not ask for a rebuild.] → Accepted
  while the setting is experimental.
- [A template project built with the setting off builds on the stable
  server at its Anchor version, which older template code may not compile
  with.] → The setting is what made the project; turning it off is the
  user's choice.
