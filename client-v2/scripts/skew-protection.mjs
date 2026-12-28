/**
 * Pins the files a page loads later to the deployment that built it.
 *
 * A deploy replaces every hashed file, so a tab opened before it asks for
 * names that are gone (HOO-3079). Vercel's Skew Protection serves such a
 * request from the tab's own deployment when the URL carries its id as
 * `?dpl=`, until the project's maximum age passes. `vercel.json` sets no
 * framework preset, so nothing adds the id for us:
 * https://vercel.com/docs/skew-protection
 */

/**
 * The query that names this build's deployment, or `""` outside Vercel, while
 * Skew Protection is off, and for a local `vercel build`, whose deployment
 * does not exist yet.
 *
 * @param {Record<string, string | undefined>} env the build's environment
 * @returns {string}
 */
export const deploymentQuery = (env) =>
  env.VERCEL_SKEW_PROTECTION_ENABLED === "1" && env.VERCEL_DEPLOYMENT_ID
    ? `?dpl=${env.VERCEL_DEPLOYMENT_ID}`
    : "";

/**
 * Adds `query` to the URL of every lazy file: JS chunks and the workers built
 * as chunks, CSS chunks, media and wasm. webpack drops a query from the name
 * it writes to disk. Entry files stay as they are: the page that names them is
 * always the current release's.
 *
 * @param {string} query from `deploymentQuery`
 * @param {import("webpack").Configuration} webpackConfig CRA's, changed in place
 */
export const pinLazyFiles = (query, webpackConfig) => {
  if (!query) return;

  const css = webpackConfig.plugins.find(
    (plugin) => plugin.constructor.name === "MiniCssExtractPlugin"
  );
  if (!css) {
    throw new Error("skew protection: expected CRA's MiniCssExtractPlugin");
  }
  css.options.chunkFilename += query;

  const { output, cache } = webpackConfig;
  output.chunkFilename += query;
  output.assetModuleFilename += query;
  // webpack's own default, which it fills in only after this
  output.webassemblyModuleFilename = `[hash].module.wasm${query}`;

  // Cached CSS holds the media URLs of the build that cached it
  if (cache?.type === "filesystem") cache.version += query;
};
