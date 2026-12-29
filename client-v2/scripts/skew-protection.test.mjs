import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { deploymentQuery, pinLazyFiles } from "./skew-protection.mjs";

const require = createRequire(import.meta.url);
const webpack = require("webpack");
const MiniCssExtractPlugin = require("mini-css-extract-plugin");

const ID = "dpl_7Gw5ZMBpQA8h9GF832KGp7nwbuh3";
const QUERY = `?dpl=${ID}`;

describe("deploymentQuery", () => {
  for (const [title, env, expected] of [
    [
      "names the deployment when Skew Protection is on",
      { VERCEL_SKEW_PROTECTION_ENABLED: "1", VERCEL_DEPLOYMENT_ID: ID },
      QUERY,
    ],
    ["is empty outside Vercel", {}, ""],
    ["is empty while Skew Protection is off", { VERCEL_DEPLOYMENT_ID: ID }, ""],
    [
      "is empty for a build that has no deployment yet",
      { VERCEL_SKEW_PROTECTION_ENABLED: "1", VERCEL_DEPLOYMENT_ID: "" },
      "",
    ],
  ]) {
    it(title, () => {
      assert.equal(deploymentQuery(env), expected);
    });
  }
});

/** The smallest wasm module: the magic number and the version */
const EMPTY_WASM = Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);

const SOURCES = {
  "main.js":
    'import("./lazy.js"); new Worker(new URL("./worker.js", import.meta.url));',
  "lazy.js":
    'import "./lazy.css"; import "./empty.wasm"; import url from "./image.png"; export default url;',
  "lazy.css": '@font-face { font-family: a; src: url("./font.ttf"); }',
  "font.ttf": "font",
  "image.png": "image",
  "worker.js": "postMessage(1);",
  "empty.wasm": EMPTY_WASM,
};

const cssPlugin = () =>
  new MiniCssExtractPlugin({
    filename: "static/css/[name].[contenthash:8].css",
    chunkFilename: "static/css/[name].[contenthash:8].chunk.css",
  });

/** The names CRA's production build gives its files, over a small app with one of each lazy file */
const configFor = ({ dir, cache, plugins }) => ({
  cache,
  plugins,
  mode: "production",
  context: dir,
  entry: "./main.js",
  output: {
    path: path.join(dir, "build"),
    publicPath: "/",
    filename: "static/js/[name].[contenthash:8].js",
    chunkFilename: "static/js/[name].[contenthash:8].chunk.js",
    assetModuleFilename: "static/media/[name].[hash][ext]",
  },
  experiments: { asyncWebAssembly: true },
  module: {
    rules: [
      {
        test: /\.css$/,
        use: [MiniCssExtractPlugin.loader, require.resolve("css-loader")],
      },
      { test: /\.(ttf|png)$/, type: "asset/resource" },
    ],
  },
});

const run = (config) =>
  new Promise((resolve, reject) => {
    webpack(config, (error, stats) => {
      if (error) reject(error);
      else if (stats.hasErrors())
        reject(new Error(stats.toString("errors-only")));
      else resolve();
    });
  });

describe("pinLazyFiles", () => {
  let dir;

  /** Builds the app pinned with `query`; the emitted files' paths, and their text by kind */
  const build = async (cache, query) => {
    const config = configFor({ dir, cache, plugins: [cssPlugin()] });
    pinLazyFiles(query, config);
    fs.rmSync(config.output.path, { recursive: true, force: true });
    await run(config);
    const files = fs
      .readdirSync(config.output.path, { recursive: true })
      .filter((file) => path.extname(file));
    const textOf = (pattern) =>
      files
        .filter((file) => pattern.test(file))
        .map((file) =>
          fs.readFileSync(path.join(config.output.path, file), "utf8")
        )
        .join("\n");
    return { files, js: textOf(/\.js$/), css: textOf(/\.css$/) };
  };

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "skew-"));
    for (const [name, content] of Object.entries(SOURCES)) {
      fs.writeFileSync(path.join(dir, name), content);
    }
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("requests every lazy file from the deployment that built it", async () => {
    const { files, js, css } = await build(false, QUERY);
    assert.ok(js.includes(`.chunk.js${QUERY}`), "a JS chunk");
    assert.ok(js.includes(`.chunk.css${QUERY}`), "a CSS chunk");
    assert.ok(js.includes(`.module.wasm${QUERY}`), "a wasm module");
    assert.match(js, /\.png\?dpl=dpl_/);
    assert.match(css, /\.ttf\?dpl=dpl_/);
    assert.doesNotMatch(js, /\.(js|css|wasm|png)"/, "a request without the id");
    // The query is part of the request, never of a file's name on disk
    assert.deepEqual(
      files.filter((file) => file.includes("?")),
      []
    );
    // The worker is a chunk, so the chunks' template names it
    const worker = files.find((file) =>
      fs
        .readFileSync(path.join(dir, "build", file), "utf8")
        .includes("postMessage(1)")
    );
    assert.match(worker, /\.chunk\.js$/);
    for (const kind of [/\.chunk\.js$/, /\.chunk\.css$/, /\.wasm$/, /\.ttf$/]) {
      assert.ok(
        files.some((file) => kind.test(file)),
        `the build emits ${kind}`
      );
    }
  });

  it("keeps no id of the deployment that filled the cache", async () => {
    // As CRA's: a version of its own, in a folder Vercel restores
    const cache = () => ({
      type: "filesystem",
      version: "env",
      cacheDirectory: path.join(dir, "cache"),
    });
    await build(cache(), "?dpl=dpl_old");
    const { js, css } = await build(cache(), QUERY);
    assert.match(css, /\.ttf\?dpl=dpl_7Gw5/);
    assert.doesNotMatch(js + css, /dpl_old/);
  });

  it("adds no query to a build without a deployment", async () => {
    const { js, css } = await build(false, "");
    assert.ok(js.includes(".chunk.js"));
    assert.doesNotMatch(js + css, /dpl=/);
  });

  it("fails when CRA's CSS plugin is gone", () => {
    const config = configFor({ dir, cache: false, plugins: [] });
    assert.throws(() => pinLazyFiles(QUERY, config), /MiniCssExtractPlugin/);
  });
});
