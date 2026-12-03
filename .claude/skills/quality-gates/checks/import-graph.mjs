/**
 * The import-graph check of `yarn gates:check`: cohesion, coupling, unused entry exports, and new UI under a legacy
 * root of `client-v2/src`; the rules are the `architecture-checks` spec (openspec/specs/architecture-checks/spec.md).
 *
 *   node .claude/skills/quality-gates/checks/import-graph.mjs --report   # print Ca and Ce per slice; gates nothing
 */
import { execFile } from "child_process";
import fs from "fs/promises";
import { createRequire } from "module";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { promisify } from "util";

import { gitEnv } from "../../quality-shared/scripts/exclude-list.mjs";

// The skill folder has no node_modules; client-v2 carries typescript, so a fixture outside the repository still loads it
const ts = createRequire(
  new URL("../../../../client-v2/package.json", import.meta.url)
)("typescript");

// openspec/changes/archive/2026-12-02-architecture-checks/design.md records how the limit was picked
export const COUPLING_LIMIT = 4;

const SLICE_LAYERS = new Set(["widgets", "features", "entities"]);
const LAYERS = new Set(["app", ...SLICE_LAYERS, "shared"]);
const ENTRY_FILES = new Set(["index.ts", "server.mjs"]);
const CODE_FILE = /\.(?:ts|tsx|mts|js|jsx|mjs)$/;
const TEST_FILE =
  /\.(?:test|spec)\.[^/]+$|(?:^|\/)(?:__tests__|__fixtures__)\//;
const SKIPPED_DIRS = new Set(["node_modules", "build"]);

const isTest = (rel) => TEST_FILE.test(rel);

const walk = async (dir) => {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  const found = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) found.push(...(await walk(full)));
    } else if (CODE_FILE.test(entry.name)) {
      found.push(full);
    }
  }
  return found;
};

const moduleOf = (clientRel) => {
  const parts = clientRel.split("/");
  if (parts[0] === "api") return "api";
  if (parts.length > 3 && SLICE_LAYERS.has(parts[1])) {
    return `${parts[1]}/${parts[2]}`;
  }
  return parts.length > 2 ? parts[1] : "src";
};

const isSlice = (module) => module.includes("/");

const firstName = (entity) =>
  ts.isQualifiedName(entity) ? firstName(entity.left) : entity.text;

const exportedName = (el) => (el.propertyName ?? el.name).text;

// The production build drops this block, so its imports are test code
const isInSourceTestBlock = (node) =>
  ts.isIfStatement(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === "vitest" &&
  ts.isMetaProperty(node.expression.expression) &&
  node.expression.expression.keywordToken === ts.SyntaxKind.ImportKeyword;

// `names` is `*` when the import can reach every export: a namespace, a dynamic import, `require`, or `export *`
const scan = (sourceFile) => {
  const imports = [];
  const take = (node, names) => imports.push({ spec: node.text, names });
  const visit = (node) => {
    if (isInSourceTestBlock(node)) {
      if (node.elseStatement) visit(node.elseStatement);
      return;
    }
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        take(node.moduleSpecifier, "*");
      } else {
        take(node.moduleSpecifier, [
          ...(clause?.name ? ["default"] : []),
          ...(bindings ? bindings.elements.map(exportedName) : []),
        ]);
      }
      return;
    }
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const clause = node.exportClause;
      take(
        node.moduleSpecifier,
        !clause || ts.isNamespaceExport(clause)
          ? "*"
          : clause.elements.map(exportedName)
      );
      return;
    }
    if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      take(node.moduleReference.expression, "*");
      return;
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require")) &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      take(node.arguments[0], "*");
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      take(
        node.argument.literal,
        node.qualifier ? [firstName(node.qualifier)] : "*"
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return imports;
};

const compilerOptions = (clientDir) => ({
  allowJs: true,
  jsx: ts.JsxEmit.Preserve,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.NodeJs,
  noEmit: true,
  noLib: true,
  types: [],
  // Copies the `@/` alias of client-v2/tsconfig.json; change the two together
  paths: { "@/*": ["./src/*"] },
  pathsBasePath: clientDir,
});

