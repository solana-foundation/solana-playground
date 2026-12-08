import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { globBase } from "../../quality-spec-tests/scripts/spec-tests.mjs";
import {
  CONFIG_FILE,
  readConfig,
  rootAbove,
} from "../../quality-shared/scripts/config.mjs";
import {
  fixtureConfig,
  tempRoots,
  writeAll,
} from "../../quality-shared/scripts/fixture.mjs";

const ENCODING = "utf8";
const VITEST_GROUP = "vitest";
// vitest's own configuration file, in the folder of the config's vitest test group
const VITEST_CONFIG_FILE = "vitest.config.ts";
const FORMAT = {
  noInclude: (file) => `no include array in ${file}`,
  differs: (file) =>
    `the ${VITEST_GROUP} test group of ${CONFIG_FILE} differs from the include of ${file}: copy the include into ${CONFIG_FILE}`,
  missing: `${CONFIG_FILE} names paths that do not exist: change them in ${CONFIG_FILE}`,
};

const ROOT = await rootAbove(path.dirname(fileURLToPath(import.meta.url)));
const config = await readConfig(ROOT);

describe("quality.config.json", () => {
  it("copies the include globs of the vitest configuration into its vitest test group", async () => {
    const group = config.layout.tests.find((g) => g.name === VITEST_GROUP);
    const vitestConfig = path.posix.join(group.dir, VITEST_CONFIG_FILE);
    const text = await fs.readFile(path.join(ROOT, vitestConfig), ENCODING);
    const include = /\binclude:\s*\[([^\]]*)\]/.exec(text)?.[1];
    assert.ok(include, FORMAT.noInclude(vitestConfig));
    const globs = Array.from(include.matchAll(/"([^"]*)"/g), (m) => m[1]);
    assert.deepEqual(group.include, globs, FORMAT.differs(vitestConfig));
  });

  it("names only paths that exist", async () => {
    const { layout } = config;
    const paths = [
      layout.client,
      layout.gates,
      layout.checks,
      layout.excludeList,
      layout.reviewer,
      ...layout.shrinkOnly,
      layout.manualRegister.path,
      ...Object.values(layout.specs),
      ...layout.tests.flatMap((g) =>
        g.include.map((glob) => path.posix.join(g.dir, globBase(glob)))
      ),
      ...layout.importGraph.roots.map((r) => path.posix.join(layout.client, r)),
      layout.importGraph.layers,
    ];
    const missing = [];
    for (const p of paths) {
      await fs.access(path.join(ROOT, p)).catch(() => missing.push(p));
    }
    assert.deepEqual(missing, [], FORMAT.missing);
  });
});

describe("reading quality.config.json", () => {
  const nextRoot = tempRoots("quality-config-");
  const KEY = "limits.coupling";

  it("rejects a configuration without limits.coupling, naming the file and the key", async () => {
    const root = await nextRoot();
    await writeAll(root, {
      [CONFIG_FILE]: JSON.stringify(fixtureConfig({ limits: {} })),
    });
    await assert.rejects(readConfig(root), (e) => {
      assert.ok(e.message.includes(CONFIG_FILE), e.message);
      assert.ok(e.message.includes(KEY), e.message);
      return true;
    });
  });
});
