/** The import-graph check of `yarn gates:check`, by the `architecture-checks` spec; run with `--report`, it prints Ca and Ce. */
import fs from "fs/promises";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

import { readConfig, rootAbove } from "../../quality-shared/scripts/config.mjs";
import { git, GIT_ARGS, readAt } from "../../quality-shared/scripts/git.mjs";
import { typescriptIn } from "../../quality-shared/scripts/typescript.mjs";
import { walk } from "../../quality-shared/scripts/walk.mjs";
import { parseExcluded, parseLine } from "../scripts/exclude-list.mjs";

const ENCODING = "utf8";
const TSCONFIG = "tsconfig.json";
const IN_SOURCE_TEST = "vitest";
const LIST_SEPARATOR = ", ";
const REQUIRE = "require";
const DEFAULT_IMPORT = "default";
const UI_FILE = ".tsx";
const FLAGS = { report: "--report" };
const GIT_ADDED = (ref) => [
  "diff",
  "--name-only",
  "--no-renames", // A rename is a delete and an add, so a file moved into a legacy root counts as added
  "--diff-filter=A",
  ref,
];
export const KINDS = {
  cohesion: "cohesion",
  coupling: "coupling",
  unusedExport: "unused-export",
  legacyUi: "legacy-ui",
};
const SELF = path.basename(fileURLToPath(import.meta.url));
const FINDING_SEPARATOR = ": ";
const SLICE_COLUMN = "slice";
const COUPLING_SUBJECT = /^(.+), (\d+) over the limit$/;
const FORMAT = {
  finding: (kind, subject) => `${kind}${FINDING_SEPARATOR}${subject}`,
  export: (slice, name) => `${slice}#${name}`,
  // Matched by COUPLING_SUBJECT: the count in the key turns a listed slice's growth into a new line
  couplingSubject: (slice, over) => `${slice}, ${over} over the limit`,
  coupling: (slice, ce, limit) => `${slice}, Ce ${ce}, limit ${limit}`,
  reportHeader: (width) => `${SLICE_COLUMN.padEnd(width)}  Ca  Ce`,
  reportRow: (m, width) =>
    `${m.slice.padEnd(width)}  ${String(m.ca).padStart(2)}  ${String(
      m.ce
    ).padStart(2)}`,
  reportFooter: (limit) =>
    `Ce counts other slices; coupling fails above ${limit}. Ca counts other modules, legacy roots included.`,
  usesAll: (slices) =>
    `No unused-export check for ${slices.join(
      LIST_SEPARATOR
    )}: a namespace import, a dynamic import, or an export * reaches every export of the entry.`,
  usage: `usage: node ${SELF} ${FLAGS.report}`,
  tsconfig: (file, message) => `${file}: ${message}`,
};

const CODE_FILE = /\.(?:ts|tsx|mts|js|jsx|mjs)$/;
// A slice's entry sits at `<layer>/<slice>/<file>` under the layered root
const ENTRY_DEPTH = 3;

const isCode = (file) => CODE_FILE.test(file);

/** The layer model `layout.importGraph.layers` names, its root made relative to the client */
const readLayers = async (root, config) => {
  const { client, importGraph } = config.layout;
  const file = path.join(root, importGraph.layers);
  const model = JSON.parse(await fs.readFile(file, ENCODING));
  const { names, folders } = model.testFile;
  const testFile = new RegExp(
    `\\.(?:${names.join("|")})\\.[^/]+$|(?:^|/)(?:${folders.join("|")})/`
  );
  return {
    layered: path
      .relative(
        path.join(root, client),
        path.join(path.dirname(file), model.root)
      )
      .split(path.sep)
      .join("/"),
    layers: new Set(model.layers),
    slices: new Set(model.slices),
    browserEntry: model.entries.browser,
    entries: new Set(Object.values(model.entries)),
    isTest: (rel) => testFile.test(rel),
  };
};

/** The path of `clientRel` under the layered root as segments, or `undefined` outside it */
const layeredParts = (layers, clientRel) =>
  clientRel.startsWith(`${layers.layered}/`)
    ? clientRel.slice(layers.layered.length + 1).split("/")
    : undefined;

