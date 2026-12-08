# Proposal

## Why

The upstream sync in #85 brings the project templates under
`server/templates/` (Anchor 0.29.0 to 1.2.2, Native 5.1.0, and others), and
the server's unstable build routes can build each of them. The New project
dialog offers only the stable Anchor version, so nobody can make a project
the unstable server builds with an older or newer Anchor, or with Native
5.1.0. The archived `new-project-dialog` change deferred this port until a
second template existed: it now does.

## What Changes

- With the setting `experimental.unstable` on, the New project dialog
  offers Anchor 0.29.0, 0.30.1, 0.31.1, 0.32.3 and 1.2.2 beside the stable
  Anchor version, and Native 5.1.0, newest first. With the setting off
  (the production default) the dialog and the projects it makes are as
  they are today.
- A project made from one of these versions is the template's files in the
  playground layout, with the template's program manifest kept, byte for
  byte, as the project's root `Cargo.toml`: the version is fixed in that
  file when the project is created.
- A build with `experimental.unstable` on also sends the project's root
  `Cargo.toml`, so the unstable server picks the template it matches. A
  stable build sends only the sources, as today.
- The client's build copies the needed templates from `server/templates`
  into `client-v2/public/templates/` (`yarn generate` and
  `yarn generate-fast`), so the dialog fetches them from the app's own
  origin. User-visible consequence: none with the setting off; with it on,
  a template version is fetched when Create is pressed.
- Telemetry: no event is added, renamed or removed. `new_project_started`
  and `new_project_start_failed` already carry `version`; they now carry a
  template version when one is chosen. A template that fails to load is a
  `new_project_start_failed` like any other failed start. The funnel's
  project-start step keeps `new_project_started`; the build step keeps its
  events.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `client-v2-layout`: the New project dialog's versions include the
  template versions while `experimental.unstable` is on.
- `client-v2-program-build`: a build on the unstable routes also sends the
  project's root `Cargo.toml`.

## Impact

- Code: `client-v2/scripts/generate-templates.mjs` (new),
  `client-v2/package.json` (`generate`, `generate-fast`), `.gitignore`,
  `client-v2/src/utils/framework.ts` (`unstableVersions`),
  `client-v2/src/frameworks/` (`create.ts`, a template reader, the Anchor
  and Native definitions), `client-v2/src/features/new-project/ui/NewProjectDialog.tsx`,
  `client-v2/src/commands/build/build.ts`.
- Out of scope: Pinocchio and Quasar (new frameworks, each needing a full
  framework module), the `legacy` template, upstream's build-time recovery
  that rewrites a manifest no template matches, exporting a template
  project with its template's versions (the export keeps writing the stable
  layout), keeping the root `Cargo.toml` on import, `server/` and `wasm/`.
- Anchor 1.2.2's template test imports `@anchor-lang/core`, which the
  Playground's test runner does not provide; that test fails to run until
  the package is supported (a follow-up).