/** A resolver for local specifiers only: package imports never place a file in a slice */
const localResolver = (clientDir, options, host) => (spec, from) => {
  if (!spec.startsWith(".") && !spec.startsWith("@/")) return undefined;
  const resolved = ts.resolveModuleName(spec, from, options, host)
    .resolvedModule?.resolvedFileName;
  if (!resolved) return undefined;
  const full = path.resolve(resolved);
  return full.startsWith(clientDir + path.sep) ? full : undefined;
};

const entryExports = (entries, options, host, resolve) => {
  host.resolveModuleNames = (names, containingFile) =>
    names.map((name) => {
      const file = resolve(name, containingFile);
      return file
        ? { resolvedFileName: file, extension: ts.extensionFromPath(file) }
        : undefined;
    });
  const program = ts.createProgram(entries, options, host);
  const checker = program.getTypeChecker();
  return new Map(
    entries.map((file) => {
      const symbol = checker.getSymbolAtLocation(program.getSourceFile(file));
      const names = symbol
        ? checker.getExportsOfModule(symbol).map((s) => s.name)
        : [];
      return [file, names];
    })
  );
};

const connectedComponents = (nodes, edges) => {
  const parent = new Map(nodes.map((n) => [n, n]));
  const find = (n) => (parent.get(n) === n ? n : find(parent.get(n)));
  for (const [a, b] of edges) parent.set(find(a), find(b));
  return new Set(nodes.map(find)).size;
};

export const analyse = async (root) => {
  const clientDir = path.join(root, "client-v2");
  const files = [
    ...(await walk(path.join(clientDir, "src"))),
    ...(await walk(path.join(clientDir, "api"))),
  ].filter(
    (f) => !isTest(path.relative(clientDir, f).split(path.sep).join("/"))
  );
  const options = compilerOptions(clientDir);
  const host = ts.createCompilerHost(options);
  const resolve = localResolver(clientDir, options, host);

  const info = new Map();
  const findings = [];
  for (const file of files) {
    const clientRel = path.relative(clientDir, file).split(path.sep).join("/");
    const text = await fs.readFile(file, "utf8");
    const imports = scan(
      ts.createSourceFile(file, text, ts.ScriptTarget.Latest)
    );
    info.set(file, {
      module: moduleOf(clientRel),
      entry:
        clientRel.split("/").length === 4 &&
        ENTRY_FILES.has(path.basename(file)),
      imports: imports
        .map(({ spec, names }) => ({ target: resolve(spec, file), names }))
        .filter((i) => i.target && i.target !== file),
    });
  }

  const slices = [
    ...new Set([...info.values()].map((i) => i.module).filter(isSlice)),
  ].sort();
  const moduleOfTarget = (target) => info.get(target)?.module;
  const entryOf = new Map(
    slices.map((slice) => [
      slice,
      [...info.keys()].find(
        (f) =>
          info.get(f).module === slice &&
          info.get(f).entry &&
          f.endsWith("index.ts")
      ),
    ])
  );
  const exportsOf = entryExports(
    [...entryOf.values()].filter(Boolean),
    options,
    host,
    resolve
  );

  const metrics = [];
  for (const slice of slices) {
    const own = [...info.entries()].filter(([, i]) => i.module === slice);
    const inner = own.filter(([, i]) => !i.entry).map(([f]) => f);
    const innerSet = new Set(inner);
    const edges = own
      .filter(([f]) => innerSet.has(f))
      .flatMap(([f, i]) =>
        i.imports
          .filter((x) => innerSet.has(x.target))
          .map((x) => [f, x.target])
      );
    if (connectedComponents(inner, edges) > 1) {
      findings.push(`cohesion: ${slice}`);
    }

    const efferent = new Set(
      own.flatMap(([, i]) =>
        i.imports
          .map((x) => moduleOfTarget(x.target))
          .filter((m) => m && m !== slice && isSlice(m))
      )
    );
    if (efferent.size > COUPLING_LIMIT) findings.push(`coupling: ${slice}`);

    const callers = [...info.values()].filter((i) => i.module !== slice);
    const afferent = new Set(
      callers
        .filter((i) =>
          i.imports.some((x) => moduleOfTarget(x.target) === slice)
        )
        .map((i) => i.module)
    );
    metrics.push({ slice, ca: afferent.size, ce: efferent.size });

    const entry = entryOf.get(slice);
    if (!entry) continue;
    const used = new Set();
    let usesAll = false;
    for (const caller of callers) {
      for (const x of caller.imports) {
        if (x.target !== entry) continue;
        if (x.names === "*") usesAll = true;
        else x.names.forEach((n) => used.add(n));
      }
    }
    if (usesAll) continue;
    for (const name of exportsOf.get(entry)) {
      if (!used.has(name)) findings.push(`unused-export: ${slice}#${name}`);
    }
  }
  return { findings: findings.sort(), metrics };
};

