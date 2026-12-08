# Tasks

Ticket to file for every task; all land in #85. The groups run in order.

## 1. Templates in the client's build

- [x] 1.1 Add `client-v2/scripts/generate-templates.mjs`, which copies each
      `server/templates/<framework>-<version>` a framework folder names into
      `client-v2/public/templates/` with a `paths.json`; run it from
      `generate` and `generate-fast`, and gitignore the output. Verify with
      its `node --test` test and `yarn generate-fast`.

## 2. Template versions on the frameworks

- [x] 2.1 Add `unstableVersions` to `FrameworkParam`, a template reader in
      `src/frameworks/`, and `getTemplateFiles` for an unstable version
      (fetch, `convertToPlayground`, the program manifest as root
      `Cargo.toml`); declare Anchor's and Native's template versions.
      Verify with the scenario test `client-v2-layout: A project from a
      template version` and a test that every declared version has a
      template under `server/templates`. Depends on 1.1.
- [x] 2.2 Offer the unstable versions in the New project dialog while
      `experimental.unstable` is on. No event is added; the existing
      `version` parameter carries the chosen one. Verify with
      `client-v2-layout: Template versions with the unstable setting on` and
      `client-v2-layout: No template version with the unstable setting off`.
      Depends on 2.1.

## 3. The unstable build

- [x] 3.1 Send the root `Cargo.toml` with an unstable build. Verify with
      `client-v2-program-build: An unstable build sends the project's
      manifest` and `client-v2-program-build: A stable build leaves the
      manifest out`; record the manual scenario in `manual.txt`.

## 4. The root manifest elsewhere

- [x] 4.1 Check export, import, sync, detection and the explorer against a
      project with a root `Cargo.toml` (design.md, "The root `Cargo.toml`
      and the rest of the client"), with a test that an export of such a
      project writes one manifest per path. Depends on 2.1.
