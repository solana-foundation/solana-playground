import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { generateTemplates } from "./generate-templates.mjs";

/** Writes `files` (relative path -> text) under `root` */
const writeTree = async (root, files) => {
  for (const [file, text] of Object.entries(files)) {
    const filePath = path.join(root, file);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, text);
  }
};

/** A server templates folder, a frameworks folder and an output folder */
const fixture = async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "templates-"));
  const server = path.join(root, "server");
  const frameworks = path.join(root, "frameworks");
  const out = path.join(root, "public", "templates");
  await writeTree(server, {
    "anchor-0.30.1/Cargo.toml": "[workspace]",
    "anchor-0.30.1/programs/program/Cargo.toml": "[package]",
    "anchor-0.30.1/programs/program/src/lib.rs": "// anchor",
    "native-5.1.0/program/src/lib.rs": "// native",
    "legacy/Cargo.toml": "[workspace]",
    "pinocchio-0.12.0/program/src/lib.rs": "// pinocchio",
  });
  await fs.mkdir(path.join(frameworks, "anchor"), { recursive: true });
  await fs.mkdir(path.join(frameworks, "native"), { recursive: true });
  await writeTree(out, { "stale/paths.json": "[]" });
  return { server, frameworks, out };
};

test("copies the templates a framework folder names, each with its paths", async () => {
  const { server, frameworks, out } = await fixture();

  await generateTemplates(server, frameworks, out);

  assert.deepEqual((await fs.readdir(out)).sort(), [
    "anchor-0.30.1",
    "native-5.1.0",
  ]);
  assert.deepEqual(
    JSON.parse(
      await fs.readFile(path.join(out, "anchor-0.30.1", "paths.json"), "utf8")
    ),
    ["Cargo.toml", "programs/program/Cargo.toml", "programs/program/src/lib.rs"]
  );
  assert.equal(
    await fs.readFile(
      path.join(out, "anchor-0.30.1", "programs/program/src/lib.rs"),
      "utf8"
    ),
    "// anchor"
  );
});
