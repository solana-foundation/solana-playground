// Copy the project templates the frameworks can start from into `public/`.
//
// A port of upstream's `client/scripts/generate-templates.mjs`: each template
// is served at `/templates/<name>/`, with a `paths.json` listing its files, so
// the New project dialog can fetch one with no server route. Only the
// templates named `<framework>-<version>` after a folder under
// `src/frameworks/` are copied: `legacy`, and templates of frameworks the
// client has no module for, would be bundled for nothing.

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Every file under `dir`, as `/`-separated paths relative to it, sorted.
 *
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
const filePathsUnder = async (dir) => {
  const entries = await fsp.readdir(dir, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(dir, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join("/")
    )
    .sort();
};

/**
 * Replace `out` with the templates of `serverTemplates` a framework folder of
 * `frameworks` names, each with its `paths.json`.
 *
 * @param {string} serverTemplates `server/templates`
 * @param {string} frameworks `src/frameworks`
 * @param {string} out `public/templates`
 */
export async function generateTemplates(serverTemplates, frameworks, out) {
  const frameworkNames = (
    await fsp.readdir(frameworks, { withFileTypes: true })
  )
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const templates = (await fsp.readdir(serverTemplates)).filter((name) =>
    frameworkNames.some((framework) => name.startsWith(`${framework}-`))
  );

  await fsp.rm(out, { recursive: true, force: true });
  for (const template of templates) {
    const from = path.join(serverTemplates, template);
    const to = path.join(out, template);
    await fsp.cp(from, to, { recursive: true });
    await fsp.writeFile(
      path.join(to, "paths.json"),
      JSON.stringify(await filePathsUnder(from))
    );
  }
}

const CLIENT_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

// realpath on both sides: a symlinked path to this file must still run
if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) ===
    fs.realpathSync(fileURLToPath(import.meta.url))
) {
  await generateTemplates(
    path.join(CLIENT_PATH, "..", "server", "templates"),
    path.join(CLIENT_PATH, "src", "frameworks"),
    path.join(CLIENT_PATH, "public", "templates")
  );
}
