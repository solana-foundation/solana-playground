const webpack = require("webpack");
const MonacoWebpackPlugin = require("monaco-editor-webpack-plugin");
const CircularDependencyPlugin = require("circular-dependency-plugin");
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

// CRA's missing-index.html error does not say the file is tracked.
if (!fs.existsSync(path.join(__dirname, "public", "index.html"))) {
  throw new Error(
    "client-v2/public has no index.html. These assets are tracked files, " +
      "so a normal checkout has them.\n" +
      "To restore: git restore client-v2/public"
  );
}

// Node 22 `require`s an ES module; the id list is shared with the API functions
const {
  missingObservabilityIds,
} = require("./src/features/api/server/observability.mjs");
const {
  resolveSiteUrl,
  SITE_URL_PLACEHOLDER,
} = require("./scripts/site-url.mjs");
const { isRobotsDisallowed, robotsTxt } = require("./scripts/robots.mjs");
const {
  DS_MODE_SCRIPT_PLACEHOLDER,
  dsModeScriptTag,
} = require("./scripts/ds-mode-script.mjs");

// The build succeeds without these, so say in the build log what it ships without
const warnAboutMissingObservabilityIds = () => {
  for (const message of missingObservabilityIds(process.env)) {
    console.warn(`warning: ${message}`);
  }
};

const { assertPublicEnv } = require("./scripts/public-env.mjs");

const HtmlWebpackPlugin = require("html-webpack-plugin");
const { DEV_SERVER_ROOT_HEADER } = require("./scripts/dev-server-owner.mjs");
const { serveApiRoute } = require("./scripts/api-route.mjs");
const { sentryEnabled } = require("./scripts/sentry-gate.mjs");
const {
  readSupportedPackages,
} = require("./scripts/lib/supported-packages.cjs");
const { sourcemapsEnabled } = require("./scripts/sourcemap-gate.mjs");
const {
  deploymentQuery,
  pinLazyFiles,
} = require("./scripts/skew-protection.mjs");

const { esbuildMinifyOptions } = require("./scripts/esbuild-minify.mjs");
const {
  MODULES_FILE,
  slimModules,
} = require("./scripts/lib/bundle/modules.mjs");

/** Writes the bundle's module list for `scripts/bundle-modules.build-test.mjs`; only the module list names a test helper that ships */
class BundleModulesPlugin {
  apply(compiler) {
    // Removed first, so a build that cannot write the list leaves none for the test to read as current
    compiler.hooks.run.tap("BundleModulesPlugin", () => {
      try {
        fs.rmSync(MODULES_FILE, { force: true });
      } catch (e) {
        // A list left behind is older than build/index.html, which yarn test-build rejects
        console.error(
          `BundleModulesPlugin: could not remove ${MODULES_FILE}: ${e.message}`
        );
      }
    });
    compiler.hooks.done.tap("BundleModulesPlugin", (stats) => {
      try {
        const { modules } = stats.toJson({
          all: false,
          modules: true,
          nestedModules: true,
          // CRA's filesystem cache serves most modules on a rebuild, and `all: false` would leave those out
          cachedModules: true,
        });
        fs.mkdirSync(path.dirname(MODULES_FILE), { recursive: true });
        fs.writeFileSync(MODULES_FILE, JSON.stringify(slimModules(modules)));
      } catch (e) {
        // Only a build test reads the list, so a failure here must not fail the build
        console.error(
          `BundleModulesPlugin: wrote no ${MODULES_FILE}, so yarn test-build will fail: ${e.message}`
        );
      }
    });
  }
}

/**
 * The pages built beside CRA's `index.html`, each from its own entry, so they
 * share no code with the app:
 * - the sandboxed frame that `run` and `test` execute project code in
 *   (`src/utils/js-runtime/sandbox`; `sandbox="allow-scripts"` makes its
 *   origin opaque);
 * - the key page, which holds the built-in wallet's keys on an origin of
 *   their own (`src/utils/wallet/key-origin/frame`). `vercel.json` serves
 *   nothing else on that origin, which `static/js/wallet-keys*` relies on:
 *   its entry's file name starts with the entry's name.
 */
