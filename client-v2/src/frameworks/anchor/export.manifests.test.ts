// The exported Anchor workspace's manifests; mocks the utils barrel and the
// dependency helpers, which reach the network.
import { describe, expect, it, vi } from "vitest";

import { getIdlBuildFeature } from "./idl-build-feature";

vi.mock("../../utils", () => ({
  PgCommon: {
    joinPaths: (...paths: string[]) => paths.join("/"),
    toKebabFromSnake: (name: string) => name.replaceAll("_", "-"),
    toSnakeCase: (name: string) => name,
    toPascalFromSnake: (name: string) => name,
  },
  PgExplorer: {
    PATHS: {
      SRC_DIRNAME: "src",
      CLIENT_DIRNAME: "client",
      TESTS_DIRNAME: "tests",
    },
    currentWorkspaceName: "spl_program",
  },
  PgProgramInfo: { pk: undefined, kp: undefined },
}));
vi.mock("../common", () => ({
  addAfter: (content: string) => content,
  addImports: (content: string) => content,
  addAfterImports: (content: string) => content,
  wrapTopLevelAwait: (content: string) => content,
  IMPORT_STATEMENT_REGEX: /import/,
  getRustDependencies: async () => "[dependencies]",
  getJSDependencies: async () => '"dependencies": {}',
  fetchServerCargoLock: async () => SERVER_LOCK,
  fetchCrateVersion: async () => "1.1.2",
  hasOwnBinding: () => false,
  readExportedProject: async (name: string | undefined) => ({
    name,
    kp: undefined,
    pk: undefined,
  }),
}));

const SERVER_LOCK = 'version = 4\n\n[[package]]\nname = "solpg"\n';

const { convertFromPlayground } = await import("./export");

describe("frameworks/anchor/export", () => {
  it("writes the idl-build feature and resolver 2 into the manifests", async () => {
    const files: [string, string][] = [
      [
        "src/lib.rs",
        "use anchor_spl::token::Token;\n#[program]\npub mod spl_program {}",
      ],
    ];

    const exported = new Map(await convertFromPlayground(files, undefined));

    const feature = getIdlBuildFeature(files);
    expect(feature).toContain('"anchor-spl/idl-build"');
    expect(exported.get("programs/spl-program/Cargo.toml")).toContain(feature);
    expect(exported.get("Cargo.toml")).toMatch(/^resolver = "2"$/m);
  });

  // A project made from a template version holds the template's manifest at
  // the root; the export writes its own, so it is left out, never doubled
  it("leaves out a root Cargo.toml and writes one workspace manifest", async () => {
    const exported = await convertFromPlayground(
      [
        ["src/lib.rs", "#[program]\npub mod spl_program {}"],
        ["Cargo.toml", '[package]\nname = "anchor"\nversion = "0.30.1"\n'],
      ],
      undefined
    );

    const manifests = exported.filter(([path]) => path.endsWith("Cargo.toml"));
    expect(manifests.map(([path]) => path).sort()).toEqual([
      "Cargo.toml",
      "programs/spl-program/Cargo.toml",
    ]);
    expect(new Map(manifests).get("Cargo.toml")).toContain("[workspace]");
  });

  // Without it, `anchor idl build` resolves newer transitive crates than the server, which fail to compile
  it("ships the build server's lock beside the workspace manifest", async () => {
    const exported = new Map(
      await convertFromPlayground(
        [["src/lib.rs", "#[program]\npub mod spl_program {}"]],
        undefined
      )
    );

    expect(exported.get("Cargo.lock")).toBe(SERVER_LOCK);
  });
});
