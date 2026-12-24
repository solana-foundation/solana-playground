// The build server answers 200 whether or not the program compiled, so its
// `stderr` is the only signal. One declaration for the client and
// `scripts/server-smoke.mjs`, which loads no TypeScript in its tests.

/**
 * Whether a build's `stderr` reports a failed compile.
 *
 * @param {string} stderr
 * @returns {boolean}
 */
export const isCompileFailed = (stderr) =>
  stderr.includes("error: could not compile");
