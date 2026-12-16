# Design

## Context

See proposal.md, Why. The `/new` page is already a catalog page
(`catalogPage` in `widgets/catalog`), opened by `/new` and by
`catalogPage.open("new-project", via)`; only the navigation and Home sent
New project to the dialog instead.

## Goals / Non-Goals

Goals: one place for every way to start, reachable from the navigation.
Non-goals: changing the dialog, removing the Settings import.

## Decisions

- The navigation and Home open the page through `catalogPage.open`, the
  path Tutorials and Programs take, so the page, its address and
  `catalog_shown` work as they do for those pages. Alternative: tabs inside
  the dialog, New project / Import. Rejected: the page already holds the
  import, works on the phone and the tablets, and the dialog keeps Name and
  Create above a phone's keyboard, which a second tab would have to keep too.
- Files open the explorer's `ImportFs` modal through `PgView.setModal`, the
  same dialog Settings opens, so the import, its checks and its telemetry
  stay in one place. `features/new-project` may import the legacy root.
- The files action is a link (`Button` variant `link`, muted), not an
  outline button, so Import stays the card's one button.
- `NewProjectEntry` narrows to `new_page`: the dialog opens from nowhere
  else, and a type that lists values nothing sends would mislead a reader
  of the dashboards.

## Risks / Trade-offs

- [Starting from scratch takes one more press from the navigation] → the
  page's New project button is the first thing on the page.
- [Dashboards that split `new_project_dialog_opened` by `entry` lose `nav`
  and `home`] → `catalog_shown` with `page: new-project` carries the way in.