// A root other than the layered one is a module of its own
const moduleOf = (layers) => (clientRel) => {
  const parts = layeredParts(layers, clientRel);
  if (!parts) return clientRel.split("/")[0];
  if (parts.length >= ENTRY_DEPTH && layers.slices.has(parts[0])) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts.length > 1 ? parts[0] : layers.layered;
};

const isSlice = (module) => module.includes("/");

/** A finding as the gates-check engine reads it; its place is the subject unless the gate's fix lacks a detail */
const finding = (kind, subject, where = subject) => ({
  kind,
  key: FORMAT.finding(kind, subject),
  where,
});

const firstName = (ts, entity) =>
  ts.isQualifiedName(entity) ? firstName(ts, entity.left) : entity.text;

const exportedName = (el) => (el.propertyName ?? el.name).text;

// The production build drops this block, so its imports are test code
const isInSourceTestBlock = (ts, node) =>
  ts.isIfStatement(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === IN_SOURCE_TEST &&
  ts.isMetaProperty(node.expression.expression) &&
  node.expression.expression.keywordToken === ts.SyntaxKind.ImportKeyword;

// `names` is `*` when the import can reach every export: a namespace, a dynamic import, `require`, or `export *`
const scan = (ts, sourceFile) => {
  const imports = [];
  const take = (node, names) => imports.push({ spec: node.text, names });
  const visit = (node) => {
    if (isInSourceTestBlock(ts, node)) {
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
          ...(clause?.name ? [DEFAULT_IMPORT] : []),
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
          node.expression.text === REQUIRE)) &&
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
        node.qualifier ? [firstName(ts, node.qualifier)] : "*"
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return imports;
};

// The aliases come from the client's tsconfig.json, so the graph resolves them as the build does
const compilerOptions = (ts, clientDir) => {
  const file = path.join(clientDir, TSCONFIG);
  const { config, error } = ts.readConfigFile(file, ts.sys.readFile);
  if (error) {
    throw new Error(
      FORMAT.tsconfig(
        file,
        ts.flattenDiagnosticMessageText(error.messageText, "\n")
      )
    );
  }
  return {
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    noEmit: true,
    noLib: true,
    types: [],
    paths: config?.compilerOptions?.paths ?? {},
    pathsBasePath: clientDir,
  };
};

/** A resolver for local specifiers only: package imports never place a file in a slice */
const localResolver = (ts, clientDir, options, host) => {
  const aliases = Object.keys(options.paths).map((k) => k.replace(/\*$/, ""));
  return (spec, from) => {
    if (!spec.startsWith(".") && !aliases.some((a) => spec.startsWith(a))) {
      return undefined;
    }
    const resolved = ts.resolveModuleName(spec, from, options, host)
      .resolvedModule?.resolvedFileName;
    if (!resolved) return undefined;
    const full = path.resolve(resolved);
    return full.startsWith(clientDir + path.sep) ? full : undefined;
  };
};

const entryExports = (ts, entries, options, host, resolve) => {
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

/** The findings and the per-slice metrics of the roots `config.layout.importGraph` names under the client */
export const analyse = async (root, config) => {
  const { client, importGraph } = config.layout;
  const clientDir = path.join(root, client);
  const ts = typescriptIn(clientDir);
  const walked = [];
  for (const dir of importGraph.roots) {
    walked.push(...(await walk(path.join(clientDir, dir), isCode)));
  }
  const layers = await readLayers(root, config);
  const moduleOfFile = moduleOf(layers);
  const files = walked.filter(
    (f) => !layers.isTest(path.relative(clientDir, f).split(path.sep).join("/"))
  );
  const options = compilerOptions(ts, clientDir);
  const host = ts.createCompilerHost(options);
  const resolve = localResolver(ts, clientDir, options, host);

  const info = new Map();
  const findings = [];
  for (const file of files) {
    const clientRel = path.relative(clientDir, file).split(path.sep).join("/");
    const text = await fs.readFile(file, ENCODING);
    const imports = scan(
      ts,
      ts.createSourceFile(file, text, ts.ScriptTarget.Latest)
    );
    info.set(file, {
      module: moduleOfFile(clientRel),
      entry:
        layeredParts(layers, clientRel)?.length === ENTRY_DEPTH &&
        layers.entries.has(path.basename(file)),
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
          path.basename(f) === layers.browserEntry
      ),
    ])
  );
  const exportsOf = entryExports(
    ts,
    [...entryOf.values()].filter(Boolean),
    options,
    host,
    resolve
  );

  const metrics = [];
  const readByAll = [];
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
      findings.push(finding(KINDS.cohesion, slice));
    }

    const efferent = new Set(
      own.flatMap(([, i]) =>
        i.imports
          .map((x) => moduleOfTarget(x.target))
          .filter((m) => m && m !== slice && isSlice(m))
      )
    );
    const limit = config.limits.coupling;
    if (efferent.size > limit) {
      // The gate's fix names no number, so the place carries the count and the limit
      findings.push(
        finding(
          KINDS.coupling,
          FORMAT.couplingSubject(slice, efferent.size - limit),
          FORMAT.coupling(slice, efferent.size, limit)
        )
      );
    }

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
    if (usesAll) {
      readByAll.push(slice);
      continue;
    }
    for (const name of exportsOf.get(entry)) {
      if (!used.has(name)) {
        findings.push(finding(KINDS.unusedExport, FORMAT.export(slice, name)));
      }
    }
  }
  return {
    findings: findings.sort((a, b) =>
      a.key < b.key ? -1 : a.key > b.key ? 1 : 0
    ),
    metrics,
    readByAll,
  };
};

