/**
 * The window sizes the tests draw in, one per class of `use-viewport`;
 * `viewports.e2e.spec.ts` holds each on its side of `LAYOUT_BREAKPOINTS`. A
 * test about a width of its own, such as the line itself, spells it out.
 */
export const PHONE = { width: 390, height: 844 };
export const TABLET = { width: 834, height: 1112 };
export const DESK = { width: 1280, height: 800 };
export const WIDE_DESK = { width: 1440, height: 900 };
/**
 * The narrowest common window whose code area, beside the open navigation
 * and assistant, is wide enough (1100 px) to dock the project tree; a spec
 * that drives the docked tree's column sets it with `test.use`
 */
export const DOCK_DESK = { width: 1920, height: 1080 };
/** A desktop window shorter than a tall dialog */
export const SHORT_DESK = { width: DESK.width, height: 400 };
/** What a phone shows with its on-screen keyboard open */
export const KEYBOARD_OPEN = { width: PHONE.width, height: 480 };
/** A phone view too short for a scrolling list and the controls under it */
export const SHORT_PHONE = { width: PHONE.width, height: 400 };
/** The visible part of the page after iOS zooms into a focused field: narrower than the layout and off its left edge */
export const ZOOMED_VIEW = { x: 50, y: 120, width: 300, height: 400 };
