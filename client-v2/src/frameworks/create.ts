import { PgCommon } from "../utils/common";
import type { Framework, FrameworkParam } from "../utils/framework";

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
  // Every version starts from the one `files` module until a framework ships a
  // template per version
  framework.getTemplateFiles ??= async (version) => {
    if (!framework.versions?.includes(version)) {
      throw new Error(`${framework.name} has no version ${version}`);
    }
    const getDefaultFiles = framework.getDefaultFiles;
    if (!getDefaultFiles) throw new Error(`${framework.name} has no files`);
    const { files } = await getDefaultFiles();
    return files;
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
  const { describe, it, expect } = import.meta.vitest;

  describe("frameworks/create", () => {
    const FILES: [string, string][] = [["src/lib.rs", "// lib"]];
    const make = () =>
      createFramework({
        name: "Test",
        description: "",
        language: "Rust",
        icon: "",
        getIsCurrent: () => false,
        versions: ["1.0.0"],
        getDefaultFiles: async () => ({ files: FILES }),
      });

    it("starts a listed version from the framework's files", async () => {
      expect(await make().getTemplateFiles("1.0.0")).toEqual(FILES);
    });

    it("refuses a version the framework does not list", async () => {
      await expect(make().getTemplateFiles("2.0.0")).rejects.toThrow(
        "Test has no version 2.0.0"
      );
    });
  });
}