const SANDBOX_ENTRY = "sandbox";
const SANDBOX_PAGE = "runtime.html";
const KEY_PAGE_ENTRY = "wallet-keys";
const KEY_PAGE = "wallet-keys.html";
const PAGES = [
  {
    entry: SANDBOX_ENTRY,
    page: SANDBOX_PAGE,
    source: "src/utils/js-runtime/sandbox/index.ts",
    template: "src/utils/js-runtime/sandbox/runtime.html",
  },
  {
    entry: KEY_PAGE_ENTRY,
    page: KEY_PAGE,
    source: "src/utils/wallet/key-origin/frame/index.ts",
    template: "src/utils/wallet/key-origin/frame/wallet-keys.html",
  },
];

/** A page's headers in `vercel.json`, so the dev server and Vercel agree */
const vercelHeadersOf = (page) => {
  const rule = require("./vercel.json").headers.find(
    (r) => r.source === `/${page}`
  );
  if (!rule) throw new Error(`craco: vercel.json has no headers for /${page}`);
  return Object.fromEntries(
    rule.headers.map((header) => [header.key, header.value])
  );
};

/**
 * The CSP and CORP `runtime.html` is served with. The CORP is for Firefox,
 * which checks the frame's load against the app's COEP as a cross-origin
 * request, since the `sandbox` attribute makes the frame opaque
 */
const RUNTIME_HEADERS = vercelHeadersOf(SANDBOX_PAGE);

/** The CSP and CORP `wallet-keys.html` is served with */
const KEY_PAGE_HEADERS = vercelHeadersOf(KEY_PAGE);

/**
 * Adds each page's entry and page beside CRA's, and keeps CRA's index.html
 * to its own entry
 */
const addPageEntries = (webpackConfig, env) => {
  webpackConfig.entry = {
    main: webpackConfig.entry,
    ...Object.fromEntries(
      PAGES.map(({ entry, source }) => [entry, path.join(__dirname, source)])
    ),
  };

  // Development names CRA's one entry `bundle.js`; several entries need
  // several names
  const filename = webpackConfig.output.filename;
  if (typeof filename === "string" && !filename.includes("[name]")) {
    const pageEntries = new Set(PAGES.map(({ entry }) => entry));
    webpackConfig.output.filename = (pathData) =>
      pageEntries.has(pathData.chunk.name)
        ? `static/js/${pathData.chunk.name}.bundle.js`
        : filename;
  }

  const appPage = webpackConfig.plugins.find(
    (plugin) => plugin instanceof HtmlWebpackPlugin
  );
  if (!appPage) throw new Error("craco: expected CRA's HtmlWebpackPlugin");
  appPage.userOptions.chunks = ["main"];

  // The scripts the sandbox's page (`runtime.html`) loads, its entry and the
  // chunks the entry imports, are cross-origin to its opaque origin. Loaded
  // without CORS, their errors are muted: the browser reports every error as
  // "Script error." and never fires `unhandledrejection` for their promises.
  // The setting is the whole build's, so the app's lazy chunks load with
  // CORS too, which same-origin requests pass as before
  webpackConfig.output.crossOriginLoading = "anonymous";

  for (const { entry, page, template } of PAGES) {
    webpackConfig.plugins.push(
      new HtmlWebpackPlugin({
        filename: page,
        template: path.join(__dirname, template),
        chunks: [entry],
        // The template writes the script tags, with `crossorigin`
        inject: false,
        minify: env === "production",
      })
    );
  }
};

/** CRA's in-build type check, by plugin class name */
const BUILD_ONLY_CHECKS = [
  "ForkTsCheckerWebpackPlugin",
  "ForkTsCheckerWarningWebpackPlugin",
];

/** CRA's lint, dropped in every mode: its ESLint 8 cannot read `eslint.config.mjs` */
const LINT_PLUGIN = "ESLintWebpackPlugin";

