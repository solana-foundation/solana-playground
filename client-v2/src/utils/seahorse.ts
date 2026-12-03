import type { TupleFiles } from "./explorer/types";

/**
 * An import of a Seahorse repository (spec `project-without-program`):
 * Seahorse was removed from the Playground (OpenSpec `remove-seahorse`)
 */
export const SEAHORSE_REFUSED =
  "Seahorse programs are no longer supported. Playground opens Anchor and native Rust programs.";

/**
 * Why Build refuses a Seahorse project the user already has (spec
 * `client-v2-layout`, a Seahorse project opens but does not build)
 */
export const SEAHORSE_BUILD_REFUSED =
  "Seahorse is no longer supported, so this project can't be built here. Your files are kept: Export downloads them.";

/**
 * Whether the files hold a Seahorse program: a Python file importing
 * Seahorse's prelude, the test the removed Seahorse framework used. Kept
 * after its removal so a Seahorse repository is refused by name rather than
 * imported as the Anchor workspace it wraps, and so Build can say why a saved
 * Seahorse project no longer builds. A module of its own, with no imports,
 * so the build command's tests, which mock the utils barrel, still run it.
 *
 * @param files the files, in any layout
 * @returns whether a Seahorse program is among them
 */
export const isSeahorse = (files: TupleFiles) =>
  files.some(
    ([path, content]) =>
      path.endsWith(".py") && content.includes("seahorse.prelude")
  );
