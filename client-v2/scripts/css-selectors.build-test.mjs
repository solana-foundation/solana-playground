// cssnano's selector minifier drops the argument of a nested `:has(…)`, and a browser discards the whole rule
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const CSS_DIR = path.join(import.meta.dirname, "..", "build", "static", "css");
/** A functional pseudo-class with no argument; `\:has` is part of a class name */
const NO_ARGUMENT = /(?<!\\):(?:has|is|not|where)(?![\w(\\-])/;

test("every functional pseudo-class in the built CSS keeps its argument", async () => {
  const files = (await fs.readdir(CSS_DIR)).filter((f) => f.endsWith(".css"));
  assert.notEqual(files.length, 0, `no CSS in ${CSS_DIR}`);

  const broken = [];
  for (const file of files) {
    const css = await fs.readFile(path.join(CSS_DIR, file), "utf8");
    for (const [, selector] of css.matchAll(/([^{}]+)\{/g)) {
      if (NO_ARGUMENT.test(selector)) broken.push(`${file}: ${selector}`);
    }
  }
  assert.equal(
    broken.length,
    0,
    `the browser discards these rules (minifySelectors in craco.config.js):\n${broken.join(
      "\n"
    )}`
  );
});