/**
 * Each tracker: whether this build carries it, and the files that hold its
 * code under `src/shared/lib`, each with the `-off` stub of the same shape
 * that replaces it when the tracker is off.
 */
const TRACKERS = [
  {
    enabled: sentryEnabled,
    files: [["reporter/sentry.ts", "reporter/sentry-off.ts"]],
  },
  {
    enabled: (env) => !!env.REACT_APP_GA_MEASUREMENT_ID,
    files: [
      ["telemetry/providers/ga4.ts", "telemetry/providers/ga4-off.ts"],
      ["telemetry/google-analytics.tsx", "telemetry/google-analytics-off.tsx"],
    ],
  },
];

/**
 * Absolute file -> its stub, for each tracker this build leaves out. Throws
 * when a listed file is missing: a renamed file would otherwise be bundled.
 */
const trackerSwaps = (env) => {
  const swaps = new Map();
  for (const { enabled, files } of TRACKERS) {
    if (enabled(env)) continue;
    for (const pair of files) {
      const [file, stub] = pair.map((p) =>
        path.join(__dirname, "src/shared/lib", p)
      );
      for (const p of [file, stub]) {
        if (!fs.existsSync(p)) {
          throw new Error(`craco: ${p} is missing; update TRACKERS`);
        }
      }
      swaps.set(file, stub);
    }
  }
  return swaps;
};

/**
 * Keeps the entries every page gets out of one page's entry. The dev server
 * (its socket client and `webpack/hot/dev-server`) and react-refresh add their
 * clients to every entry as global entries; on the key page the socket client
 * breaks its CSP's `connect-src 'none'`, which must stay that strict. So at
 * seal the global entries move onto each other entry, ahead of its own as
 * before, and the excluded entry keeps only its own.
 */
class ExcludeFromGlobalEntriesPlugin {
  constructor(entryName) {
    this.entryName = entryName;
  }

  apply(compiler) {
    const name = "ExcludeFromGlobalEntriesPlugin";
    compiler.hooks.thisCompilation.tap(name, (compilation) => {
      compilation.hooks.seal.tap(name, () => {
        const global = compilation.globalEntry;
        for (const [entryName, entry] of compilation.entries) {
          if (entryName === this.entryName) continue;
          entry.dependencies.unshift(...global.dependencies);
          entry.includeDependencies.unshift(...global.includeDependencies);
        }
        global.dependencies = [];
        global.includeDependencies = [];
      });
    });
  }
}

/** Bundles a stub wherever a module resolves to a file in `swaps` */
class SwapFilesPlugin {
  constructor(swaps) {
    this.swaps = swaps;
  }

  apply(compiler) {
    compiler.hooks.normalModuleFactory.tap("SwapFilesPlugin", (factory) => {
      factory.hooks.afterResolve.tap("SwapFilesPlugin", ({ createData }) => {
        const stub = this.swaps.get(createData.resource);
        if (stub) createData.resource = stub;
      });
    });
  }
}

/** Emits the deployment's `robots.txt` (`scripts/robots.mjs`); `public/` holds none, so the dev server and the build serve this one */
class RobotsTxtPlugin {
  constructor(text) {
    this.text = text;
  }

  apply(compiler) {
    const name = "RobotsTxtPlugin";
    const { Compilation, sources } = compiler.webpack;
    compiler.hooks.thisCompilation.tap(name, (compilation) => {
      compilation.hooks.processAssets.tap(
        { name, stage: Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL },
        () =>
          compilation.emitAsset("robots.txt", new sources.RawSource(this.text))
      );
    });
  }
}

