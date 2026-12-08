import { PgCommon } from "../utils/common";
import type { TupleFiles } from "../utils/explorer";
import type { Framework, FrameworkParam } from "../utils/framework";
import { fetchTemplateFiles, getProgramManifest } from "./template";

/** The framework's conversion into the playground layout */
type Import = NonNullable<FrameworkParam<string>["import"]>;

/**
 * Read a template as a new project's files: in the playground layout, with
 * the program crate's manifest, unchanged, as the root `Cargo.toml`. The
 * unstable build server picks the template by that file, byte for byte.
 * Here, not in `convertToPlaygroundCommon`: an import keeps no manifest, so
 * an imported repository's own never reaches the build server.
 *
 * @param load the framework's `import`
 * @returns a function taking the template's name, `<framework>-<version>`
 */
const fetchTemplateWith =
  (load: Import) =>
  async (name: string): Promise<TupleFiles> => {
    const templateFiles = await fetchTemplateFiles(name);
    const { convertToPlayground } = await load();
    const files = await convertToPlayground(templateFiles);
    return [...files, ["Cargo.toml", getProgramManifest(templateFiles)]];
  };

/**
 * Create a framework with inferred types.
 *
 * @param framework framework to create
 * @returns the framework with inferred types
 */
export const createFramework = <N extends string>(
  framework: FrameworkParam<N>
) => {
  const kebabName = PgCommon.toKebabFromTitle(framework.name);
  const folderPath = `./${kebabName}/`;
  framework.getDefaultFiles ??= () => import(folderPath + "files");
  framework.versions ??= [];
  framework.unstableVersions ??= [];
  // A stable version starts from the one `files` module; an unstable one is
  // its template from `server/templates`
  framework.getTemplateFiles ??= async (version) => {
    if (framework.versions?.includes(version)) {
      const getDefaultFiles = framework.getDefaultFiles;
      if (!getDefaultFiles) throw new Error(`${framework.name} has no files`);
      const { files } = await getDefaultFiles();
      return files;
    }
    if (framework.unstableVersions?.includes(version)) {
      const load = framework.import;
      if (!load) throw new Error(`${framework.name} has no import`);
      return await fetchTemplateWith(load)(`${kebabName}-${version}`);
    }
    throw new Error(`${framework.name} has no version ${version}`);
  };
  framework.import ??= () => import(folderPath + "import");
  framework.export ??= async () => {
    const { convertFromPlayground } = await import(folderPath + "export");
    const { default: readme } = await import(folderPath + "export.md");
    return { convertFromPlayground, readme };
  };

  return framework as Framework<N>;
};

if (import.meta.vitest) {
  const { describe, it, expect, vi } = import.meta.vitest;

  describe("frameworks/create", () => {
    const FILES: [string, string][] = [["src/lib.rs", "// lib"]];
    const MANIFEST = '[package]\nname = "test"\n';
    const make = () =>
      createFramework({
        name: "Test",
        description: "",
        language: "Rust",
        icon: "",
        getIsCurrent: () => false,
        versions: ["1.0.0"],
        unstableVersions: ["0.9.0"],
        getDefaultFiles: async () => ({ files: FILES }),
        import: async () => ({
          convertToPlayground: (files: TupleFiles) =>
            files.flatMap(([path, content]): TupleFiles => {
              const src = /src\/.*\.rs$/.exec(path)?.[0];
              return src ? [[src, content]] : [];
            }),
        }),
      });

    /** Serves `/templates/test-0.9.0/` with a workspace and a program crate */
    const serveTemplate = () => {
      const served: Record<string, string> = {
        "/templates/test-0.9.0/paths.json": JSON.stringify([
          "Cargo.toml",
          "program/Cargo.toml",
          "program/src/lib.rs",
        ]),
        "/templates/test-0.9.0/Cargo.toml": "[workspace]",
        "/templates/test-0.9.0/program/Cargo.toml": MANIFEST,
        "/templates/test-0.9.0/program/src/lib.rs": "// template",
      };
      return vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        const body = served[String(url)];
        return body === undefined
          ? new Response("", { status: 404 })
          : new Response(body);
      });
    };

    it("starts a listed version from the framework's files", async () => {
      expect(await make().getTemplateFiles("1.0.0")).toEqual(FILES);
    });

    it("starts an unstable version from its template, its program manifest at the root", async () => {
      const fetched = serveTemplate();

      expect(await make().getTemplateFiles("0.9.0")).toEqual([
        ["src/lib.rs", "// template"],
        ["Cargo.toml", MANIFEST],
      ]);
      expect(fetched).toHaveBeenCalledWith("/templates/test-0.9.0/paths.json");
    });

    it("starts a stable version without fetching a template", async () => {
      const fetched = serveTemplate();

      await make().getTemplateFiles("1.0.0");

      expect(fetched).not.toHaveBeenCalled();
    });

    it("refuses a version the framework does not list", async () => {
      await expect(make().getTemplateFiles("2.0.0")).rejects.toThrow(
        "Test has no version 2.0.0"
      );
    });
  });
}
