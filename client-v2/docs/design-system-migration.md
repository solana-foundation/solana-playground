# Moving an area onto the Solana design system

The reference every area session follows to move one area of `client-v2`
from the old kit to `@solana/ui`. Read
[the design system in client-v2](design-system.md) first: it says how the
scoping works. This page says what to swap for what.

Checked against `@solana/ui` 0.2.1, `@remixicon/react` 4.9.0 and the local
`solana-ds` source at `e306aec` (2026-12-01). The DS's own rules win over
this page where they differ: `node_modules/@solana/ui/docs/` and the
DS's `AGENTS.md`.

Contents: [checklist](#per-area-checklist) ·
[components](#components) · [icons](#icons) ·
[tokens and classes](#tokens-and-classes) · [patterns](#patterns) ·
[who builds the missing parts](#who-builds-the-missing-parts)

## Per-area checklist

| # | Step | Where |
| --- | --- | --- |
| 1 | Check every part the area uses against [Components](#components) and [Who builds the missing parts](#who-builds-the-missing-parts). If a part is F3's or F5's and has not landed, stop and say so; do not hand-roll it. A part your own area owns, you build, in `src/shared/ds/` | this page |
| 2 | Take the "before" screenshots (step 9's list) | the session's notes folder |
| 3 | Put `data-ds` on the area's outermost element; add `bg-page` or `bg-canvas` only if the area is a page of its own | the area's root component |
| 4 | Add one `@source` line for the area's folder, in path order with the rest | `src/app/styles/design-system.css` |
| 5 | Import each part from its `@solana/ui/<entry>`. Every entry this page names is already declared; add a `declare module` line only for an entry missing there | `src/types/package-exports.d.ts` |
| 6 | Swap components, icons and classes by the tables below. Nothing from `@/shared/ui`, `lucide-react`, styled-components or a legacy token class is left inside `data-ds` | the area |
| 7 | Keep every id, `aria-label`, `data-testid`, test-visible text and `reportButtonFailure` call | the area |
| 8 | `yarn test-types`, `yarn lint`, `yarn check-format`, the area's unit tests and the e2e specs that touch it | `client-v2/` |
| 9 | Screenshots, before and after, of each screen and state the area has (empty, loading, error, open popups): phone 375×812, tablet 768×1024, desktop 1440×900, in dark mode only (light mode is checked later, in a pass of its own) | the session's notes folder, `before/` and `after/` |
| 10 | Check the stacking cases in [Dialogs and portals](#dialogs-and-portals) for every popup the area opens or sits under | the running app |

`grep -nE "@/shared/ui|lucide-react|styled|muted-foreground|text-(xs|sm|base|lg)\b|rounded-(sm|md|lg|xl)\b|shadow-(sm|md|lg)\b|font-(medium|semibold|bold)\b|dark:"`
over the area's files finds most of what step 6 leaves behind.

## Components

Verdicts: **same** (the DS part does the same job), **close** (same job, with
the differences listed), **none** (no DS equivalent: F3, F5 or the owning
area [builds it](#who-builds-the-missing-parts), or the area keeps it). "Files" counts the files outside the kit
that import the part today.

Every DS part is Base UI underneath: `asChild` becomes `render={<a />}`,
Radix's `data-state="open"` becomes `data-open`, `onSelect` on a menu item
becomes `onClick`, and `Content` splits into `Portal` > `Positioner` >
`Popup`. The component pages in `node_modules/@solana/ui/docs/components/`
show the composition.

### `src/shared/ui`

| Old part | Files | DS entry | DS parts | Verdict |
| --- | --- | --- | --- | --- |
| `action-card` | 3 | `@solana/ui/card` | `Card.Root` (`render={<a />}`), `Media`, `Eyebrow`, `Title`, `Description`, `Footer`; `Card.Group` for `ActionCardGroup` | close: the whole card is the link (`render` on `Root`), no separate `ActionCardLink`; `ActionCardAction` goes in `Footer` |
| `async-button` | 35 | `@solana/ui/button` | `Button` with `loading` | close: the DS button shows the wait; the promise wiring is F3's `AsyncButton` ([Async buttons](#async-buttons)) |
| `avatar` | 1 | `@solana/ui/avatar` | `Avatar.Root`, `Image`, `Fallback` | same |
| `badge` | 7 | `@solana/ui/badge` | `Badge` (`tone`, `color`, `variant`, `size`, `dot`, `icon`) | close: `variant="destructive"` is `tone="danger"`; size defaults to `sm` |
| `brand-button` | 14 | `@solana/ui/button` | `Button variant="primary"` (the theme's primary is the brand purple) | close: the trailing play ring (`BrandButtonIcon`) and the gradient stroke have no DS part; `BrandButtonIcon` is F3's |
| `brand-icon` | 2 | none | | none: product glyphs cut from the mark; the first area that needs each adds it as an SVG |
| `bubble` | 1 | `@solana/ui/message` | `Message.Bubble` inside `Message.Group` > `Message.Stack` | close |
| `button` | 90 | `@solana/ui/button` | `Button` | close: variants and sizes below |
| `callout` | 32 | `@solana/ui/alert` | `Alert.Root` (`tone`), icon, `Alert.Title`, `Alert.Description` | close: `CalloutActions` are `sm` buttons under the description, `raised` for the main one, `ghost` for the rest |
| `checkbox` | 2 | `@solana/ui/checkbox` | `Checkbox.Root`, `Checkbox.Indicator` | same; a label beside it is `<span className="cap-trim">` |
| `code-block` | 4 | none | | none: B1 builds it (lines, numbers, header, copy) |
| `collapsible` | 12 | `@solana/ui/collapsible` | `Collapsible.Root`, `Trigger`, `Panel` | close: `CollapsibleContent` is `Panel`; `CollapsibleHeading` and `CollapsibleChevron` have no part; a stack of folds is `@solana/ui/accordion` |
| `command` | 1 | `@solana/ui/menu` or `@solana/ui/autocomplete` | `Menu.FilterProvider`, `Input`, `List`, `Item`, `Empty`; or `Autocomplete.*` for a field | close |
| `composer` | 5 | `@solana/ui/message-composer` | `MessageComposer.Root`, `Input`, `Send`, `Attach`, `Attachments`, `Start`, `End` | close: model and effort pickers are ghost `sm` `Select`s in `Start`/`End`; `ComposerBanner` is an `Alert` above it; `ComposerChip`/`ContextList` go in `Attachments` |
| `console-drawer` | 1 | none | | none: A5 builds it |
| `context-menu` | 2 | `@solana/ui/context-menu` | `ContextMenu.Root`, `Trigger`, `Portal`, `Positioner`, `Popup`, `Item`, `Separator` | close: `ContextMenuShortcut` needs F3's `Kbd` |
| `copy-button` | 18 | none in 0.2.1 | | none: F3. The local source has `CopySwap` (copy icon to a success check), not exported in 0.2.1 |
| `diagnostic` | 1 | none | | none: D2 builds it |
| `dialog` | 8 | `@solana/ui/dialog`; `@solana/ui/alert-dialog` to confirm a risky action | `Dialog.Root`, `Trigger`, `Portal`, `Backdrop`, `Viewport`, `Popup` (`size`), `Header` (`icon`, `close`, `onBack`), `Title`, `Description`, `Footer` (`layout`), `Close` | close: the header draws its own close button; see [Dialogs and portals](#dialogs-and-portals) |
| `diff` | 2 | none | | none: A6 builds it |
| `drawer` | 1 | `@solana/ui/drawer` | `Drawer.Root`, `Trigger`, `Portal`, `Backdrop`, `Viewport`, `Popup`, `Header`, `Title`, `Description`, `Content`, `Footer`, `Close` | close: Base UI's drawer, not vaul; snap points are props on `Root` |
| `drop-zone` | 2 | `@solana/ui/file-upload` | `FileUpload.Root`, `Dropzone`, `DropzoneIcon`, `Trigger`, `List`, `Item` | close |
| `dropdown-menu` | 16 | `@solana/ui/menu` | `Menu.Root`, `Trigger`, `Portal`, `Positioner`, `Popup`, `Item`, `Group`, `GroupLabel`, `Separator`, `RadioGroup`, `RadioItem`, `RadioItemIndicator`, `CheckboxItem`, `SubmenuRoot`, `SubmenuTrigger` | close: `DropdownMenuLabel` is `GroupLabel` inside a `Group`; a picked row shows its `RadioItemIndicator`, never a hand-drawn check; `DropdownMenuShortcut` needs F3's `Kbd` |
| `editor-tabs` | 3 | none | | none: A4 builds it |
| `empty` | 6 | none (`Table.Empty` is for tables only) | | none: F3 |
| `field` | 13 | `@solana/ui/field`, `@solana/ui/fieldset` | `Field.Root` (`size`), `Label`, `Description`, `Control`, `Error`, `Item`; `Fieldset.Root`, `Legend` | close: order is label, description, control, error; `FieldContent` and `FieldGroup` are a plain `flex flex-col gap-*` |
| `help-tip` | 2 | `@solana/ui/popover` | `Popover.Trigger` (`openOnHover`) on a ghost `icon` `Button`, `Popup`, `Description` | close: a tooltip never shows on tap, so a tip that must work on phones is a popover |
| `hover-card` | 0 | `@solana/ui/preview-card` | `PreviewCard.Root`, `Trigger`, `Portal`, `Positioner`, `Popup` | same; unused today |
| `icon` | 19 | `@remixicon/react` | see [Icons](#icons) | same |
| `input` | 10 | `@solana/ui/input` | `Input` (`variant` `filled` or `outlined`, `size`) inside a `Field` | close |
| `input-group` | 5 | none in 0.2.1 for a plain input | `Autocomplete.InputGroup` and `Combobox.InputGroup` exist inside those | none: the local source has `InputGroup` in its input entry; 0.2.1 does not export it. F3 |
| `kbd` | 8 | none | | none: F3 |
| `label` | 2 | `@solana/ui/field` | `Field.Label` | close: a label beside a checkbox, radio or switch is `<span className="cap-trim">` |
| `logo` | 4 | none | | none, and none needed: a brand mark is an asset; keep it |
| `marker` | 2 | `@solana/ui/chat-event` | `ChatEvent.Root`, `Text`, `Divider` | close: for a labelled line in a thread; elsewhere a `Separator` beside text |
| `menu-extras` | 10 | `@solana/ui/menu` | inside `Menu.Item` | close: `MenuItemText` is the item's text with a `type-body-xs text-subtle` line under it; `MenuNote` is a plain `type-body-xs text-subtle` line, not an item |
| `merge` | 2 | none | | none: A6 builds it |
| `message` | 1 | `@solana/ui/message` | `Message.Group`, `Stack`, `Bubble`, `Footer`, `Actions`, `Action`, `Status`, `Time`, `Thinking` | close |
| `message-scroller` | 1 | `@solana/ui/chat-thread` | `ChatThread.Root`, `Viewport`, `Content`, `JumpToLatest` | close: the DS scrolls a sent prompt to the top on its own; drop `useMessageScroller` |
| `modal` | 5 | `@solana/ui/dialog` | `Dialog.Popup` (`size`), `Header`, `Footer`, body as children | close: `ModalFrame` (the `PgView.setModal` path) moves as one, F5 |
| `native-select` | 2 | `@solana/ui/select` | `Select.Root`, `Trigger`, `Value`, `Portal`, `Positioner`, `Popup`, `List`, `Item`, `ItemText`, `ItemIndicator` | close: not the platform's own picker on phones |
| `pattern` | 1 | none | | none, and none needed: brand art behind the window; keep it |
| `popover` | 5 | `@solana/ui/popover` | `Popover.Root`, `Trigger`, `Portal`, `Positioner`, `Popup`, `Title`, `Description`, `Close`, `Arrow` | close: `PopoverAnchor` is the `anchor` prop of `Positioner` |
| `radio-group` | 3 | `@solana/ui/radio-group`, `@solana/ui/radio` | `RadioGroup`, `Radio.Root`, `Radio.Indicator` | same |
| `resizable` | 1 | none | | none, and none needed: keep `react-resizable-panels`; restyle its handle with DS tokens |
| `segmented` | 8 | `@solana/ui/toggle-group`; `@solana/ui/tabs` when the choice swaps a panel | `ToggleGroup`; `Tabs.Root`, `List`, `Tab`, `Indicator`, `Panel` | close: pick by what choosing does (DS `AGENTS.md`, "Choosing a control"); `SegmentedCount` is a `Badge` |
| `select` | 3 | `@solana/ui/select` | as `native-select` above, plus `Group`, `GroupLabel` | close: `SelectContent` is `Portal` > `Positioner` > `Popup` > `List`; `SelectLabel` is `GroupLabel` |
| `separator` | 1 | `@solana/ui/separator` | `Separator` | same |
| `setup-list` | 1 | none | | none: A2 builds it, from `@solana/ui/list` rows and `@solana/ui/progress` |
| `sheet` | 6 | `@solana/ui/drawer` | `Drawer.*` with `swipeDirection="right"` or `"left"` | close |
| `sidebar` | 8 | `@solana/ui/sidebar` | `Sidebar.Root` (`collapsed`), `Header`, `Group`, `GroupLabel`, `GroupAction`, `Item`, `Trigger`, `Section`, `SectionTrigger`, `SectionPanel`, `Footer` | close: no `Provider`, `Inset`, `useSidebar` or `MenuSkeleton`; `SidebarMenuButton` is `Sidebar.Item`; collapse state is `collapsed` and `onCollapsedChange` |
| `skeleton` | 0 | none | | none: unused outside the kit; the area that needs it builds it |
| `sonner` | 1 | `@solana/ui/toast` | `Toast.Provider`, `Portal`, `Viewport`, `Root`, `Content`, `Title`, `Description`, `Action`, `Close`; `createToastManager` | close: moves once, with the host ([Toasts](#toasts)) |
| `spinner` | 18 | `@solana/ui/spinner` | `Spinner` | same; inside a button use `loading` instead |
| `stage-empty` | 5 | none | | none: F3 (its progress bar is `@solana/ui/progress`) |
| `status-dot` | 14 | none for a bare dot | `Badge dot` is a dot with words | none: F3 |
| `stepper` | 1 | none | `@solana/ui/steps` is progress through steps, not a switch | none: A4 builds it |
| `switch` | 2 | `@solana/ui/switch` | `Switch.Root`, `Switch.Thumb` | same |
| `tag` | 11 | `@solana/ui/badge` | `Badge color="<family>"` (decorative colour, not a tone) | close: levels map to colour families |
| `terminal` | 0 | none | | unused; the terminal moves in F4 |
| `textarea` | 1 | `@solana/ui/textarea` | `Textarea` inside a `Field` | same |
| `tooltip` | 14 | `@solana/ui/tooltip` | `Tooltip.Root`, `Trigger`, `Portal`, `Positioner`, `Popup`, `Arrow` | close: `TooltipContent` is `Portal` > `Positioner` > `Popup`; see [Tooltips](#tooltips) |

`Button` variants and sizes:

| Old `variant` | DS `variant` | Old `size` | DS |
| --- | --- | --- | --- |
| `default` | `primary`, once per view; `secondary` for the rest | `xs` | `size="xs"` |
| `secondary` | `secondary` | `sm` | `size="sm"` |
| `outline` | `tertiary` (`raised` on a grey surface) | `default` | no `size` (`md`) |
| `ghost` | `ghost` | `lg` | `size="lg"` |
| `hover` | `ghost` | `icon`, `icon-sm`, `icon-xs`, `icon-lg` | `icon={<RiXLine />}` with `size` `md`, `sm`, `xs`, `lg`, and an `aria-label` |
| `destructive` | `danger` | | |
| `link` | `Link` from `@solana/ui/link` | | |

Icons go in `startIcon`, `endIcon` or `icon`, never as children; padding set
by hand to line a ghost button up is `trim="start"` or `"end"`.

### `src/components`

Legacy components the UI still imports. Behaviour-only ones (no look of
their own) stay as they are.

| Old component | Files | DS entry | Verdict |
| --- | --- | --- | --- |
| `CodeBlock` | 1 | none | none: B1's `CodeBlock` |
| `Delayed`, `Dnd`, `ErrorBoundary`, `FadeIn`, `Img`, `Svg` | 1 to 6 | none needed | keep: behaviour, not look. `FadeIn` keeps its timing until the motion roles replace it in its area |
| `Editor`, `EditorWithTabs`, `Tabs`, `Terminal` | 1 to 3 | none | none: F4 and the editor area |
| `Icons` (`Github`, `QuestionMark`, `ExportFile`) | 5 | `@remixicon/react` | same: `icon(RiGithubLine, RiGithubFill)`, `icon(RiQuestionLine, RiQuestionFill)`, `icon(RiFileUploadLine, RiFileUploadFill)` |
| `ImportButton` | 1 | `@solana/ui/file-upload` | close: `FileUpload.Root` with a `Trigger` rendered as a `Button` |
| `Input` (styled-components) | 12 | `@solana/ui/input` in `@solana/ui/field` | close: its error look is `Field.Error` and `data-invalid` |
| `LangIcon` | 4 | none | keep: file-type marks are assets |
| `Link` | 8 | `@solana/ui/link` | same |
| `Loading` (`SpinnerWithBg`, `AppLoading`, `Skeleton`) | 11 | `@solana/ui/spinner` | close: `SpinnerWithBg` is a centred `Spinner`; `AppLoading` (the boot screen) stays; `Skeleton` is none |
| `Markdown` | 8 | none | none: B1 builds it, in the DS's type and prose tokens |
| `Resizable` | 1 | none | keep, as `resizable` above |
| `SearchBar` | 3 | `@solana/ui/autocomplete` (any text) or `@solana/ui/combobox` (pick from the list) | close |
| `Tutorial`, `Wallet` | 3 each | none | product widgets: their own area tasks |
| `UploadArea` | 1 | `@solana/ui/file-upload` | close: `FileUpload.Dropzone` |
| `Card`, `FilePicker`, `ResponsiveItems`, `Topbar` | 0 | | unused outside themselves |

### In the local source but not in 0.2.1

Do not copy these from `solana-ds` into the app; wait for a release that
exports them, or build the Playground part as
[Who builds the missing parts](#who-builds-the-missing-parts) says.

| Local source | What it is | In 0.2.1 |
| --- | --- | --- |
| `InputGroup` (in `ds/components/input`) | the field drawn round an icon or logo and an `Input` | no |
| `CopySwap` (`copy-swap.tsx`) | copy icon that turns to a success check, with a live region | no |
| `TickerIcon` (`ticker.tsx`) | an icon and label that change one after the other | no |
| `PropertyList` (`property-list/`) | a label and its value per row, editable in place | no |
| `utilities` | the docs page of utilities | docs only |

`thinking-mark`, `trace`, `scroll-edges`, `follow-trigger` and `ordered` are
in 0.2.1's `dist/` but are not entry points: the components use them, apps
don't.

## Icons

### The rule

| Case | Write | Why |
| --- | --- | --- |
| An icon with distinct Line and Fill glyphs | `const PinIcon = icon(RiPushpinLine, RiPushpinFill)` once at module top, from `@solana/ui/icon` | follows the theme's `icons.style` (Line today); the DS's CSS hides the other glyph |
| An icon in `ALWAYS_LINE` (every arrow and chevron, download, upload, external link, refresh, swap, sign in and out, expand and collapse, search, copy, the spinner) | `RiArrowDownSLine` directly | `icon()` returns Line for these anyway |
| An icon whose two glyphs are the same (`RiAddLine`, `RiSubtractLine`, `RiCheckLine`, `RiCloseLine`, `RiMenuLine`) or that has one glyph (`RiHashtag`, `RiLink`) | the Line, or the one glyph, directly | nothing to switch |
| The tone icon of an `Alert` or a `Toast` (`RiInformationFill`, `RiCheckboxCircleFill`, `RiAlertFill`, `RiErrorWarningFill`) | the Fill directly | the DS's own Alert, Toast and Amount Input do this: feedback marks are always Fill |
| A status icon anywhere else (a badge, a message status) | `icon(RiErrorWarningLine, RiErrorWarningFill)` | follows the theme, as the DS's Badge and Message do |
| An icon Remix lacks | an SVG, 24×24 viewBox, `currentColor` | DS `AGENTS.md`: never a second icon package |

So the Not found page's `RiErrorWarningFill` inside a danger `Alert` is right.

Sizes: a DS part sizes its own icons. For your own, `size-4` is
`size-icon-sm` (16), `size-3` `size-icon-xs` (12), `size-5` `size-icon-md`
(20), `size-6` `size-icon-lg` (24); colour comes from the text
(`text-subtle` for a standalone icon). Decorative icons get `aria-hidden`.

Traps:

- `icon()` renders both glyphs and leaves the hiding to the DS's CSS, which
  applies only inside `data-ds` and Base UI portals. Outside them both glyphs
  show. Never use an `icon()` in a part that is not moved.
- `LucideIcon` as a prop type is `RemixiconComponentType` from
  `@remixicon/react`.

### Lucide to Remix

Every Lucide icon the app imports (the `…Icon` aliases folded in), with how
many files import it.

| Lucide | Files | Remix |
| --- | --- | --- |
| `Anchor` | 1 | `icon(RiAnchorLine, RiAnchorFill)` |
| `ArrowDown` | 3 | `RiArrowDownLine` (always Line) |
| `ArrowLeft` | 5 | `RiArrowLeftLine` (always Line) |
| `ArrowRight` | 5 | `RiArrowRightLine` (always Line) |
| `ArrowUp` | 2 | `RiArrowUpLine` (always Line) |
| `ArrowUpRight` | 7 | `RiArrowRightUpLine` (always Line) |
| `Axe` | 2 | **none**: a custom SVG, by the first area that needs it |
| `BookOpen` | 3 | `icon(RiBookOpenLine, RiBookOpenFill)` |
| `Bug` | 1 | `icon(RiBugLine, RiBugFill)` |
| `Check` | 28 | `RiCheckLine` (same glyph) |
| `ChevronDown` | 15 | `RiArrowDownSLine` (always Line) |
| `ChevronLeft` | 5 | `RiArrowLeftSLine` (always Line) |
| `ChevronRight` | 11 | `RiArrowRightSLine` (always Line) |
| `ChevronUp` | 3 | `RiArrowUpSLine` (always Line) |
| `ChevronsLeft` | 1 | `RiArrowLeftDoubleLine` (always Line) |
| `ChevronsRight` | 1 | `RiArrowRightDoubleLine` (always Line) |
| `ChevronsUpDown` | 1 | `RiExpandUpDownLine` (always Line) |
| `Circle` | 1 | `icon(RiCircleLine, RiCircleFill)` |
| `CircleAlert` | 4 | `icon(RiErrorWarningLine, RiErrorWarningFill)` |
| `CircleCheck` | 6 | `icon(RiCheckboxCircleLine, RiCheckboxCircleFill)` |
| `CircleHelp` | 2 | `icon(RiQuestionLine, RiQuestionFill)` |
| `CirclePlay` | 1 | `icon(RiPlayCircleLine, RiPlayCircleFill)` |
| `CircleStop` | 1 | `icon(RiStopCircleLine, RiStopCircleFill)` |
| `CircleUserRound` | 2 | `icon(RiAccountCircleLine, RiAccountCircleFill)` |
| `CircleX` | 6 | `icon(RiCloseCircleLine, RiCloseCircleFill)` |
| `Clock` | 3 | `icon(RiTimeLine, RiTimeFill)` |
| `Code` | 1 | `icon(RiCodeLine, RiCodeFill)` |
| `CodeXml` | 1 | `icon(RiCodeSSlashLine, RiCodeSSlashFill)` |
| `Coins` | 1 | `icon(RiCoinsLine, RiCoinsFill)` |
| `Compass` | 1 | `icon(RiCompass3Line, RiCompass3Fill)` |
| `Copy` | 8 | `RiFileCopyLine` (always Line) |
| `CornerDownLeft` | 1 | `RiCornerDownLeftLine` (always Line) |
| `Download` | 3 | `RiDownloadLine` (always Line) |
| `Droplet` | 2 | `icon(RiDropLine, RiDropFill)` |
| `Droplets` | 1 | `icon(RiDropLine, RiDropFill)` |
| `Ellipsis` | 6 | `icon(RiMoreLine, RiMoreFill)` |
| `EllipsisVertical` | 2 | `icon(RiMore2Line, RiMore2Fill)` |
| `Eraser` | 1 | `icon(RiEraserLine, RiEraserFill)` |
| `Expand` | 1 | `RiExpandDiagonalLine` (always Line) |
| `ExternalLink` | 11 | `RiExternalLinkLine` (always Line) |
| `Eye` | 2 | `icon(RiEyeLine, RiEyeFill)` |
| `File` | 1 | `icon(RiFileLine, RiFileFill)` |
| `FileCode` | 3 | `icon(RiFileCodeLine, RiFileCodeFill)` |
| `FileCode2` | 1 | `icon(RiFileCodeLine, RiFileCodeFill)` |
| `FileJson` | 2 | `icon(RiBracesLine, RiBracesFill)` |
| `FilePlus` | 3 | `icon(RiFileAddLine, RiFileAddFill)` |
| `FilePlus2` | 1 | `icon(RiFileAddLine, RiFileAddFill)` |
| `Files` | 2 | `icon(RiFileCopy2Line, RiFileCopy2Fill)` |
| `FlaskConical` | 4 | `icon(RiFlaskLine, RiFlaskFill)` |
| `FoldHorizontal` | 1 | `RiContractLeftRightLine` (always Line) |
| `Folder` | 5 | `icon(RiFolderLine, RiFolderFill)` |
| `FolderInput` | 1 | `icon(RiFolderDownloadLine, RiFolderDownloadFill)` |
| `FolderOutput` | 1 | `icon(RiFolderUploadLine, RiFolderUploadFill)` |
| `FolderPlus` | 2 | `icon(RiFolderAddLine, RiFolderAddFill)` |
| `Frown` | 3 | `icon(RiEmotionUnhappyLine, RiEmotionUnhappyFill)` |
| `Globe` | 1 | `icon(RiGlobalLine, RiGlobalFill)` |
| `GraduationCap` | 4 | `icon(RiGraduationCapLine, RiGraduationCapFill)` |
| `Grid3x3` | 1 | `icon(RiGridLine, RiGridFill)` |
| `Hammer` | 2 | `icon(RiHammerLine, RiHammerFill)` |
| `Hand` | 1 | `RiHand` (one glyph) |
| `HandCoins` | 1 | `icon(RiHandCoinLine, RiHandCoinFill)` |
| `HardDrive` | 1 | `icon(RiHardDrive2Line, RiHardDrive2Fill)` |
| `Hash` | 1 | `RiHashtag` (one glyph) |
| `History` | 2 | `icon(RiHistoryLine, RiHistoryFill)` |
| `Info` | 12 | `icon(RiInformationLine, RiInformationFill)` |
| `KeyRound` | 1 | `icon(RiKey2Line, RiKey2Fill)` |
| `Keyboard` | 1 | `icon(RiKeyboardLine, RiKeyboardFill)` |
| `Landmark` | 1 | `icon(RiBankLine, RiBankFill)` |
| `Lightbulb` | 1 | `icon(RiLightbulbLine, RiLightbulbFill)` |
| `Link` | 1 | `RiLink` (one glyph) |
| `ListChecks` | 1 | `RiListCheck3` (one glyph) |
| `ListFilter` | 1 | `icon(RiFilter3Line, RiFilter3Fill)` |
| `Loader2` | 2 | `RiLoader4Line` (always Line) |
| `LoaderCircle` | 1 | `RiLoader4Line` (always Line) |
| `Lock` | 3 | `icon(RiLockLine, RiLockFill)` |
| `LogIn` | 1 | `RiLoginBoxLine` (always Line) |
| `LogOut` | 2 | `RiLogoutBoxRLine` (always Line) |
| `Map` | 1 | `icon(RiMapLine, RiMapFill)` |
| `MemoryStick` | 2 | `icon(RiRam2Line, RiRam2Fill)` |
| `Menu` | 1 | `RiMenuLine` (same glyph) |
| `MessageCircle` | 1 | `icon(RiChat1Line, RiChat1Fill)` |
| `MessageSquare` | 3 | `icon(RiMessage2Line, RiMessage2Fill)` |
| `Minimize2` | 1 | `RiCollapseDiagonalLine` (always Line) |
| `Minus` | 1 | `RiSubtractLine` (same glyph) |
| `Monitor` | 1 | `icon(RiComputerLine, RiComputerFill)` |
| `MousePointerClick` | 1 | `icon(RiCursorLine, RiCursorFill)` |
| `OctagonX` | 1 | `icon(RiSpam3Line, RiSpam3Fill)` |
| `Palette` | 1 | `icon(RiPaletteLine, RiPaletteFill)` |
| `PanelLeft` | 3 | `icon(RiSideBarLine, RiSideBarFill)` |
| `PanelLeftClose` | 1 | `icon(RiSideBarLine, RiSideBarFill)` |
| `PanelRightClose` | 1 | `icon(RiLayoutRightLine, RiLayoutRightFill)` |
| `PenLine` | 1 | `icon(RiEditLine, RiEditFill)` |
| `Pencil` | 3 | `icon(RiPencilLine, RiPencilFill)` |
| `Pin` | 4 | `icon(RiPushpinLine, RiPushpinFill)` |
| `PinOff` | 4 | `icon(RiUnpinLine, RiUnpinFill)` |
| `Play` | 5 | `icon(RiPlayLine, RiPlayFill)` |
| `Plug` | 1 | `icon(RiPlugLine, RiPlugFill)` |
| `Plus` | 8 | `RiAddLine` (same glyph) |
| `Receipt` | 1 | `icon(RiReceiptLine, RiReceiptFill)` |
| `Rocket` | 3 | `icon(RiRocketLine, RiRocketFill)` |
| `RotateCcw` | 1 | `RiResetLeftLine` (always Line) |
| `RotateCw` | 1 | `RiRefreshLine` (always Line) |
| `Search` | 5 | `RiSearchLine` (always Line) |
| `Send` | 4 | `icon(RiSendPlaneLine, RiSendPlaneFill)` |
| `Settings` | 2 | `icon(RiSettings3Line, RiSettings3Fill)` |
| `Share` | 4 | `RiShareBoxLine` (always Line) |
| `Share2` | 1 | `icon(RiShareLine, RiShareFill)` |
| `ShieldCheck` | 1 | `icon(RiShieldCheckLine, RiShieldCheckFill)` |
| `SkipForward` | 1 | `icon(RiSkipForwardLine, RiSkipForwardFill)` |
| `SlidersVertical` | 1 | `icon(RiEqualizerLine, RiEqualizerFill)` |
| `Square` | 2 | `icon(RiStopLine, RiStopFill)` |
| `SquareTerminal` | 1 | `icon(RiTerminalBoxLine, RiTerminalBoxFill)` |
| `Star` | 1 | `icon(RiStarLine, RiStarFill)` |
| `Swords` | 1 | `icon(RiSwordLine, RiSwordFill)` |
| `Terminal` | 2 | `icon(RiTerminalLine, RiTerminalFill)` |
| `Trash2` | 4 | `icon(RiDeleteBinLine, RiDeleteBinFill)` |
| `TreePine` | 1 | `icon(RiTreeLine, RiTreeFill)` |
| `TriangleAlert` | 12 | `icon(RiAlertLine, RiAlertFill)` |
| `Undo2` | 1 | `RiArrowGoBackLine` (always Line) |
| `UnfoldHorizontal` | 1 | `RiExpandLeftRightLine` (always Line) |
| `UnfoldVertical` | 1 | `RiExpandUpDownLine` (always Line) |
| `Unplug` | 1 | `RiLinkUnlink` (one glyph) |
| `Upload` | 2 | `RiUploadLine` (always Line) |
| `Vault` | 1 | `icon(RiSafe2Line, RiSafe2Fill)` |
| `Wallet` | 7 | `icon(RiWallet3Line, RiWallet3Fill)` |
| `Waves` | 1 | `icon(RiWaterFlashLine, RiWaterFlashFill)` |
| `Wrench` | 1 | `icon(RiToolsLine, RiToolsFill)` |
| `X` | 14 | `RiCloseLine` (same glyph) |
| `Zap` | 1 | `icon(RiFlashlightLine, RiFlashlightFill)` |

`Loader2`, `LoaderCircle`: inside a button use `loading`; on its own use
`Spinner`, not the icon.

### The product's `Icon` names

`<Icon name="…" />` from `@/shared/ui/icon` maps a name to a Lucide glyph.
Inside a moved area, import the Remix icon instead.

| `name` | Lucide today | Remix |
| --- | --- | --- |
| `write` | `CodeXml` | `icon(RiCodeSSlashLine, RiCodeSSlashFill)` |
| `build` | `Hammer` | `icon(RiHammerLine, RiHammerFill)` |
| `deploy` | `Rocket` | `icon(RiRocketLine, RiRocketFill)` |
| `interact` | `MousePointerClick` | `icon(RiCursorLine, RiCursorFill)` |
| `idle` | `Circle` | `icon(RiCircleLine, RiCircleFill)` |
| `running` | `LoaderCircle` | `RiLoader4Line` (always Line) |
| `success` | `CircleCheck` | `icon(RiCheckboxCircleLine, RiCheckboxCircleFill)` |
| `warning` | `TriangleAlert` | `icon(RiAlertLine, RiAlertFill)` |
| `error` | `CircleX` | `icon(RiCloseCircleLine, RiCloseCircleFill)` |
| `info` | `Info` | `icon(RiInformationLine, RiInformationFill)` |
| `add` | `Plus` | `RiAddLine` (same glyph) |
| `check` | `Check` | `RiCheckLine` (same glyph) |
| `copy` | `Copy` | `RiFileCopyLine` (always Line) |
| `edit` | `Pencil` | `icon(RiPencilLine, RiPencilFill)` |
| `delete` | `Trash2` | `icon(RiDeleteBinLine, RiDeleteBinFill)` |
| `more` | `Ellipsis` | `icon(RiMoreLine, RiMoreFill)` |
| `more-vertical` | `EllipsisVertical` | `icon(RiMore2Line, RiMore2Fill)` |
| `search` | `Search` | `RiSearchLine` (always Line) |
| `share` | `Share` | `RiShareBoxLine` (always Line) |
| `link` | `Link` | `RiLink` (one glyph) |
| `external` | `ArrowUpRight` | `RiArrowRightUpLine` (always Line) |
| `download` | `Download` | `RiDownloadLine` (always Line) |
| `upload` | `Upload` | `RiUploadLine` (always Line) |
| `import` | `FolderInput` | `icon(RiFolderDownloadLine, RiFolderDownloadFill)` |
| `export` | `FolderOutput` | `icon(RiFolderUploadLine, RiFolderUploadFill)` |
| `refresh` | `RotateCw` | `RiRefreshLine` (always Line) |
| `clear` | `Eraser` | `icon(RiEraserLine, RiEraserFill)` |
| `run` | `Play` | `icon(RiPlayLine, RiPlayFill)` |
| `stop` | `Square` | `icon(RiStopLine, RiStopFill)` |
| `test` | `FlaskConical` | `icon(RiFlaskLine, RiFlaskFill)` |
| `fix` | `Wrench` | `icon(RiToolsLine, RiToolsFill)` |
| `airdrop` | `Droplet` | `icon(RiDropLine, RiDropFill)` |
| `pin` | `Pin` | `icon(RiPushpinLine, RiPushpinFill)` |
| `unpin` | `PinOff` | `icon(RiUnpinLine, RiUnpinFill)` |
| `show` | `Eye` | `icon(RiEyeLine, RiEyeFill)` |
| `back` | `ArrowLeft` | `RiArrowLeftLine` (always Line) |
| `forward` | `ArrowRight` | `RiArrowRightLine` (always Line) |
| `chevron-left` | `ChevronLeft` | `RiArrowLeftSLine` (always Line) |
| `chevron-right` | `ChevronRight` | `RiArrowRightSLine` (always Line) |
| `chevron-up` | `ChevronUp` | `RiArrowUpSLine` (always Line) |
| `chevron-down` | `ChevronDown` | `RiArrowDownSLine` (always Line) |
| `menu` | `Menu` | `RiMenuLine` (same glyph) |
| `sidebar` | `PanelLeft` | `icon(RiSideBarLine, RiSideBarFill)` |
| `file` | `File` | `icon(RiFileLine, RiFileFill)` |
| `files` | `Files` | `icon(RiFileCopy2Line, RiFileCopy2Fill)` |
| `folder` | `Folder` | `icon(RiFolderLine, RiFolderFill)` |
| `new-file` | `FilePlus` | `icon(RiFileAddLine, RiFileAddFill)` |
| `new-folder` | `FolderPlus` | `icon(RiFolderAddLine, RiFolderAddFill)` |
| `terminal` | `SquareTerminal` | `icon(RiTerminalBoxLine, RiTerminalBoxFill)` |
| `assistant` | `MessageSquare` | `icon(RiMessage2Line, RiMessage2Fill)` |
| `wallet` | `Wallet` | `icon(RiWallet3Line, RiWallet3Fill)` |
| `account` | `CircleUserRound` | `icon(RiAccountCircleLine, RiAccountCircleFill)` |
| `settings` | `Settings` | `icon(RiSettings3Line, RiSettings3Fill)` |
| `help` | `CircleHelp` | `icon(RiQuestionLine, RiQuestionFill)` |
| `history` | `History` | `icon(RiHistoryLine, RiHistoryFill)` |
| `time` | `Clock` | `icon(RiTimeLine, RiTimeFill)` |
| `lock` | `Lock` | `icon(RiLockLine, RiLockFill)` |
| `sign-out` | `LogOut` | `RiLogoutBoxRLine` (always Line) |

`brand-icon`'s six glyphs (`home`, `new`, `tutorial`, `programs`, `search`,
`profile`) are cut from the mark: the first area that needs each adds it as
an SVG, except `search`,
which is `RiSearchLine`.

## Tokens and classes

Inside `data-ds` use only DS tokens. The legacy sheet is global, so a legacy
class still draws there and nothing fails: review catches it. Colour,
background and border utilities drop the token's category (`text-strong`,
`bg-elevated`, `border-default`). No hex, `rgb()`, palette classes
(`bg-zinc-800`) or opacity modifiers (`bg-error/10`): a translucent fill is
a semantic token.

### Colour

| Old | DS | Note |
| --- | --- | --- |
| `text-foreground`, `text-[var(--text-primary)]`, `text-popover-foreground`, `text-card-foreground`, `text-sidebar-foreground`, `text-accent-foreground`, `text-sidebar-accent-foreground` | `text-strong` | the area's text already is; write it only to override |
| `text-muted-foreground`, `text-[var(--text-secondary)]`, `text-subtle` | `text-subtle` | secondary text: subtitles, metadata, times, empty states |
| placeholder-only or hint text | `text-muted` | below 3:1; nothing anyone needs to read |
| `text-primary`, `text-brand-purple`, `text-primary-ink`, `text-brand-ink` | `text-brand` | a link is `Link`, or `text-link` |
| `text-destructive`, `text-error`, `text-error-ink` | `text-danger` | |
| `text-success`, `text-warning`, `text-info` and their `-ink` | `text-success`, `text-warning`, `text-info` | `-strong` and `-subtle` exist too |
| `text-primary-foreground` | `text-on-primary` | text on a primary fill |
| `text-background` (on `bg-foreground`) | `text-inverse-strong` | on `bg-inverse` |
| `bg-background`, `bg-surface-base` | nothing, or `bg-page` / `bg-canvas` | an area sits on the frame's surface |
| `bg-card`, `bg-surface-panel`, `bg-sidebar` | `bg-elevated` | a card or panel; `Card` draws it |
| `bg-popover` | nothing | DS popups draw `bg-overlay` or `bg-floating` |
| `bg-muted`, `bg-secondary`, `bg-surface`, `bg-surface-raised`, `bg-accent`, `bg-sidebar-accent` | `bg-emphasized` | a grey well or fill; selected: `bg-emphasized-selected` |
| `bg-surface-hover`, `hover:bg-accent` | `hover:bg-elevated-hover` or `hover:bg-emphasized-hover` | the hover of the fill it sits on |
| `bg-surface-well` | `bg-sunken` | |
| `bg-input` | nothing | `Input` draws `bg-field` |
| `bg-primary`, `bg-brand-purple` | `bg-primary` (action), `bg-brand-subtle` (a tint) | |
| `bg-destructive`, `bg-error`, `bg-error/10` | `bg-danger-muted` (a tint), `bg-danger` (an action) | |
| `bg-success`, `bg-warning`, `bg-info` and their `/10` tints | `bg-success-muted`, `bg-warning-muted`, `bg-info-muted`; `-strong` for a solid fill | |
| `bg-foreground` | `bg-inverse` | |
| `bg-black/50`, `bg-backdrop` | nothing | `Backdrop` parts draw `bg-scrim` |
| `bg-brand-green`, `text-brand-green` | `bg-green-muted`, `text-green` | a decorative family, not success |
| `border-border`, `border-input`, `border-sidebar-border`, `border-border-strong` | `border-default` | every edge and outline |
| `border-b border-border` between rows, `divide-border` | `border-separator`, `divide-separator` | a line between things |
| `border-primary`, `ring-primary` (selected) | `border-default-selected` | |
| `border-destructive`, `border-error`, `ring-destructive` | `border-danger` | DS fields take `data-invalid` from `Field` |
| `focus-visible:ring-2 ring-ring`, `outline-ring`, `ring-3` | `focus-visible:focus-ring` (controls), `focus:focus-ring` (text fields), `focus-ring-inset` (inside a clip) | DS parts draw their own |

### Text

Sizes at the default level (desktop; phones step up on their own, so no
`max-md:` overrides).

| Old | px | DS |
| --- | --- | --- |
| `text-xs`, `text-[0.75rem]`, `text-[0.6875rem]` | 11, 12 | `type-body-xs` (13) |
| `text-caption`, `text-[0.8125rem]`, `text-[0.8rem]` | 13 | `type-body-xs`: a second line, metadata, a tooltip |
| `text-sm`, `text-[0.875rem]` | 14 | `type-body-sm`, the base; `type-body-sm-strong` for a title that is not a heading |
| `text-control`, `text-[0.9375rem]` | 15 | nothing in a DS control; on a control-like element of your own, `type-control-md` |
| `font-label` with a size, on a field label or menu row | 14 | `type-label-md` |
| `text-body`, `text-base`, `text-[1rem]` | 16 | `type-body-md` only for reading text (prose, a chat message); product text is `type-body-sm` |
| `text-title`, `text-lg`, `text-[1.0625rem]`, `text-[1.125rem]` | 17, 18 | `type-heading-lg` (a section, panel or dialog title) |
| `text-display`, `text-2xl`, `text-[1.75rem]` | 24, 28 | `type-heading-xl` (an app page title) |
| `text-[clamp(…)]` | | `type-display-*`, landing and hero only |
| `text-code`, `font-mono`, `font-pg-code` | 13 | `type-mono-code` for code; `type-mono-sm` for an id or hash; an address is `Address` |
| a group label over rows | | `type-body-xs-strong text-subtle` |
| `font-read`, `font-normal` | 320, 400 | nothing: the type utility sets the weight |
| `font-act`, `font-medium`, `font-semibold`, `font-bold` | 440 to 700 | the type utility's `-strong` form (`type-body-sm-strong`, `type-control-sm-strong`) |
| `font-heading`, `font-headline`, `font-sans` | | nothing: `type-heading-*` and `type-body-*` set the font |
| `text-left`, `text-right` | | `text-start`, `text-end` (RTL) |

### Radius, shadow, spacing, size

| Old | DS | Note |
| --- | --- | --- |
| `rounded-control`, `rounded-lg`, `rounded-md` on a control | `rounded-control` (8), `rounded-control-sm` (6, controls up to 32px) | DS controls draw their own |
| `rounded-panel`, `rounded-xl`, `rounded-[12px]` | `rounded-card` (12) | |
| `rounded-card`, `rounded-2xl` | `rounded-overlay` (16) | dialogs and sheets draw it |
| `rounded-sm`, `rounded-[4px]` on a row | `rounded-item` (4) | |
| `rounded-full` | `rounded-full` | |
| `shadow-sm`, `shadow-md`, `shadow-lg`, `shadow-panel`, `shadow-modal`, `shadow-composer` | `shadow-elevation-1` to `-5` | popups are level 3 and draw it themselves; a raised surface needs no border |
| `ring-1 ring-foreground/10` as an edge | nothing on an elevated surface (its shadow has an edge), else `border border-default` | |
| `p-1.5`, `gap-1.5` | `p-2xs`, `gap-2xs` (6) | steps follow the theme's density |
| `p-2`, `gap-2` | `p-xs`, `gap-xs` (8) | |
| `p-2.5` | `p-sm` (10) | |
| `p-3`, `gap-3` | `p-md`, `gap-md` (12) | |
| `p-4`, `gap-4` | `p-lg`, `gap-lg` (16) | |
| `p-5` | `p-xl` (20) | |
| `p-6` | `p-2xl` (24) | |
| `p-8` | `p-3xl` (32) | |
| `p-10` | `p-4xl` (40) | |
| `p-0.5`, `p-1`, `gap-1` | unchanged | 4px and under stay numbers |
| `space-y-*`, `space-x-*` | `flex flex-col gap-*` | steps are for padding, margin and gap |
| `px-*` / `pl-*` / `ml-*` | `px-*` / `ps-*` / `ms-*` | logical sides |
| buttons side by side | `gap-2xs` | DS `AGENTS.md`, "Gaps between things" |
| a row of a list | `py-row` | or `List` |
| `h-8`, `h-9`, `h-10` on a control-like element | `h-control-sm` (32), `h-control-md` (36), `h-control-lg` (40) | with `px-control-*` and `type-control-*` |
| `size-4` on an icon | `size-icon-sm` | see [Icons](#icons) |
| `max-w-sm`, `max-w-md`, `max-w-lg` | `max-w-[24rem]`, `max-w-[28rem]`, `max-w-[32rem]` if you meant the old widths | the DS names are containers: see the traps |
| the frame's sizes (`h-bar`, `h-head`, `w-rail`, `p-inset`, `gap-gap`) | unchanged until the frame moves | the area fits the frame around it |
| `animate-in fade-in`, `animate-rise`, `animate-pop`, `ease-*` | nothing on a DS part; a role (`[transition:height_var(--motion-collapse-in)]`) on your own | never a duration of your own |

### Traps: one name, two meanings

The DS sheet comes second, so inside `data-ds` the DS's rule wins where both
sheets define a name. Where only the legacy sheet does, the legacy rule still
draws.

| Class | Outside `data-ds` | Inside |
| --- | --- | --- |
| `bg-primary` | shadcn's `--primary` | the DS primary action fill, with `bg-primary-hover` |
| `bg-secondary` | an opaque grey surface | the DS secondary button's translucent fill |
| `text-subtle` | `--text-tertiary` | `content/subtle`, the secondary text colour |
| `text-muted` | shadcn's muted background colour, as text | `content/muted`, placeholder text under 3:1 |
| `text-success`, `text-warning`, `text-info` | the legacy feedback colours | the DS's |
| `rounded-sm`, `-md`, `-lg`, `-xl`, `-2xl` | 4, 6, 8, 12, 16px | 8, 12, 16, 20, 24px |
| `rounded-card` | 16px | 12px |
| `font-medium`, `font-bold` | 500, 700 | 450, 500 |
| `font-heading` | Stack Sans Headline | the DS's heading role |
| `max-w-sm`, `-md`, `-lg`, `w-sm`, `w-md`, `w-lg` | 384, 448, 512px | 640, 960, 1200px containers |
| `w-max` | `max-content` | 1400px; content width is `w-fit` or `w-[max-content]` |
| `bg-neutral` | not defined | the neutral action fill, near white in dark mode |
| `text-caption` | 13px metadata | not a DS class (the legacy rule draws); `type-caption` is tracked caps over a group, not metadata |
| `dark:` | `.dark` on `<html>` | the DS compilation has no `dark` variant of its own, so its `dark:` is Tailwind's `prefers-color-scheme` and follows the OS, not the app. Never write `dark:` in an area |
| `border` alone | 1px in the legacy border colour | 1px, colour not the DS's: always add `border-default` or `border-separator` |
| `text-sm`, `text-xs`, `shadow-md`, `leading-*`, `tracking-*`, `bg-zinc-*` | Tailwind's | cleared in the DS, so the legacy rule draws: wrong size or shade, and no error |

## Patterns

### Async buttons

One way: `AsyncButton` from `@/shared/ds/async-button`, which F3 builds on
`@solana/ui/button`. It keeps the old one's contract: `onClick` may return a
promise, the button shows `loading` until it settles, a second press does
nothing meanwhile, `onError` takes the failure, and `loadingText` keeps the
width.

```tsx
<AsyncButton
  variant="ghost"
  onClick={() => PgRouter.navigate(path)}
  onError={reportButtonFailure("open the page")}
>
  Go home
</AsyncButton>
```

- `CopyButton` does the same for a copy (F3, same folder).
- The DS `Button`'s `loading` keeps the button focusable and its fill as it
  is; `disabled` wins over it. Pass `loading` yourself only for a wait known
  elsewhere.
- The Not found page's hand-rolled `useState` and `try`/`finally` is the
  thing this replaces; F3 moves it onto `AsyncButton`. Do not copy it.

### Dialogs and portals

| Case | What happens | Rule |
| --- | --- | --- |
| A DS popup (Menu, Select, Popover, Tooltip, Dialog, Drawer, Toast) | renders into Base UI's `<div data-base-ui-portal>` at the end of `body`, which is a scope root | no `container`, no `data-ds` on it |
| A legacy Radix popup opened from inside a moved area | portals to `body`, outside every scope, and keeps the old look | the area is not moved until its popups are |
| Stacking | legacy overlays use `z-50`; DS layers use `z-overlay` (1000), `z-floating` (1100), `z-toast` (1200), `z-tooltip` (1300) | a DS popup always sits over a legacy one; a legacy popup opened from a DS dialog sits under it, out of sight |
| A DS popup opened from inside a legacy Radix dialog, sheet or popover | the Radix layer counts a press in the Base UI portal as outside, and its focus trap pulls focus back | an overlay moves together with everything that opens from it |
| Dialogs opened through `PgView.setModal` | `ModalHost` draws `ModalFrame`, a legacy Radix dialog, round the area's content | move such a dialog only once F5's DS `ModalFrame` exists; the frame changes once for the 30 files that call it |
| `closeOpenLayers` (`shared/lib/close-open-layers.ts`) | finds open Radix layers only | F3 teaches it Base UI's open popups |
| Focus | Base UI moves focus in, traps it in modal popups, and returns it to the trigger | keep `initialFocus` and `finalFocus` where the old code set focus by hand |

Check each case the area hits in the running app, with an old-kit overlay
still open where one can be.

### Tooltips

- `Tooltip.Root` > `Trigger` > `Portal` > `Positioner` > `Popup`. The text
  is `type-body-xs` on `bg-inverse`; the DS draws it.
- The old `TooltipProvider` in `src/app/App.tsx` serves Radix tooltips only.
  F3 adds a `Tooltip.Provider` beside it, so DS tooltips share one delay;
  areas add none of their own.
- An icon-only button keeps its `aria-label`; the tooltip only shows it. A
  tooltip on a disabled button needs `focusableWhenDisabled`.
- Tooltips never show on tap. A hint that phones need is a `Popover`.

### Toasts

- Areas keep calling `PgView.setToast`; never `sonner` or `Toast` directly.
- `ToastHost` (`widgets/overlays`) moves to `@solana/ui/toast` once, in its
  own task, with a toast manager it owns. Until then a toast renders inside
  sonner's toaster, outside every scope, so a toast's content stays on the
  old kit even when the area that sends it has moved.
- After the move: tone icons are Fill (see [Icons](#icons)), errors go out
  with `priority: "high"`, and what the user must act on belongs in the
  page, not a toast.

### Forms and fields

```tsx
<Field.Root name="rpc" invalid={!!error}>
  <Field.Label>RPC endpoint</Field.Label>
  <Field.Description>Used for every request from this tab.</Field.Description>
  <Input placeholder="https://" />
  <Field.Error match={!!error}>{error}</Field.Error>
</Field.Root>
```

- Order: label, description, control, error. No `size`: fields are `md`.
- `Field.Error` replaces red text and `FieldError`; it is announced with the
  control.
- Several fields under one heading: `Fieldset.Root` with `Fieldset.Legend`.
- A form that validates and shows server errors: `@solana/ui/form`.
- Inside a dialog, the form's submit is a `Button type="submit"` in
  `Dialog.Footer`.

### Light and dark

- `applyThemeMode` sets both `.dark` (legacy) and `data-mode` (DS) on
  `<html>`; the DS tokens switch on their own. An area writes no mode code
  and no `dark:` classes.
- A colour that differs by mode is a token, never a pair of classes.
- Check every screen in dark mode (checklist step 9). Light mode comes from
  the DS's tokens and is checked later, across all moved areas, in a pass of
  its own; an area session does not check it.
- The editor and terminal themes are F4's, not an area's.

## Who builds the missing parts

Playground parts with no DS equivalent in 0.2.1, built from DS parts and
tokens. All of them live in `src/shared/ds/` (`@/shared/ds/<name>`), one file
per part, with an `@source` line for the folder, so a later area can reuse a
part an earlier one built.

### F3: the shared basics

| Part | Replaces | Used by (files) | Built from |
| --- | --- | --- | --- |
| `AsyncButton` | `async-button` | 35 | `Button` `loading` |
| `CopyButton` | `copy-button` | 18 | `Button`, `Tooltip`; the copied check as `CopySwap` does |
| `Tooltip.Provider` at the root, Base UI layers in `closeOpenLayers` | | app-wide | `Tooltip.Provider` |
| `StatusDot` | `status-dot` | 14 | tokens (`bg-success-strong`…) |
| `Kbd` | `kbd`, menu shortcuts | 8 | tokens, `type-mono-xs` |
| `Empty` | `empty` | 6 | icon, heading, `type-body-sm text-subtle`, `Button` |
| `StageEmpty` | `stage-empty` | 5 | `Empty`, `Progress`, `Badge` |
| `InputGroup` | `input-group` | 5 | `Input`; the local source has one, 0.2.1 does not export it |
| `BrandButtonIcon` | the play ring in `brand-button` | 5 | an SVG; `BrandButton` itself becomes `Button variant="primary"` |

### F5: the DS dialog frame

| Part | Replaces | Used by (files) | Built from |
| --- | --- | --- | --- |
| `ModalFrame` (DS) | `ModalFrame` round `PgView.setModal` | 30 | `Dialog` |

An area whose dialogs open through `PgView.setModal` waits for F5.

### Built by the area that owns them

The area builds the part when it moves, in `src/shared/ds/` and by the same
rules as F3's, then uses it.

| Part | Replaces | Area that builds it | Built from |
| --- | --- | --- | --- |
| `SetupList` | `setup-list` | A2, Get set up checklist | `List`, `Progress` |
| `Stepper`, `EditorTabs` | `stepper`, `editor-tabs` | A4, stage bar, stepper and editor head | `ToggleGroup` or `Tabs`, `StatusDot`; the `Tabs` look |
| `ConsoleDrawer` | `console-drawer` | A5, console drawer | tokens; `Collapsible` |
| `Diff`, `Merge` | `diff`, `merge` | A6, sync banner and conflict resolver | tokens, `type-mono-code` |
| `Diagnostic` | `diagnostic` | D2, Build stage | tokens, `type-mono-code` |
| `Markdown`, `CodeBlock` | `components/Markdown`, `code-block`, `components/CodeBlock` | B1, assistant thread; the tutorial cards reuse them after B1 | `type-body-md` and the prose tokens, `type-mono-code`, `CopyButton`, `Link` |
| Icons as SVGs | `brand-icon` (5 of 6), Lucide `Axe` | whichever area first needs each one | 24×24, `currentColor` |
