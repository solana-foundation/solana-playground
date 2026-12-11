// A file of its own: it drives the real Anchor and Native frameworks, their
// import modules and the template reader together, against the templates in
// `server/templates`, served the way `scripts/generate-templates.mjs` lays
// them out in `public/templates`.
/* eslint-disable security/detect-non-literal-fs-filename -- every path read is under server/templates, built from this test's own names */
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PgFramework } from "../utils";
import { anchor } from "./anchor/anchor";
import { native } from "./native/native";

// `settings.ts`, reached through the `utils` barrel, reads a global that
// only exists once the app has booted
vi.hoisted(() => {
  vi.stubGlobal("GLOBAL_SETTINGS", { default: {} });
});

// The wasm packages are built separately and absent from a plain checkout
vi.mock("../utils/package", () => ({ PgPackage: {} }));

const SERVER_TEMPLATES = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "server",
  "templates"
);

/** Every file of a template, as `paths.json` lists it */
const pathsOf = (template: string) =>
  fs
    .readdirSync(path.join(SERVER_TEMPLATES, template), {
      recursive: true,
      withFileTypes: true,
    })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(
          path.join(SERVER_TEMPLATES, template),
          path.join(entry.parentPath, entry.name)
        )
        .split(path.sep)
        .join("/")
    )
    .sort();

/** Answers `/templates/<template>/<path>` from `server/templates` */
const serveTemplates = () =>
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    const [template, ...rest] = String(url)
      .replace(/^\/templates\//, "")
      .split("/");
    const file = rest.join("/");
    if (file === "paths.json") {
      return new Response(JSON.stringify(pathsOf(template)));
    }
    const filePath = path.join(SERVER_TEMPLATES, template, file);
    if (!fs.existsSync(filePath)) return new Response("", { status: 404 });
    return new Response(fs.readFileSync(filePath, "utf8"));
  });

/** The program manifest the unstable server matches a template by */
const serverManifestOf = (template: string, programDir: string) =>
  fs.readFileSync(
    path.join(SERVER_TEMPLATES, template, programDir, "Cargo.toml"),
    "utf8"
  );

const CASES = [
  { framework: anchor, programDir: "programs/program", test: "anchor.test.ts" },
  { framework: native, programDir: "program", test: "program.test.ts" },
];

beforeEach(() => {
  PgFramework.all = [anchor, native] as never;
});

it("declares only versions that have a template in server/templates", () => {
  for (const { framework } of CASES) {
    for (const version of framework.unstableVersions) {
      const template = `${framework.name.toLowerCase()}-${version}`;
      expect(fs.existsSync(path.join(SERVER_TEMPLATES, template))).toBe(true);
    }
  }
});

describe("client-v2-layout: A project from a template version", () => {
  for (const { framework, programDir, test } of CASES) {
    for (const version of framework.unstableVersions) {
      const template = `${framework.name.toLowerCase()}-${version}`;

      // eslint-disable-next-line jest/valid-title -- a table test, one per template
      it(`makes ${template} with its sources, its test and its manifest at the root`, async () => {
        serveTemplates();

        const files = await framework.getTemplateFiles(version);

        const paths = files.map(([p]) => p).sort();
        expect(paths).toEqual(["Cargo.toml", "src/lib.rs", `tests/${test}`]);
        const manifest = files.find(([p]) => p === "Cargo.toml")?.[1];
        expect(manifest).toBe(serverManifestOf(template, programDir));
        // The project opens as the framework it was made from
        expect(await PgFramework.getFromFiles(files)).toBe(framework);
      });
    }
  }
});
