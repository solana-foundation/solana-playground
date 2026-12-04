/**
 * The layer rule from `CLAUDE.md` ("Layers") as ESLint errors, and its one
 * recorded exception as warnings, as a flat config array that
 * `eslint.config.mjs` spreads in, so `yarn lint` reads it, and so does
 * `yarn lint:layers`, the first step of the production build.
 *
 * The layers `layers.json` names are checked, and `api/`, whose routes reach
 * `src/` only through a slice's `server.mjs` (or `shared`). The legacy roots
 * (`components/`, `views/`, `utils/` and the rest) sit outside
 * `boundaries/include`: a layer may import them, and what they import is not
 * checked.
 */

const fs = require("fs");
const path = require("path");
const boundaries = require("eslint-plugin-boundaries");
const layers = require("eslint-plugin-layers");
const ts = require("typescript");

const MODEL = require("./layers.json");

const ROOT = MODEL.root;
const SLICE_LAYERS = MODEL.slices;
const { browser: BROWSER_ENTRY, server: SERVER_ENTRY } = MODEL.entries;

// `api` is no layer: a route sits beside the widgets and imports what they may
const API = "api";
const API_SIBLING = "widgets";

/** The layers below `layer` in the model's order */
const belowOf = (layer) => MODEL.layers.slice(MODEL.layers.indexOf(layer) + 1);

/**
 * What a file may import outside its own element (its slice, or all of `app`
 * or `shared`): the layers below its own
 */
const BELOW = {
  ...Object.fromEntries(MODEL.layers.map((layer) => [layer, belowOf(layer)])),
  [API]: belowOf(API_SIBLING),
};

/** A slice's doors: one for the browser, one for server code */
const ENTRY_POINT = `{${BROWSER_ENTRY},${SERVER_ENTRY}}`;

const TEST_NAMES = `{${MODEL.testFile.names.join(",")}}`;

/** Test files, by the names vitest and `node --test` collect */
const TEST_FILE = `**/*.${TEST_NAMES}.*`;

const TEST_FOLDERS = MODEL.testFile.folders.map((folder) => `**/${folder}/**`);

const LAYER_MESSAGE = `{{from.element.type}} may import only the layers below it (${MODEL.layers.join(
  " -> "
)}), and no other slice of its own layer: {{to.element.type}}/{{to.element.captured.slice}} is not allowed here. An import up a layer or across slices ties together code that must change apart: move what both need down a layer, or compose the two in the layer above.`;

const ENTRY_MESSAGE = `Import {{to.element.type}}/{{to.element.captured.slice}} through its public entry (${BROWSER_ENTRY}; ${SERVER_ENTRY} from server code), not {{to.element.fileInternalPath}}: the entry is the slice's API, and its internals move without notice. Export what you need from the entry.`;

const SERVER_MESSAGE = `{{to.element.type}}/{{to.element.captured.slice}}/${SERVER_ENTRY} is the door for server code (.mjs); browser code that imports it pulls Node-only code into the bundle. Import ${BROWSER_ENTRY} instead.`;

const API_MESSAGE = `${API}/ reaches {{to.element.type}}/{{to.element.captured.slice}} only through its ${SERVER_ENTRY}, not {{to.element.fileInternalPath}}: a route that reaches past it breaks when the slice's internals move. Export what the route needs from ${SERVER_ENTRY}.`;

const RECORDED_EXCEPTION_MESSAGE =
  'features/{{from.element.captured.slice}} imports "{{dependency.source}}", another feature: the recorded auth <-> persistence exception, tolerated in these files only until ui-migration task 1.4 breaks the cycle. Add no other. See client-v2/CLAUDE.md, Layers';

/** The entries the recorded exception's imports go through */
const PAIR_ENTRIES = [
  {
    element: {
      type: "features",
      captured: { slice: "auth" },
      fileInternalPath: BROWSER_ENTRY,
    },
  },
  {
    element: {
      type: "features",
      captured: { slice: "persistence" },
      fileInternalPath: SERVER_ENTRY,
    },
  },
];

/**
 * The recorded exception: these files' imports of the other slice's entry
 * warn, and the same import from any other file errors. `eslint-layers.test.mjs`
 * pins the set; `ui-migration` task 1.4 empties it
 */
const RECORDED_EXCEPTION = [
  "src/features/auth/model/auth.mjs",
  "src/features/persistence/model/{chat-sync,project-sync,sync-base,sync-claim,sync-mark}.ts",
  "src/features/persistence/model/{project-restore,project-sync,two-devices}.test.ts",
];

const CLUSTER_OWNER = "entities/cluster";
const CLUSTER_MODULE = path.join(
  __dirname,
  ROOT,
  CLUSTER_OWNER,
  "model/clusters.ts"
);
const CLUSTER_LIST = "MONIKERS";

/** The strings of the array literal `const <name> = [...]` declares in `file`; throws when there is none */
const stringsIn = (file, name) => {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest
  );
  const declaration = source.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => statement.declarationList.declarations)
    .find((d) => ts.isIdentifier(d.name) && d.name.text === name);
  let list = declaration?.initializer;
  if (list && ts.isAsExpression(list)) list = list.expression;
  if (
    !list ||
    !ts.isArrayLiteralExpression(list) ||
    !list.elements.every(ts.isStringLiteral)
  ) {
    throw new Error(`${file} declares no array of strings named ${name}`);
  }
  return list.elements.map((element) => element.text);
};

