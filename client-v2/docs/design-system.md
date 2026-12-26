# The Solana design system in client-v2

`client-v2` is moving onto the Solana design system: `@solana/ui` (components),
`@solana/ui-theme` (the theme generator) and `@remixicon/react` (icons). The
move goes one area at a time. An area that has moved uses the design system
exactly as its docs describe; every other area keeps the look it has today.

The design system's own rules apply inside a moved area: read
`node_modules/@solana/ui/docs/README.md` and the component pages under
`node_modules/@solana/ui/docs/components/` before writing UI, and the token
names in `generated/tokens.json`. Ignore the repository's `design-system/`
folder: it is the older shadcn kit behind `src/shared/ui`, not this one.

## How an area opts in

Two steps:

1. Add the area's folder to the list of `@source` lines in
   `src/app/styles/design-system.css`, so its class names get the design
   system's utilities. A class missing there renders unstyled.
2. Put `data-ds` on the area's outermost element:

```tsx
<div data-ds className="flex flex-col gap-md p-lg">
  <Alert.Root tone="danger">…</Alert.Root>
  <Button variant="ghost">Go home</Button>
</div>
```

Inside it, and only there:

- class names mean what the design system says: `bg-elevated`, `text-subtle`,
  `type-body-sm`, `px-sm`, `gap-md`, `rounded-control`, and `bg-primary` is the
  design system's primary, not shadcn's;
- the design system's tokens (`--content-strong`, `--padding-sm`…) are set;
- text takes the design system's font, size and colour; the area keeps the
  surface the frame around it draws (add `bg-page` or `bg-canvas` if it is a
  page of its own).

A design system popup (Dialog, Menu, Select, Popover, Tooltip, Toast) renders
into Base UI's portal node, `<div data-base-ui-portal>`, which is a scope root
too. It needs no `container` prop and no `data-ds` of its own.

The first moved area is the Not found page,
`src/views/main/primary/NotFound/NotFound.tsx`.

## Writing a moved area

[Moving an area onto the Solana design system](design-system-migration.md)
is the per-area checklist and the tables of what replaces what: components,
icons, tokens and classes, and the patterns for buttons, popups, toasts and
forms. The rules in short:

- **Components** come from `@solana/ui/<name>` (`@solana/ui/button`,
  `@solana/ui/alert`). TypeScript here resolves packages the old way and does
  not read `exports`, so each entry needs a `declare module` line in
  `src/types/package-exports.d.ts`. Every entry the migration guide names is
  declared there already; an entry it does not name gets its line with its
  first import.
- **Icons** are Remix (`@remixicon/react`), never Lucide. The package is one
  file holding every icon; `scripts/remix-icons-loader.cjs` splits it in the
  build, so only the icons in use ship.
- **No legacy UI inside a moved area**: no `@/shared/ui` components, no
  shadcn token classes (`bg-muted`, `text-muted-foreground`), no Tailwind
  defaults (`text-sm`, `rounded-lg`, `bg-zinc-800`), no styled-components.
  The legacy classes still work there, because the legacy sheet is global,
  so nothing fails on one; review catches it.
- **The rules of the app still hold**: `reportButtonFailure` for an action
  that can fail, ids, `aria-label`s and test ids kept, the layers and the UI
  move rule (`client-v2/CLAUDE.md`).
- **Areas move whole.** A part of an area that is not moved yet sits inside
  the `data-ds` element and takes the design system's text styles; move it
  with the area, or keep it outside.

## The theme

`theme.config.ts` holds Playground's theme: brand `#7745FF` (the design
system's purple) for accents, neutral primary buttons (near white in dark
mode), lime for success, the `soft` radius (8px controls), Suisse Intl for text with
Geist Mono for code, light and dark with dark as the default. After a change:

```sh
yarn ds-theme         # rewrites generated/ from theme.config.ts; commit both
yarn ds-theme:check   # fails while generated/ is stale; `yarn run check` and CI run it
```

The mode follows the app's theme: `applyThemeMode` (`src/utils/theme/mode.ts`)
sets `data-mode` on `<html>` and stores it as `ds-mode`, and the design
system's mode script, which craco puts in `public/index.html`
(`scripts/ds-mode-script.mjs`), reads it before the first paint.

Suisse Intl is committed in `src/app/fonts/suisse-intl/` under the
Foundation's license; Geist Mono comes from `@fontsource-variable/geist-mono`.

## How it works

`src/app/styles/design-system.css` is a Tailwind compilation of its own,
imported by `src/index.tsx` after `index.css`. The design system clears
Tailwind's defaults and gives shared names other meanings, so one compilation
cannot hold both. `scripts/postcss-ds-scope.cjs`, the last PostCSS plugin,
rewrites that one sheet:

- every rule gets `:where([data-ds], [data-base-ui-portal], [data-ds] *,
  [data-base-ui-portal] *)` on the element it styles, which adds no
  specificity;
- the token rules written for `:root` move onto the scope roots, and a mode
  rule (`[data-mode="dark"]`) also reaches a root from `<html>`.

Both sheets use the layers `theme, base, components, utilities`, and the
design system's comes second, so inside an area its rule beats the legacy
rule of the same name. Outside an area none of its rules match.

Known limits:

- The design system's motion and chart helpers read tokens off
  `document.documentElement` when they are given no element; there they get
  the theme's defaults. Pass the element where it matters.
- The design system's sheet costs about 57 kB gzipped on its own (its
  components' utilities and the tokens), on top of the legacy sheet, until
  the legacy one goes. It scans only the folders in its `@source` list:
  scanning all of `src/` added 25 kB gzipped of utilities for legacy class
  names.

## Going global

When every area has moved: delete the legacy theme from `index.css`
(shadcn's tokens, `playground-tokens.css`, `playground-theme.css`), drop
`postcss-ds-scope` from `postcss.config.js`, import Tailwind with its preflight
and the design system's CSS the way its docs show, and remove the `data-ds`
attributes. The moved areas need no other change.