const git = (root, ...args) =>
  promisify(execFile)("git", args, {
    cwd: root,
    env: gitEnv(),
    maxBuffer: 16 << 20,
  });

// Against the working tree, so a local run sees a file before it is committed
export const addedLegacyTsx = async (root, base) => {
  const { stdout: mergeBase } = await git(root, "merge-base", base, "HEAD");
  const { stdout: added } = await git(
    root,
    "diff",
    "--name-only",
    // A rename is a delete and an add, so a file moved into a legacy root counts as added
    "--no-renames",
    "--diff-filter=A",
    mergeBase.trim()
  );
  const { stdout: untracked } = await git(
    root,
    "ls-files",
    "--others",
    "--exclude-standard"
  );
  return `${added}${untracked}`.split("\n").filter((file) => {
    const parts = file.split("/");
    return (
      parts[0] === "client-v2" &&
      parts[1] === "src" &&
      parts.length > 3 &&
      !LAYERS.has(parts[2]) &&
      file.endsWith(".tsx") &&
      !isTest(file)
    );
  });
};

const kindOf = (finding) => finding.slice(0, finding.indexOf(":"));

const FINDING_OF_KIND = {
  cohesion: {
    gate: "architecture/cohesive-module",
    message:
      "The slice's files, index.ts and server.mjs aside, form groups that never import each other: split the slice where the groups part, or move the stray group to the slice that uses it.",
  },
  coupling: {
    gate: "architecture/narrow-coupling",
    message: `The slice imports more than ${COUPLING_LIMIT} other slices, so a change in any of them can break it: move the composition up a layer, or merge the slices that always change together.`,
  },
  "unused-export": {
    gate: "architecture/narrow-coupling",
    message:
      "No production file outside the slice imports this export of its index.ts, so the slice exposes more than its callers use: drop the export from index.ts, and keep the symbol if the slice's own files use it.",
  },
};

const LEGACY_MESSAGE =
  "A new .tsx file under a legacy root of client-v2/src adds UI to a folder the code is leaving: move the component into a slice. The exclude list cannot hold it.";

/** The check's findings, as the gates-check engine reads them */
export const run = async ({ root, base }) => {
  const { findings } = await analyse(root);
  const legacy = base ? await addedLegacyTsx(root, base) : [];
  return [
    ...findings.map((key) => ({
      gate: FINDING_OF_KIND[kindOf(key)].gate,
      key,
      where: key.slice(key.indexOf(": ") + 2),
      message: FINDING_OF_KIND[kindOf(key)].message,
    })),
    ...legacy.map((where) => ({
      gate: "architecture/ui-in-current-structure",
      key: undefined,
      where,
      message: LEGACY_MESSAGE,
    })),
  ];
};

/** Ca and Ce per slice, one row each */
export const report = async (root) => {
  const { metrics } = await analyse(root);
  const width = Math.max(...metrics.map((m) => m.slice.length), 5);
  return [
    `${"slice".padEnd(width)}  Ca  Ce`,
    ...metrics.map(
      (m) =>
        `${m.slice.padEnd(width)}  ${String(m.ca).padStart(2)}  ${String(
          m.ce
        ).padStart(2)}`
    ),
    `Ce counts other slices; coupling fails above ${COUPLING_LIMIT}. Ca counts other modules, legacy roots included.`,
  ];
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  // <root>/.claude/skills/quality-gates/checks
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../.."
  );
  console.log((await report(root)).join("\n"));
}