module.exports = {
  style: {
    postcss: {
      // Hand PostCSS to `postcss.config.js` whole, so Tailwind runs before
      // CRA's own plugins. craco 6's two modes predate CRA 5's `postcssOptions`
      // shape: `extends` calls `options.plugins()`, which is gone, and `file`
      // writes a top-level `ident` key (the postcss-loader 3 form) that
      // postcss-loader 6's strict schema rejects. So the loader options are
      // rebuilt here: CRA's source-map choice is kept and everything else
      // comes from the config file.
      loaderOptions: (options) => ({
        sourceMap: options.sourceMap,
        postcssOptions: { config: path.join(__dirname, "postcss.config.js") },
      }),
    },
  },

  webpack: {
    configure: (webpackConfig, { env }) => {
      // tsconfig `paths` is the only `@/` mapping; react-scripts 5 strips it only in `init`, never in start or build
      webpackConfig.resolve.tsconfig = path.join(__dirname, "tsconfig.json");

      addPageEntries(webpackConfig, env);
      if (env === "development") {
        webpackConfig.plugins.push(
          new ExcludeFromGlobalEntriesPlugin(KEY_PAGE_ENTRY)
        );
      }

      // Here, not at the top: CRA's `config/env.js` has loaded `.env` by now
      warnAboutMissingObservabilityIds();

      // Here, not at the top: CRA has loaded the `.env` files by now, and
      // inlines every REACT_APP_* it found into the bundle
      if (env === "production") assertPublicEnv(process.env);

      // The edit hook, `lint-changed.mjs` and `check` report lint problems
      webpackConfig.plugins = webpackConfig.plugins.filter(
        (plugin) => plugin.constructor.name !== LINT_PLUGIN
      );

      // `test-types` runs in CI and in `check`; in a production build these
      // plugins only add memory under Vercel's 8 GB limit
      if (env === "production") {
        webpackConfig.plugins = webpackConfig.plugins.filter(
          (plugin) => !BUILD_ONLY_CHECKS.includes(plugin.constructor.name)
        );
        // Only `yarn test-build` reads the module list, and a deployment runs no build test
        if (!process.env.VERCEL) {
          webpackConfig.plugins.push(new BundleModulesPlugin());
        }
        const query = deploymentQuery(process.env);
        pinLazyFiles(query, webpackConfig);
        if (query) {
          console.log(`craco: pinned lazy files to this deployment, ${query}`);
        } else if (process.env.VERCEL) {
          console.warn(
            "warning: lazy files are not pinned to this deployment; Skew Protection is off, or the build has no VERCEL_DEPLOYMENT_ID"
          );
        }
      }

      // `build:bundle` passes GENERATE_SOURCEMAP=false, so CRA emits none; hidden maps
      // carry no `sourceMappingURL`, so browsers never fetch them
      if (env === "production" && sourcemapsEnabled(process.env)) {
        webpackConfig.devtool = "hidden-source-map";
      }

      // A tracker this build leaves out adds no code. One it carries is not
      // swapped, so Sentry still initialises during the first render.
      if (process.env.REACT_APP_SENTRY_DSN && !sentryEnabled(process.env)) {
        console.warn(
          `warning: Sentry is off for VERCEL_ENV=${
            process.env.VERCEL_ENV ?? "(unset)"
          }; ` +
            "it reports from production, and from preview with SENTRY_PREVIEW_ENABLED=true"
        );
      }
      const swaps = trackerSwaps(process.env);
      if (swaps.size) webpackConfig.plugins.push(new SwapFilesPlugin(swaps));

      // Resolve WASM and CommonJS
      webpackConfig.resolve.extensions.push(".wasm");
      webpackConfig.experiments = {
        asyncWebAssembly: true,
      };
      webpackConfig.module.rules.forEach((rule) => {
        (rule.oneOf ?? []).forEach((oneOf) => {
          if (oneOf.type === "asset/resource") {
            // Including .cjs here solves `nanoid is not a function`
            oneOf.exclude.push(/\.wasm$/, /\.cjs$/);
          } else if (new RegExp(oneOf.test).test(".d.ts")) {
            // Exclude declaration files from being loaded by babel
            oneOf.exclude = [/\.d\.ts$/];
          }
        });
      });

      webpackConfig.module.rules.push(
        // Fix process error on @lezer/lr
        {
          test: /@lezer\/lr\/dist\/\w+\.js$/,
          resolve: { fullySpecified: false },
        },

        // One module per icon, so only the icons in use ship
        {
          test: /[\\/]@remixicon[\\/]react[\\/]index\.mjs$/,
          enforce: "pre",
          loader: require.resolve("./scripts/remix-icons-loader.cjs"),
        },

        // Raw imports
        {
          test: /\.(d\.ts|raw|rs|py|md|toml)$/,
          type: "asset/source",
        },

        // Resource query
        {
          resourceQuery: /resource/,
          type: "asset/resource",
        }
      );

      // Resolve node polyfills
      webpackConfig.resolve.fallback = {
        // Mocha
        stream: require.resolve("stream-browserify"),

        // Fix `Module not found: Error: Can't resolve 'perf_hooks'` from typescript
        perf_hooks: false,

        // @metaplex-foundation/js polyfills
        crypto: require.resolve("crypto-browserify"),
        fs: false,
        process: false,
        path: false,
        zlib: false,
        vm: false, // parse-asn1's asn1.js 4 requires `vm` in a try/catch: unresolved it warns, stubbed it falls back

        // ConnectorKit imports WalletConnect lazily, only when it is
        // configured, and the app does not configure it
        // (`entities/external-wallet`); the peer is not installed
        "@walletconnect/universal-provider": false,
      };

      // Webpack treats `node:` as a URI scheme and rejects it before
      // `resolve.fallback` or aliases get a chance, so rewrite it away. The
      // Anthropic SDK reaches `node:fs` and `node:path` from its on-disk
      // credential resolution, which cannot apply in a browser — the assistant
      // passes the key explicitly — and the fallbacks above stub them out.
      webpackConfig.plugins.push(
        new webpack.NormalModuleReplacementPlugin(/^node:/, (resource) => {
          resource.request = resource.request.replace(/^node:/, "");
        })
      );

      // Plugins
      webpackConfig.plugins.push(
        // Buffer
        new webpack.ProvidePlugin({ Buffer: ["buffer", "Buffer"] }),

        // Process
        new webpack.ProvidePlugin({
          process: "process/browser",
        }),

        // Monaco
        new MonacoWebpackPlugin(),

        // Circular dependencies
        new CircularDependencyPlugin({
          // TODO: Avoid excluding so many or be more specific
          exclude: /node_modules|connection|explorer|terminal|Instruction/,
          // Include all src folder
          include: /src/,
          // Add errors to webpack instead of warnings
          failOnError: true,
          // Allow import cycles that include an asynchronous import,
          // e.g. via import(/* webpackMode: "weak" */ './file.js')
          allowAsyncCycles: false,
          // Set the current working directory for displaying module paths
          cwd: process.cwd(),
        }),

        // Ignore `Critical dependency: the request of a dependency is an expression`
        // from typescript and mocha
        new webpack.ContextReplacementPlugin(/^\.$/, (context) => {
          if (/\/node_modules\/(typescript|mocha)\/lib/.test(context.context)) {
            for (const d of context.dependencies) {
              if (d.critical) d.critical = false;
            }
          }
        }),

        // Define globals
        new webpack.DefinePlugin({
          /** Setting info */
          GLOBAL_SETTINGS: (() => {
            const settingsPath = path.join("src", "settings");
            const settingsStr = execSync(
              `yarn run tsx ${settingsPath} --no-warnings`,
              { env: { ...process.env, NODE_NO_WARNINGS: 1 } }
            )
              .toString()
              .split("---DEFAULT_SETTINGS---")
              .at(1);
            if (!settingsStr) throw new Error("Settings not found");

            const settings = JSON.parse(settingsStr);

            const defaultSettings = settings.reduce((acc, cur) => {
              if (cur.default === undefined) return acc;

              const accessor = cur.id.split(".");
              accessor.reduce((obj, field, i) => {
                if (i === accessor.length - 1) obj[field] = cur.default;
                else obj[field] ??= {};
                return obj[field];
              }, acc);

              return acc;
            }, {});

            const migrations = settings.reduce((acc, cur) => {
              if (cur.migrate) {
                const froms = Array.isArray(cur.migrate.from)
                  ? cur.migrate.from
                  : [cur.migrate.from];
                for (const from of froms) acc.push({ from, to: cur.id });
              }

              return acc;
            }, []);

            return JSON.stringify({
              default: defaultSettings,
              migrations,
            });
          })(),

          /** All supported crates(Rust Analyzer) */
          CRATES: JSON.stringify({
            importable: Object.keys(
              JSON.parse(
                fs.readFileSync(path.join("..", "supported-crates.json"))
              )
            ).map((name) => name.replaceAll("-", "_")),
          }),

          /** Supported packages(TypeScript) */
          PACKAGES: JSON.stringify(readSupportedPackages()),

          /** The markdown tutorials `src/tutorials/markdown-tutorials.json` enables */
          MARKDOWN_TUTORIALS: JSON.stringify(
            Object.entries(MARKDOWN_TUTORIAL_LIST).map(
              ([tutorialName, entry]) => {
                const added = entry?.added;
                if (!Number.isInteger(added)) {
                  throw new Error(
                    `src/tutorials/markdown-tutorials.json: "${tutorialName}" needs "added", ` +
                      "its date in whole unix seconds"
                  );
                }

                const tutorialDir = path.join(
                  "public",
                  "tutorials",
                  tutorialName
                );
                const dataPath = path.join(tutorialDir, "data.json");
                if (!fs.existsSync(dataPath)) {
                  throw new Error(
                    `src/tutorials/markdown-tutorials.json lists "${tutorialName}", ` +
                      `but ${path.join("client-v2", dataPath)} does not exist`
                  );
                }

                const data = JSON.parse(fs.readFileSync(dataPath));
                data.pageCount = fs.readdirSync(
                  path.join(tutorialDir, "pages")
                ).length;
                data.unixTimestamp = added;

                const thumbnailFileName = fs
                  .readdirSync(tutorialDir)
                  .find((name) => name.startsWith("thumbnail"));
                if (thumbnailFileName) data.thumbnail ??= thumbnailFileName;

                return data;
              }
            )
          ),

          /** Map of kebab-case tutorial names to necessary custom tutorial data */
          CUSTOM_TUTORIALS: defineFromPublicDir(
            "tutorials",
            (dirItems, tutorialsPath) => {
              // A custom tutorial with pages in `src/` has no asset folder when the import list leaves it out
              const srcPaged = fs
                .readdirSync(path.join("src", "tutorials"))
                .filter((name) =>
                  fs.existsSync(path.join("src", "tutorials", name, "pages"))
                );
              const names = [...new Set([...dirItems, ...srcPaged])];
              return names.reduce((acc, tutorialName) => {
                const tutorialDir = path.join(tutorialsPath, tutorialName);
                const tutorialDirItems = fs.existsSync(tutorialDir)
                  ? fs.readdirSync(tutorialDir)
                  : [];
                const tutorialDataFileName = tutorialDirItems.find(
                  (name) => name === "data.json"
                );
                if (tutorialDataFileName) return acc;

                acc[tutorialName] ??= {};

                // Thumbnail
                const thumbnailFileName = tutorialDirItems.find((name) =>
                  name.startsWith("thumbnail")
                );
                if (thumbnailFileName)
                  acc[tutorialName].thumbnail = thumbnailFileName;

                // Page count: a conversation tutorial has no pages, its
                // steps are in its definition
                const definitionFile = path.join(
                  "src",
                  "tutorials",
                  tutorialName,
                  "tutorial.json"
                );
                if (fs.existsSync(definitionFile)) {
                  const steps = JSON.parse(
                    fs.readFileSync(definitionFile, "utf8")
                  ).steps;
                  if (!Array.isArray(steps)) {
                    throw new Error(`${definitionFile} has no steps`);
                  }
                  acc[tutorialName].pageCount = steps.length;
                  return acc;
                }
                const pagesDirs = [
                  path.join(tutorialDir, "pages"),
                  path.join("src", "tutorials", tutorialName, "pages"),
                ];
                for (const pagesDir of pagesDirs) {
                  if (fs.existsSync(pagesDir)) {
                    acc[tutorialName].pageCount =
                      fs.readdirSync(pagesDir).length;
                    break;
                  }
                }
                if (!acc[tutorialName].pageCount) {
                  throw new Error("Unable to get tutorial page count");
                }

                return acc;
              }, {});
            }
          ),
        })
      );

      // CRA's Terser plugin, minifying with esbuild: Terser's parallel syntax
      // trees peaked the build at 9.6 GB, over Vercel's 8 GB limit
      const jsMinimizer = webpackConfig.optimization.minimizer[0];
      if (jsMinimizer.constructor.name !== "TerserPlugin") {
        throw new Error(
          "craco: expected CRA's first minimizer to be TerserPlugin"
        );
      }
      jsMinimizer.options.minimizer = {
        implementation: jsMinimizer.constructor.esbuildMinify, // CRA's own copy, not whichever one hoisting resolves
        options: esbuildMinifyOptions(),
      };
      // Workers are threads in this process, outside `--max-old-space-size`
      jsMinimizer.options.parallel = 2;

      // CRA's CSS minimizer, without cssnano's postcss-calc: it cannot parse
      // a `calc()` inside a `var()` fallback, which the design system's
      // `scroll-fade-*` utilities emit, and CI fails the build on its warning
      const cssMinimizer = webpackConfig.optimization.minimizer.find(
        (plugin) => plugin.constructor.name === "CssMinimizerPlugin"
      );
      if (!cssMinimizer) {
        throw new Error("craco: expected CRA's CssMinimizerPlugin");
      }
      cssMinimizer.options.minimizer.options = {
        preset: [
          "default",
          {
            calc: false,
            minifySelectors: false, // drops the argument of a `:has(…)` inside `:not(…)`, and the browser then discards the rule
          },
        ],
      };

      // Crawlers read the share card's URLs without resolving them, so the page names the deployment's origin
      const htmlPlugin = webpackConfig.plugins.find(
        (plugin) => plugin.constructor.name === "HtmlWebpackPlugin"
      );
      if (!htmlPlugin) {
        throw new Error("craco: expected CRA's HtmlWebpackPlugin");
      }
      const htmlTemplate = fs.readFileSync(
        htmlPlugin.userOptions.template,
        "utf8"
      );
      if (!htmlTemplate.includes(SITE_URL_PLACEHOLDER)) {
        throw new Error(
          `craco: ${htmlPlugin.userOptions.template} has no ${SITE_URL_PLACEHOLDER} for the share card's origin`
        );
      }
      // The design system's mode goes on <html> before the first paint
      if (!htmlTemplate.includes(DS_MODE_SCRIPT_PLACEHOLDER)) {
        throw new Error(
          `craco: ${htmlPlugin.userOptions.template} has no ${DS_MODE_SCRIPT_PLACEHOLDER} for the design system's mode`
        );
      }
      htmlPlugin.userOptions.templateContent = htmlTemplate
        .replaceAll(SITE_URL_PLACEHOLDER, resolveSiteUrl(process.env))
        .replace(DS_MODE_SCRIPT_PLACEHOLDER, dsModeScriptTag());

      // The environment decides the file, so a preview or a staging project keeps crawlers out
      webpackConfig.plugins.push(new RobotsTxtPlugin(robotsTxt(process.env)));
      if (env === "production") {
        console.log(
          isRobotsDisallowed(process.env)
            ? "craco: disallowed every crawler in robots.txt"
            : "craco: allowed crawlers in robots.txt except /api/"
        );
      }

      // Ignore useless warnings
      webpackConfig.ignoreWarnings = [
        /Failed to parse source map/,

        // https://github.com/GoogleChromeLabs/wasm-bindgen-rayon/issues/23
        /Circular dependency between chunks with runtime/,
      ];

      return webpackConfig;
    },
  },

  devServer: (devServerConfig) => {
    const headers = {
      ...devServerConfig.headers,
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Opener-Policy": "same-origin",
      // Names this worktree's client-v2, so a local e2e run can tell its own
      // server from another worktree's on the same port (`decideDevServer`).
      // Percent-encoded: a header value must be ASCII, a path need not be.
      [DEV_SERVER_ROOT_HEADER]: encodeURIComponent(__dirname),
    };
    // As `vercel.json`
    devServerConfig.headers = (req) => {
      // `originalUrl`: the middleware is mounted on "*", which strips `path`
      const urlPath = req.originalUrl.split("?")[0];
      // The sandbox's opaque origin makes every script it loads
      // cross-origin, which its COEP blocks without CORP; it loads them with
      // `crossorigin`, so they need CORS too
      if (urlPath.startsWith("/static/")) {
        return {
          ...headers,
          "Cross-Origin-Resource-Policy": "cross-origin",
          "Access-Control-Allow-Origin": "*",
        };
      }
      // The sandbox's page is an opaque origin however it is framed, and
      // only the app may frame it
      if (urlPath === `/${SANDBOX_PAGE}`) {
        return { ...headers, ...RUNTIME_HEADERS };
      }
      // The key page: its own CSP, and CORP so the app's COEP lets it frame
      // the page from the other loopback host. Only the headers: the dev
      // server has no key-host redirect, so 127.0.0.1 serves the whole app
      // too, which proves nothing about `vercel.json`'s `redirects`
      if (urlPath === `/${KEY_PAGE}`) {
        return { ...headers, ...KEY_PAGE_HEADERS };
      }
      return headers;
    };

    // Serve `api/*.mjs` from the dev server itself, so local API work needs
    // neither `vercel dev` (which wants a login and team access) nor a second
    // process. Wrapping CRA's hook, which `toDevServer5` then translates.
    const onBefore = devServerConfig.onBeforeSetupMiddleware;
    devServerConfig.onBeforeSetupMiddleware = (devServer) => {
      onBefore?.(devServer);
      devServer.app.use("/api", serveApiRoute);
    };

    return toDevServer5(devServerConfig);
  },
};

