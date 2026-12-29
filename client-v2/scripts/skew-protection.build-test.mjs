// `skew-protection.test.mjs` pins a small app; only the real bundle shows that `craco.config.js` pins this one
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { deploymentQuery } from "./skew-protection.mjs";

const STATIC = path.join(import.meta.dirname, "..", "build", "static");
const query = deploymentQuery(process.env);

const textOf = (kind) => {
  const dir = path.join(STATIC, kind);
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith(`.${kind}`))
    .map((file) => fs.readFileSync(path.join(dir, file), "utf8"))
    .join("\n");
};

/** What follows each `pattern` in `text`, up to the end of the URL */
const queriesAfter = (pattern, text) => [
  ...new Set(
    [...text.matchAll(new RegExp(`${pattern}([^"')]*)["')]`, "g"))].map(
      ([, rest]) => rest
    )
  ),
];

describe("the built bundle's lazy files", () => {
  const js = textOf("js");
  const css = textOf("css");
  for (const [kind, pattern, text] of [
    ["JS chunks", String.raw`"\.chunk\.js`, js],
    ["CSS chunks", String.raw`"\.chunk\.css`, js],
    ["wasm", String.raw`"\.module\.wasm`, js],
    ["fonts", String.raw`/static/media/[^"')?]+\.woff2`, css],
  ]) {
    it(`${kind} carry the query of the build's deployment, or none`, () => {
      assert.deepEqual(
        queriesAfter(pattern, text),
        [query],
        "run the test with the build's VERCEL_SKEW_PROTECTION_ENABLED and VERCEL_DEPLOYMENT_ID"
      );
    });
  }
});
