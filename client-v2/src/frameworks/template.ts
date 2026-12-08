import { PgCommon } from "../utils/common";
import type { TupleFiles } from "../utils/explorer";

/** Where `scripts/generate-templates.mjs` puts the templates in `public/` */
const TEMPLATES_PATH = "/templates";

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/**
 * Fetch a template's files in its own layout, as upstream's
 * `PgTemplate.getFiles` did: its `paths.json`, then every file it lists.
 *
 * @param name the template's folder in `server/templates`, `<framework>-<version>`
 * @returns the template's files, by their paths in the template
 */
export const fetchTemplateFiles = async (name: string): Promise<TupleFiles> => {
  const templatePath = PgCommon.joinPaths(TEMPLATES_PATH, name);
  // `fetchText`, not `fetchJSON`: it fails on a missing file, where the dev
  // server answers with the app shell
  const paths: unknown = JSON.parse(
    await PgCommon.fetchText(PgCommon.joinPaths(templatePath, "paths.json"))
  );
  if (!isStringArray(paths)) {
    throw new Error(`The template ${name} has no list of its files`);
  }
  const contents = await Promise.all(
    paths.map((path) =>
      PgCommon.fetchText(PgCommon.joinPaths(templatePath, path))
    )
  );
  return paths.map((path, i) => [path, contents[i]]);
};

/** The folder a path sits in, with its trailing `/`; `""` at the root */
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

/**
 * Get the program crate's manifest: the one `Cargo.toml` with a `src/` folder
 * beside it. A workspace manifest has none.
 *
 * @param files a template's files, in its own layout
 * @throws when no manifest, or more than one, has a `src/` beside it
 * @returns the manifest's text, unchanged
 */
export const getProgramManifest = (files: TupleFiles) => {
  const manifests = files.filter(([path]) => {
    if (path !== "Cargo.toml" && !path.endsWith("/Cargo.toml")) return false;
    const src = `${folderOf(path)}src/`;
    return files.some(([other]) => other.startsWith(src));
  });
  if (manifests.length !== 1) {
    throw new Error(
      `A template needs one program manifest, found ${manifests.length}`
    );
  }
  return manifests[0][1];
};

if (import.meta.vitest) {
  const { describe, it, expect, vi } = import.meta.vitest;

  describe("frameworks/template", () => {
    it("fetches the files paths.json lists", async () => {
      const served: Record<string, string> = {
        "/templates/native-5.1.0/paths.json": '["program/src/lib.rs"]',
        "/templates/native-5.1.0/program/src/lib.rs": "// native",
      };
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        const body = served[String(url)];
        return body === undefined
          ? new Response("", { status: 404 })
          : new Response(body);
      });

      expect(await fetchTemplateFiles("native-5.1.0")).toEqual([
        ["program/src/lib.rs", "// native"],
      ]);
    });

    it("takes the manifest with a src folder beside it, not the workspace's", () => {
      expect(
        getProgramManifest([
          ["Cargo.toml", "[workspace]"],
          ["programs/program/Cargo.toml", "[package]\n"],
          ["programs/program/src/lib.rs", ""],
        ])
      ).toBe("[package]\n");
    });

    it("takes a root manifest beside a root src", () => {
      expect(
        getProgramManifest([
          ["Cargo.toml", "[package]"],
          ["src/lib.rs", ""],
        ])
      ).toBe("[package]");
    });

    it("refuses a template with no program manifest", () => {
      expect(() => getProgramManifest([["Cargo.toml", "[workspace]"]])).toThrow(
        "A template needs one program manifest, found 0"
      );
    });
  });
}
