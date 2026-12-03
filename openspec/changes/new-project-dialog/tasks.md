# Tasks

All tasks land in one PR (ticket to file).

## 1. Versions

- [x] 1.1 Add `versions?: string[]` and `getTemplateFiles?: (version: string) => Promise<...>` to `FrameworkParam` in `src/utils/framework.ts`; default `getTemplateFiles` in `src/frameworks/create.ts` to the `files` module for a version in `versions`, throwing otherwise; set Anchor's `versions: [ANCHOR_VERSION]`; add in-source tests for a listed and an unlisted version; verify `yarn test-unit src/frameworks/create.ts` and `yarn test-types` (ticket to file)

## 2. The dialog

- [x] 2.1 Add `new_project_dialog_opened` (`entry`), `new_project_tutorial_chosen`, `version` on `new_project_started` and `new_project_start_failed`, and `TypeScript client` in their `framework`, to `features/new-project/model/telemetry.ts`; add the slice's open state (`openNewProject(entry)`) (ticket to file; depends on 1.1)
- [x] 2.2 Build `BaseNewProjectDialog` on the installed `dialog`, `radio-group` and `select`: the "Start" list, the Name field with the name rule, the version as text or a "Version" select (footer from 768 px, under the list below), "Create <start> project" or "Browse tutorials"; verify `BaseNewProjectDialog.test.tsx` covers the four starts, one version as text, two versions as a select newest first, and no version for TypeScript client (ticket to file; depends on 2.1)
- [x] 2.3 Build `NewProjectDialog`: create Anchor and Native from `getTemplateFiles(version)`, TypeScript client from the slice's starter, route Follow a tutorial to `/tutorials`, and send the events; move the create and failure paths from `StartFromScratch` and delete it; verify `NewProjectDialog.test.tsx` asserts every event of "The New project dialog is measured" through the memory provider (ticket to file; depends on 2.2)

- [x] 2.4 Move Follow a tutorial out of the "Start" radio group into a button under it, as design.md "Follow a tutorial is a button under the list, as in Oak" describes, and draw Native's icon as a monochrome Solana mark; verify `BaseNewProjectDialog.test.tsx`, `NewProjectDialog.test.tsx` and `yarn test-e2e e2e/new-project.e2e.spec.ts` (ticket to file; depends on 2.3)

## 3. Entry points

- [x] 3.1 Open the dialog from the navigation's "New project" (`widgets/app-nav`), Home's tile (`widgets/home`) and a "New project" button on `/new` (`widgets/catalog`), each with its `entry`; update `AppNav.test.tsx`, `Home.test.tsx` and the catalog tests (ticket to file; depends on 2.3)
- [x] 3.2 Edit `ui-migration`'s Home tile and "New project is measured" requirements and the `funnel-events` New project row to the dialog; verify `yarn spec:validate` (ticket to file; depends on 2.3)

## 4. End to end

- [x] 4.1 Rewrite `e2e/new-project.e2e.spec.ts` for the scenarios of "New project opens as a dialog", "The New project dialog offers three starts" and "The New project dialog names the framework's version"; verify `yarn test-e2e e2e/new-project.e2e.spec.ts` (ticket to file; depends on 3.1)
- [x] 4.2 Run `yarn run check`; walk the three manual name scenarios and the dialog at 390x844, and attach desktop and phone screenshots to the PR (ticket to file; depends on 4.1, 3.2)

## Workflow follow-up

- Ask whether to close the change before the PR opens, as `client-v2/CLAUDE.md` "Before a PR" requires.
