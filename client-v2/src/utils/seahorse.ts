import type { TupleFiles } from "./explorer/types";

/**
 * Why an import of a Seahorse repository is refused (spec
 * `project-without-program`): the Playground builds no Seahorse programs
 */
export const SEAHORSE_REFUSED =
  "Seahorse programs are no longer supported. Playground opens Anchor and native Rust programs.";

/**
 * Why Build refuses a Seahorse project the user already has (spec
 * `client-v2-layout`, a Seahorse project opens but does not build)
 */
export const SEAHORSE_BUILD_REFUSED =
  "Seahorse is no longer supported, so this project can't be built here. Your files are kept: Export downloads them.";

/** The error Build throws instead of sending a Seahorse project */
export const seahorseBuildError = () =>
  Object.assign(new Error(SEAHORSE_BUILD_REFUSED), { unsupported: true });

/**
 * Whether a rejected build was refused as unsupported rather than failed. By
 * shape, since a command's error reaches the flow unwrapped but untyped.
 */
export const isUnsupportedBuild = (err: unknown) =>
  (err as { unsupported?: unknown } | null | undefined)?.unsupported === true;

/**
 * Whether the files hold a Seahorse program: a Python file importing
 * Seahorse's prelude. This is how a Seahorse repository is refused by name
 * rather than imported as the Anchor workspace it wraps, and how Build tells
 * a saved Seahorse project from one it can build. A module of its own, with no imports,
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
