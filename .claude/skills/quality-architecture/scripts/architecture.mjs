/**
 * Reports the import-graph findings of the slices of `client-v2/src` against a shrink-only exclude list; the rules
 * are the `architecture-checks` spec (openspec/changes/architecture-checks/specs/architecture-checks/spec.md).
 *
 *   yarn arch:check                     # exit 1 on an unlisted finding or a stale or duplicate line
 *   yarn arch:check --base <ref>        # also exit 1 on a line <ref>'s list lacks and on a new legacy .tsx file
 *   yarn arch:check --update-excluded   # rewrite excluded.txt from the current findings
 *   yarn arch:check --report            # print Ca and Ce per slice; gates nothing
 */
import { execFile } from "child_process";
import fs from "fs/promises";
import { createRequire } from "module";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { promisify } from "util";

import {
  addedLines,
  duplicateLines,
  gitEnv,
  parseExcluded,
  readExcludedAt,
} from "../../quality-shared/scripts/exclude-list.mjs";

// The skill folder has no node_modules; client-v2 carries typescript, so a fixture outside the repository still loads it
const ts = createRequire(
  new URL("../../../../client-v2/package.json", import.meta.url)
)("typescript");

/** The most other slices one slice may import; design.md of `architecture-checks` records how it was picked */
export const COUPLING_LIMIT = 4;

export const EXCLUDED_PATH = ".claude/skills/quality-architecture/excluded.txt";
const CONCEPTS_PATH = ".claude/skills/quality-architecture/concepts.json";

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

// The production build drops this block, so its imports and strings are test code
const isInSourceTestBlock = (node) =>
  ts.isIfStatement(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === "vitest" &&
  ts.isMetaProperty(node.expression.expression) &&
  node.expression.expression.keywordToken === ts.SyntaxKind.ImportKeyword;

// `names` is `*` when the import can reach every export: a namespace, a dynamic import, `require`, or `export *`
const scan = (sourceFile) => {
  const imports = [];
  const strings = [];
  const templates = [];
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
    } else if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node)
    ) {
      strings.push(node.text);
    } else if (
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      templates.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { imports, strings, templates };
};