/**
 * CRA 5's webpack-dev-server 4 options, as the webpack-dev-server 5 the
 * resolutions install accepts them (its schema rejects the 4-only keys).
 */
const toDevServer5 = ({
  onBeforeSetupMiddleware,
  onAfterSetupMiddleware,
  https,
  ...config
}) => ({
  ...config,
  // 5 also overlays runtime errors, over the page, by default; CRA's 4.8 did not
  client: {
    ...config.client,
    overlay: { ...config.client?.overlay, runtimeErrors: false },
  },
  server: https
    ? { type: "https", options: https === true ? {} : https }
    : "http",
  setupMiddlewares: (middlewares, devServer) => {
    // react-scripts' start.js stops the server with `close()`, which 5 renamed `stop()`
    devServer.close = () => devServer.stop();
    // `app.use` here runs before the built-in middlewares, as the 4 hook did
    onBeforeSetupMiddleware?.(devServer);
    // The 4 hook ran after them: its `app.use` calls join the end of the list
    onAfterSetupMiddleware?.({
      app: { use: (middleware) => middlewares.push(middleware) },
    });
    return middlewares;
  },
});

/** Folder name to `{ added }`; a folder under `public/tutorials` shows only when listed */
const MARKDOWN_TUTORIAL_LIST = JSON.parse(
  fs.readFileSync(
    path.join("src", "tutorials", "markdown-tutorials.json"),
    "utf8"
  )
);

/**
 * Define global variable based on the items in `public` directory.
 *
 * @param {string} dirName directory name inside `public` directory
 * @param {(dirItems: string[], path: string) => string} cb callback to run
 * @returns the stringified result of the callback
 */
const defineFromPublicDir = (dirName, cb) => {
  const publicPath = path.join("public", dirName);

  const dirItems = fs.existsSync(publicPath) ? fs.readdirSync(publicPath) : [];
  return JSON.stringify(cb(dirItems, publicPath));
};