// Read from the owner's source, since a TypeScript module cannot be required here
const CLUSTER_NAMES = {
  owner: CLUSTER_OWNER,
  literals: stringsIn(CLUSTER_MODULE, CLUSTER_LIST),
};

/** Files that spelled a cluster name before `layers/owned-literal`; JSON, so `yarn gates:check --base` can keep it shrinking */
const CLUSTER_NAME_BASELINE = require("./cluster-name-baseline.json");

module.exports = [
  {
    plugins: { boundaries, layers },
    settings: {
      // Both read `process.cwd()` unless set: the git hooks run `lint-changed.mjs`
      // from the repository root with ESLint's cwd in client-v2, and files must
      // still land in their layers instead of passing everything
      "boundaries/root-path": __dirname,
      // Relative paths and `@/` (tsconfig `paths`) both resolve to files, which
      // is what places an import in a layer; one that resolves to nothing is
      // not checked
      "import/resolver": {
        typescript: { project: path.join(__dirname, "tsconfig.json") },
        node: { extensions: [".js", ".jsx", ".ts", ".tsx", ".mjs", ".mts"] },
      },
      "boundaries/include": [
        `${ROOT}/{${MODEL.layers.join(",")}}/**`,
        `${API}/**`,
      ],
      // `api` matches from the root only: as a partial match it would also
      // claim `src/features/api`
      "boundaries/elements": [
        ...MODEL.layers.map((type) =>
          SLICE_LAYERS.includes(type)
            ? { type, pattern: `${ROOT}/${type}/*`, capture: ["slice"] }
            : { type, pattern: `${ROOT}/${type}` }
        ),
        { type: API, pattern: API, partialMatch: false },
      ],
    },
    rules: {
      // Scoped inside `eslint-plugin-layers`, so no `files` of its own
      "layers/alias-across-modules": [
        "error",
        { src: path.join(__dirname, ROOT) },
      ],
      // Imports inside one element (the app, a slice, shared) are not checked.
      // Two slices of one layer are two elements, so a widget importing a
      // widget, or a feature a feature, matches no policy and is disallowed.
      // The last matching policy wins, so the entry-point ones come last.
      "boundaries/dependencies": [
        "error",
        {
          default: "disallow",
          message: LAYER_MESSAGE,
          policies: [
            ...Object.entries(BELOW)
              .filter(([, below]) => below.length > 0)
              .map(([type, below]) => ({
                from: { element: { type } },
                allow: { to: { element: { type: below } } },
              })),
            // A slice's integration spec drives the route that serves it
            // (`features/agent/agent.integration.spec.ts`); code never does
            {
              from: { file: { path: "**/*.integration.spec.{ts,tsx,mjs}" } },
              allow: { to: { element: { type: API } } },
            },
            // `layers/recorded-exception` reports these as warnings instead
            {
              from: { file: { path: RECORDED_EXCEPTION } },
              allow: { to: PAIR_ENTRIES },
            },
            // A test file may reach past a slice's entry, so a `vi.mock` can
            // rebuild the entry from the modules behind it
            // (`app/ConnectDialog/ConnectDialog.test.tsx`); production code may
            // not, and the layer direction holds for tests too
            {
              from: { file: { path: `!${TEST_FILE}` } },
              to: { element: { type: SLICE_LAYERS } },
              disallow: {
                to: { element: { fileInternalPath: `!${ENTRY_POINT}` } },
              },
              message: ENTRY_MESSAGE,
            },
            // `server.mjs` is a slice's server side, for `api/` routes and
            // other `.mjs` server modules; browser code that imported it would
            // pull Node-only code into the bundle
            {
              from: { file: { path: "!**/*.mjs" } },
              to: { element: { type: SLICE_LAYERS } },
              disallow: { to: { element: { fileInternalPath: SERVER_ENTRY } } },
              message: SERVER_MESSAGE,
            },
            {
              from: { element: { type: API } },
              to: { element: { type: SLICE_LAYERS } },
              disallow: {
                to: { element: { fileInternalPath: `!${SERVER_ENTRY}` } },
              },
              message: API_MESSAGE,
            },
          ],
        },
      ],
    },
  },
  {
    files: RECORDED_EXCEPTION,
    rules: {
      // A warning: `yarn lint` shows it, the build's `lint:layers --quiet`
      // does not fail on it
      "layers/recorded-exception": [
        "warn",
        {
          default: "allow",
          message: RECORDED_EXCEPTION_MESSAGE,
          policies: [{ disallow: { to: PAIR_ENTRIES } }],
        },
      ],
    },
  },
  {
    files: [`${ROOT}/**`, `${API}/**`],
    ignores: [`${ROOT}/${CLUSTER_NAMES.owner}/**`, TEST_FILE, ...TEST_FOLDERS],
    rules: { "layers/owned-literal": ["error", CLUSTER_NAMES] },
  },
  // ESLint rejects an empty `files`, so the last entry's removal drops the block
  ...(CLUSTER_NAME_BASELINE.length > 0
    ? [
        {
          files: CLUSTER_NAME_BASELINE,
          rules: { "layers/owned-literal": "off" },
        },
      ]
    : []),
];