const compilerOptions = (clientDir) => ({
  allowJs: true,
  jsx: ts.JsxEmit.Preserve,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.NodeJs,
  noEmit: true,
  noLib: true,
  types: [],
  // The `@/` alias of client-v2/tsconfig.json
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

/**
 * Every finding of the production files under `<root>/client-v2/src` and `api`, sorted, and Ca and Ce per slice.
 * `concepts` maps a concept name to its owner folder (repository-relative), literals, and patterns.
 */
export const analyse = async (root, concepts) => {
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
  const rules = Object.entries(concepts).map(([name, c]) => ({
    name,
    owner: `${c.owner}/`,
    literals: new Set(c.literals ?? []),
    patterns: (c.patterns ?? []).map((p) => new RegExp(p)),
  }));

  const info = new Map();
  const findings = [];
  for (const file of files) {
    const clientRel = path.relative(clientDir, file).split(path.sep).join("/");
    const repoRel = `client-v2/${clientRel}`;
    const text = await fs.readFile(file, "utf8");
    const { imports, strings, templates } = scan(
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
    for (const rule of rules) {
      if (repoRel.startsWith(rule.owner)) continue;
      const holds =
        strings.some(
          (s) => rule.literals.has(s) || rule.patterns.some((p) => p.test(s))
        ) || templates.some((t) => rule.patterns.some((p) => p.test(t)));
      if (holds) findings.push(`concept: ${rule.name} ${repoRel}`);
    }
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

export const addedLegacyTsx = async (root, base) => {
  const { stdout } = await git(
    root,
    "diff",
    "--name-only",
    // A rename is a delete and an add, so a file moved into a legacy root counts as added
    "--no-renames",
    "--diff-filter=A",
    `${base}...HEAD`
  );
  return stdout.split("\n").filter((file) => {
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

const EXCLUDED_HEADER = `# Architecture findings the code has, one per line; see the quality-architecture skill for each kind.
# The list only shrinks: a new finding is fixed in the PR that adds it, not listed here.
# Remove a line once its finding is fixed; \`make quality-architecture-update\` rewrites the list.
`;

const section = (heading, lines) =>
  lines.length ? [heading, ...lines.map((l) => `  ${l}`), ""] : [];

const count = (findings) => {
  const kinds = new Map();
  for (const f of findings) {
    const kind = f.slice(0, f.indexOf(":"));
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  return [...kinds].map(([k, n]) => `${n} ${k}`).join(", ") || "none";
};

export const run = async (root, args) => {
  const excludedFile = path.join(root, EXCLUDED_PATH);
  const concepts = JSON.parse(
    await fs.readFile(path.join(root, CONCEPTS_PATH), "utf8")
  );
  const { findings, metrics } = await analyse(root, concepts);

  if (args.includes("--report")) {
    const width = Math.max(...metrics.map((m) => m.slice.length), 5);
    return {
      failed: false,
      lines: [
        `${"slice".padEnd(width)}  Ca  Ce`,
        ...metrics.map(
          (m) =>
            `${m.slice.padEnd(width)}  ${String(m.ca).padStart(2)}  ${String(
              m.ce
            ).padStart(2)}`
        ),
        `Ce counts other slices; coupling fails above ${COUPLING_LIMIT}. Ca counts other modules, legacy roots included.`,
      ],
    };
  }

  if (args.includes("--update-excluded")) {
    await fs.writeFile(
      excludedFile,
      `${EXCLUDED_HEADER}${findings.map((f) => `${f}\n`).join("")}`
    );
    return {
      failed: false,
      lines: [`arch:check: wrote ${findings.length} lines to ${EXCLUDED_PATH}`],
    };
  }

  let excluded = [];
  try {
    excluded = parseExcluded(await fs.readFile(excludedFile, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const baseAt = args.indexOf("--base");
  const base = baseAt === -1 ? undefined : args[baseAt + 1];
  if (baseAt !== -1 && !base) throw new Error("--base needs a ref");

  const listed = new Set(excluded);
  const found = new Set(findings);
  const unlisted = findings.filter((f) => !listed.has(f));
  const stale = [...listed].filter((l) => !found.has(l));
  const duplicate = duplicateLines(excluded);
  const added = base
    ? addedLines(await readExcludedAt(root, base, EXCLUDED_PATH), excluded)
    : [];
  const legacy = base ? await addedLegacyTsx(root, base) : [];

  const lines = [
    ...section(
      `Lines in excluded.txt that ${base}'s list lacks (the list only shrinks: fix the finding, do not list it):`,
      added
    ),
    ...section(
      "New .tsx files under a legacy root of client-v2/src (put new UI in a slice; the list cannot name these):",
      legacy
    ),
    ...section(
      "Findings with no line in excluded.txt (fix each; the quality-architecture skill says how):",
      unlisted
    ),
    ...section(
      "Lines in excluded.txt that name no current finding (remove the line):",
      stale
    ),
    ...section(
      "Lines in excluded.txt that appear more than once (remove the copies):",
      duplicate
    ),
    `${findings.length} findings (${count(findings)}), ${
      excluded.length
    } lines on the exclude list`,
  ];
  const failed =
    added.length +
      legacy.length +
      unlisted.length +
      stale.length +
      duplicate.length >
    0;
  return { failed, lines };
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  // <root>/.claude/skills/quality-architecture/scripts
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../.."
  );
  try {
    const { failed, lines } = await run(root, process.argv.slice(2));
    console.log(lines.join("\n"));
    if (failed) process.exit(1);
  } catch (e) {
    console.error(`arch:check: ${e.message}`);
    process.exit(2);
  }
}