// Against the working tree, so a local run sees a file before it is committed
const addedLegacyTsx = async (root, config, base) => {
  const clientPrefix = `${config.layout.client}/`;
  const layers = await readLayers(root, config);
  const { stdout: added } = await git(root, ...GIT_ADDED(base));
  const { stdout: untracked } = await git(root, ...GIT_ARGS.untracked);
  return [added, untracked]
    .join("")
    .split("\n")
    .filter((file) => {
      if (!file.startsWith(clientPrefix)) return false;
      const parts = layeredParts(layers, file.slice(clientPrefix.length));
      return (
        parts !== undefined &&
        parts.length > 1 &&
        !layers.layers.has(parts[0]) &&
        file.endsWith(UI_FILE) &&
        !layers.isTest(file)
      );
    });
};

/** The check's findings, as the gates-check engine reads them; `base` is a commit */
export const run = async ({ root, base, config }) => {
  const { findings } = await analyse(root, config);
  const legacy = base ? await addedLegacyTsx(root, config, base) : [];
  return [
    ...findings,
    ...legacy.map((where) => ({ kind: KINDS.legacyUi, key: undefined, where })),
  ];
};

// A slice whose coupling drops keeps a line with a lower count, which the base list lacks
export const allowAdded = async ({ root, base, config }) => {
  const text = await readAt(root, base, config.layout.excludeList);
  const prefix = FORMAT.finding(KINDS.coupling, "");
  return parseExcluded(text ?? "")
    .map((line) => parseLine(line)?.key ?? "")
    .filter((key) => key.startsWith(prefix))
    .map((key) => COUPLING_SUBJECT.exec(key.slice(prefix.length)))
    .filter(Boolean)
    .flatMap(([, slice, over]) =>
      Array.from({ length: Number(over) - 1 }, (_, i) => ({
        kind: KINDS.coupling,
        key: FORMAT.finding(
          KINDS.coupling,
          FORMAT.couplingSubject(slice, i + 1)
        ),
      }))
    );
};

/** Ca and Ce per slice, one row each */
const report = async (root, config) => {
  const { metrics, readByAll } = await analyse(root, config);
  const width = Math.max(
    ...metrics.map((m) => m.slice.length),
    SLICE_COLUMN.length
  );
  return [
    FORMAT.reportHeader(width),
    ...metrics.map((m) => FORMAT.reportRow(m, width)),
    FORMAT.reportFooter(config.limits.coupling),
    ...(readByAll.length ? [FORMAT.usesAll(readByAll)] : []),
  ];
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv[2] === FLAGS.report) {
    const root = await rootAbove(path.dirname(fileURLToPath(import.meta.url)));
    console.log((await report(root, await readConfig(root))).join("\n"));
  } else {
    console.error(FORMAT.usage);
    process.exitCode = 2;
  }
}
