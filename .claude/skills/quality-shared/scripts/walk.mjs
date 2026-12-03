/** The file walk of the quality scripts. */
import fs from "fs/promises";
import path from "path";

const SKIPPED_DIRS = new Set(["node_modules", "build"]);
const FORMAT = {
  noRoot: (dir) => `${dir} does not exist`,
};

/** The files under `root` that `pick` accepts, outside {@link SKIPPED_DIRS} and the folders `skip` accepts; throws when `root` is missing */
export const walk = async (root, pick, skip = () => false) => {
  const visit = async (dir) => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (e) {
      // A configured root that is missing is a wrong path; a folder below it can go between readdir calls
      if (e.code !== "ENOENT") throw e;
      if (dir === root) throw new Error(FORMAT.noRoot(dir), { cause: e });
      return [];
    }
    const found = [];
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name) && !skip(full)) {
          found.push(...(await visit(full)));
        }
      } else if (pick(full)) {
        found.push(full);
      }
    }
    return found;
  };
  return visit(root);
};
