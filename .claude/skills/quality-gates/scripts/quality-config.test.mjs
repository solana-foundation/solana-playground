import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { globBase } from "../../quality-spec-tests/scripts/spec-tests.mjs";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const CONFIG_FILE = "quality.config.json";
const VITEST_CONFIG = "client-v2/vitest.config.ts";

const config = JSON.parse(
  await fs.readFile(path.join(ROOT, CONFIG_FILE), "utf8")
);

describe("quality.config.json", () => {
  it("copies the include globs of the vitest configuration into its vitest test group", async () => {
    const text = await fs.readFile(path.join(ROOT, VITEST_CONFIG), "utf8");
    const include = /\binclude:\s*\[([^\]]*)\]/.exec(text)?.[1];
    assert.ok(include, `no include array in ${VITEST_CONFIG}`);
    const globs = Array.from(include.matchAll(/"([^"]*)"/g), (m) => m[1]);
    const group = config.layout.tests.find((g) => g.name === "vitest");
    assert.deepEqual(
      group?.include,
      globs,
      `the vitest test group of ${CONFIG_FILE} differs from the include of ${VITEST_CONFIG}: copy the include into ${CONFIG_FILE}`
    );
  });

  it("names only paths that exist", async () => {
    const { layout } = config;
    const paths = [
      layout.client,
      layout.gates,
      layout.checks,
      layout.excludeList,
      layout.manualRegister,
      ...Object.values(layout.specs),
      ...layout.tests.flatMap((g) =>
        g.include.map((glob) => path.posix.join(g.dir, globBase(glob)))
      ),
      ...layout.importGraph.roots.map((r) => path.posix.join(layout.client, r)),
    ];
    const missing = [];
    for (const p of paths) {
      await fs.access(path.join(ROOT, p)).catch(() => missing.push(p));
    }
    assert.deepEqual(
      missing,
      [],
      `${CONFIG_FILE} names paths that do not exist: change them in ${CONFIG_FILE}`
    );
  });
});
