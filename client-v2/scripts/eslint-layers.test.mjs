import assert from "node:assert/strict";
import fs from "node:fs/promises";
import Module, { createRequire } from "node:module";
import path from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

import { untypedEslintAt, untypedEslintWith } from "./lib/untyped-eslint.mjs";

const cwd = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ENCODING = "utf8";

const requireHere = createRequire(import.meta.url);
const LAYERS_MODULE = requireHere.resolve("../eslint-layers.js");
const BASELINE_MODULE = requireHere.resolve("../cluster-name-baseline.json");
const layersConfig = requireHere(LAYERS_MODULE);

/** The imports `ui-migration` task 1.4 removes, by file */
const RECORDED_IMPORTS = {
  "src/features/auth/model/auth.mjs": "../../persistence/server.mjs",
  "src/features/persistence/model/chat-sync.ts": "@/features/auth",
  "src/features/persistence/model/project-sync.ts": "@/features/auth",
  "src/features/persistence/model/sync-base.ts": "@/features/auth",
  "src/features/persistence/model/sync-claim.ts": "@/features/auth",
  "src/features/persistence/model/sync-mark.ts": "@/features/auth",
  "src/features/persistence/model/project-restore.test.ts": "@/features/auth",
  "src/features/persistence/model/project-sync.test.ts": "@/features/auth",
  "src/features/persistence/model/two-devices.test.ts": "@/features/auth",
};

const LAYER_RULES = new Set([
  "boundaries/dependencies",
  "layers/recorded-exception",
]);

/**
 * The layer rule's messages for `code` linted with `eslint.config.mjs`,
 * which `yarn lint` and `yarn lint:layers` both read, as if
 * it lived at `file`. The file does not exist, but it sits in a real slice,
 * so its imports resolve to real files the way they would in the code; an
 * import that resolves to nothing is not checked, so a broken resolver shows
 * here as violations that pass.
 */
const layerMessages = async (file, code) => {
  const eslint = untypedEslintAt(cwd);
  const [result] = await eslint.lintText(code, { filePath: file });
  return result.messages.filter((m) => LAYER_RULES.has(m.ruleId));
};

const VIOLATIONS = [
  {
    name: "a widget importing a widget by a relative path",
    file: "src/widgets/assistant/ui/Probe.tsx",
    code: 'import { ModalHost } from "../../overlays";\nModalHost;\n',
    message: /widgets\/overlays is not allowed here/,
  },
  {
    name: "a feature importing a feature",
    file: "src/features/agent/model/probe.ts",
    code: 'import * as feedback from "@/features/feedback";\nfeedback;\n',
    message: /features\/feedback is not allowed here/,
  },
  {
    name: "shared importing a feature",
    file: "src/shared/lib/probe.ts",
    code: 'import * as feedback from "@/features/feedback";\nfeedback;\n',
    message: /shared may import only the layers below it/,
  },
  {
    name: "a deep import past a slice's public entry",
    file: "src/widgets/home/ui/Probe.tsx",
    code: 'import * as context from "@/features/feedback/model/context";\ncontext;\n',
    message: /through its public entry/,
  },
  {
    name: "a test importing another slice of its own layer",
    file: "src/widgets/assistant/ui/Probe.test.tsx",
    code: 'import { ModalHost } from "../../overlays";\nModalHost;\n',
    message: /widgets\/overlays is not allowed here/,
  },
  {
    name: "a deep import of a server module past server.mjs",
    file: "src/widgets/home/model/probe.mjs",
    code: 'import * as auth from "@/features/auth/model/auth.mjs";\nauth;\n',
    message: /through its public entry/,
  },
  {
    name: "browser code importing a slice's server.mjs",
    file: "src/widgets/home/ui/Probe.tsx",
    code: 'import * as auth from "@/features/auth/server.mjs";\nauth;\n',
    message: /server\.mjs is the door for server code/,
  },
  {
    name: "a feature importing a widget",
    file: "src/features/feedback/model/probe.ts",
    code: 'import * as home from "@/widgets/home";\nhome;\n',
    message: /features may import only the layers below it/,
  },
  {
    name: "an entity importing a feature",
    file: "src/entities/program/model/probe.ts",
    code: 'import * as feedback from "@/features/feedback";\nfeedback;\n',
    message: /entities may import only the layers below it/,
  },
  {
    name: "a widget importing app",
    file: "src/widgets/home/ui/Probe.tsx",
    code: 'import * as app from "@/app";\napp;\n',
    message: /widgets may import only the layers below it/,
  },
  {
    name: "an entity importing an entity",
    file: "src/entities/program/model/probe.ts",
    code: 'import * as tutorial from "../../tutorial";\ntutorial;\n',
    message: /entities\/tutorial is not allowed here/,
  },
  {
    name: "a route importing past a slice's server.mjs",
    file: "api/probe.mjs",
    code: 'import { readJson } from "../src/features/api/server/read-json.mjs";\nreadJson;\n',
    message: /api\/ reaches features\/api only through its server\.mjs/,
  },
  {
    name: "browser code importing a route",
    file: "src/widgets/home/ui/probe.ts",
    code: 'import handler from "../../../../api/agent.mjs";\nhandler;\n',
    message: /widgets may import only the layers below it/,
  },
  // The plugin checks every import spelling by default; these fail if a
  // `boundaries/dependency-nodes` setting ever narrows that
  {
    name: "a re-export from another slice",
    file: "src/widgets/assistant/ui/probe.ts",
    code: 'export * from "../../overlays";\n',
    message: /widgets\/overlays is not allowed here/,
  },
  {
    name: "a type-only import from another slice",
    file: "src/widgets/assistant/ui/probe.ts",
    code: 'import type { ModalHost } from "../../overlays";\nexport type Probe = typeof ModalHost;\n',
    message: /widgets\/overlays is not allowed here/,
  },
  {
    name: "a dynamic import of another slice",
    file: "src/widgets/assistant/ui/probe.ts",
    code: 'export const load = () => import("../../overlays");\n',
    message: /widgets\/overlays is not allowed here/,
  },
  {
    name: "persistence importing auth from a file outside the recorded exception",
    file: "src/features/persistence/model/probe.ts",
    code: 'import * as auth from "@/features/auth";\nauth;\n',
    message: /features\/auth is not allowed here/,
  },
  {
    name: "a file of the recorded exception importing a third feature",
    file: "src/features/persistence/model/sync-mark.ts",
    code: 'import * as feedback from "@/features/feedback";\nfeedback;\n',
    message: /features\/feedback is not allowed here/,
  },
  {
    name: "auth server code outside the recorded exception importing persistence",
    file: "src/features/auth/model/probe.mjs",
    code: 'import * as persistence from "../../persistence/server.mjs";\npersistence;\n',
    message: /features\/persistence is not allowed here/,
  },
  {
    name: "a file of the recorded exception importing past the other slice's entry",
    file: "src/features/persistence/model/sync-mark.ts",
    code: 'import * as session from "@/features/auth/model/session";\nsession;\n',
    message: /through its public entry/,
  },
];

const ALLOWED = [
  {
    name: "a file of the recorded exception importing inside its own slice",
    file: "src/features/persistence/model/sync-mark.ts",
    code: 'import { report } from "./diagnostics";\nreport;\n',
  },
  {
    name: "a widget importing a feature and shared through their entries",
    file: "src/widgets/home/ui/Probe.tsx",
    code: 'import * as feedback from "@/features/feedback";\nimport { uuid } from "@/shared/lib/ids";\nfeedback;\nuuid;\n',
  },
  {
    name: "a test's mock rebuilding a slice's entry from the modules behind it",
    file: "src/app/Probe.test.tsx",
    code: 'vi.mock("@/features/feedback", async () => ({\n  context: await import("@/features/feedback/model/context"),\n}));\n',
  },
  {
    name: "a route importing a slice's server.mjs and shared",
    file: "api/probe.mjs",
    code: 'import { readJson } from "../src/features/api/server.mjs";\nimport { agentEnv } from "../src/shared/config/server-env.mjs";\nreadJson;\nagentEnv;\n',
  },
  {
    name: "a slice's integration spec driving its route",
    file: "src/features/agent/probe.integration.spec.ts",
    code: 'import handler from "../../../api/agent.mjs";\nhandler;\n',
  },
  {
    name: "server code importing another slice's server.mjs",
    file: "src/widgets/home/model/probe.mjs",
    code: 'import * as auth from "../../../features/auth/server.mjs";\nauth;\n',
  },
  {
    name: "a slice importing a path inside itself",
    file: "src/widgets/home/ui/Probe.tsx",
    code: 'import * as telemetry from "../model/telemetry";\ntelemetry;\n',
  },
  // Passes whatever the rule does, since a file outside the layers is never
  // linted by it; it pins the decision to leave the legacy roots alone
  {
    name: "a legacy root importing a path inside a slice",
    file: "src/components/Probe.tsx",
    code: 'import * as context from "@/features/feedback/model/context";\ncontext;\n',
  },
];

// The git hooks run `lint-changed.mjs` from the repository root with ESLint's
// cwd in client-v2; the plugin and the resolver read `process.cwd()`, so the
// test moves the process there
describe("eslint-layers.js linted from a process in the repository root", () => {
  it("still places files in their layers", async () => {
    const root = path.dirname(cwd);
    const startDir = process.cwd();
    process.chdir(root);
    try {
      const eslint = untypedEslintAt(cwd);
      const [result] = await eslint.lintText(
        'import { ModalHost } from "../../overlays";\nModalHost;\n',
        { filePath: path.join(cwd, "src/widgets/assistant/ui/Probe.tsx") }
      );
      const errors = result.messages.filter(
        (m) => m.ruleId === "boundaries/dependencies"
      );
      assert.equal(errors.length, 1, JSON.stringify(result.messages));
    } finally {
      process.chdir(startDir);
    }
  });
});

describe("eslint-layers.js", () => {
  for (const { name, file, code, message } of VIOLATIONS) {
    it(`fails ${name}`, async () => {
      const errors = await layerMessages(file, code);
      assert.equal(errors.length, 1, JSON.stringify(errors));
      assert.equal(errors[0].severity, 2);
      assert.match(errors[0].message, message);
    });
  }

  for (const { name, file, code } of ALLOWED) {
    it(`allows ${name}`, async () => {
      assert.deepEqual(await layerMessages(file, code), []);
    });
  }
});

const OWNED_LITERAL = "layers/owned-literal";

const ownedLiteralErrors = async (file, code) => {
  const [result] = await untypedEslintAt(cwd).lintText(code, {
    filePath: file,
  });
  return result.messages.filter((m) => m.ruleId === OWNED_LITERAL);
};

const assertOwnerNamed = (errors) => {
  assert.equal(errors.length, 1, JSON.stringify(errors));
  assert.equal(errors[0].severity, 2);
  assert.match(errors[0].message, /entities\/cluster/);
};

/** The owned-literal errors of `code` at `file`, read in the enclosing describe's `before` hook */
const lintedBefore = (file, code) => {
  let errors;
  before(async () => {
    errors = await ownedLiteralErrors(file, code);
  });
  return () => errors;
};

const DEVNET = 'export const c = "devnet";\n';
const OUTSIDE_OWNER = ["src/widgets/home/model/probe.ts", "api/probe.mjs"];

// Scenario titles stay literal: the coverage check reads only literal titles
describe("client-v2-layers: A cluster name outside its owner", () => {
  describe('WHEN a production file under `src/` or `api/` outside `src/entities/cluster/` holds the string `"devnet"`', () => {
    const errorsOf = OUTSIDE_OWNER.map((file) => lintedBefore(file, DEVNET));

    it("THEN fails `yarn lint` with an error naming `entities/cluster`", () => {
      for (const errors of errorsOf) assertOwnerNamed(errors());
    });
  });
});

describe("client-v2-layers: A cluster name in a legacy root", () => {
  describe('WHEN a file under `src/utils/` holds the string `"devnet"`', () => {
    const errors = lintedBefore("src/utils/probe.ts", DEVNET);

    it("THEN fails `yarn lint` with an error naming `entities/cluster`", () =>
      assertOwnerNamed(errors()));
  });
});

describe("client-v2-layers: A cluster name inside its owner", () => {
  describe('WHEN a file under `src/entities/cluster/` holds the string `"devnet"`', () => {
    const errors = lintedBefore("src/entities/cluster/model/probe.ts", DEVNET);

    it("THEN reports no `layers/owned-literal` error", () =>
      assert.deepEqual(errors(), []));
  });
});

describe("client-v2-layers: A cluster name in a test file", () => {
  describe('WHEN a test file outside `src/entities/cluster/` holds the string `"devnet"`', () => {
    const errors = lintedBefore("src/widgets/home/model/probe.test.ts", DEVNET);

    it("THEN reports no `layers/owned-literal` error", () =>
      assert.deepEqual(errors(), []));
  });
});

describe("client-v2-layers: A cluster name only in an in-source test block", () => {
  describe('WHEN a file outside the owner holds the string `"devnet"` only inside its `if (import.meta.vitest)` block', () => {
    const errors = lintedBefore(
      "src/widgets/home/model/probe.ts",
      'if (import.meta.vitest) {\n  console.info("devnet");\n}\n'
    );

    it("THEN reports no `layers/owned-literal` error", () =>
      assert.deepEqual(errors(), []));
  });
});

describe("client-v2-layers: A cluster name in the else branch of an in-source test block", () => {
  describe('WHEN a file outside the owner holds the string `"devnet"` in the `else` branch of its `if (import.meta.vitest)` block', () => {
    const errors = lintedBefore(
      "src/widgets/home/model/probe.ts",
      'if (import.meta.vitest) {\n} else {\n  console.info("devnet");\n}\n'
    );

    it("THEN fails `yarn lint` with an error naming `entities/cluster`", () =>
      assertOwnerNamed(errors()));
  });
});

const STALE = {
  missing: (file) => `${file} does not exist`,
  clean: (file) => `${file} spells no cluster name`,
};

/** Each listed file that `read` finds no text for, or that spells no cluster name, as a {@link STALE} line */
const staleEntriesWith = (read) => async (files) => {
  const on = layersConfig.find((o) => Array.isArray(o.rules?.[OWNED_LITERAL]))
    .rules[OWNED_LITERAL];
  // The override comes after the baseline's "off", so the rule runs on the listed files
  const eslint = untypedEslintWith({ [OWNED_LITERAL]: on })(cwd);
  const stale = [];
  for (const file of files) {
    const text = await read(file);
    if (text === undefined) {
      stale.push(STALE.missing(file));
      continue;
    }
    const [result] = await eslint.lintText(text, { filePath: file });
    if (!result.messages.some((m) => m.ruleId === OWNED_LITERAL)) {
      stale.push(STALE.clean(file));
    }
  }
  return stale;
};

const readOnDisk = (file) =>
  fs
    .readFile(path.join(cwd, file), ENCODING)
    .catch((e) => (e.code === "ENOENT" ? undefined : Promise.reject(e)));

/** The loaded config exposes the baseline only as the `files` of the entry that turns the owned-literal rule off */
const baselineOf = (config) =>
  config.find((o) => o.rules?.[OWNED_LITERAL] === "off")?.files ?? [];

/** eslint-layers.js loaded again with `baseline` in place of its JSON file */
const layersConfigWith = (baseline) => {
  const saved = [LAYERS_MODULE, BASELINE_MODULE].map((id) => [
    id,
    requireHere.cache[id],
  ]);
  const stub = new Module(BASELINE_MODULE);
  stub.exports = baseline;
  stub.loaded = true;
  delete requireHere.cache[LAYERS_MODULE];
  requireHere.cache[BASELINE_MODULE] = stub;
  try {
    return requireHere(LAYERS_MODULE);
  } finally {
    for (const [id, cached] of saved) requireHere.cache[id] = cached;
  }
};

describe("the owned-literal baseline", () => {
  it("lists, sorted, only files that still spell a cluster name", async () => {
    const files = baselineOf(layersConfig);
    assert.deepEqual(await staleEntriesWith(readOnDisk)(files), []);
    assert.deepEqual(files, files.toSorted());
  });
});

const PROBE = "src/widgets/home/model/probe.ts";
const MISSING = "src/widgets/home/model/missing.ts";
const probeHolding = (text) => async (file) =>
  file === PROBE ? text : undefined;

/** The stale entries of the baseline list `listed` loads into eslint-layers.js, read in the enclosing describe's `before` hook */
const staleOfBaseline = (read, listed) => {
  let stale;
  before(async () => {
    stale = await staleEntriesWith(read)(baselineOf(layersConfigWith(listed)));
  });
  return () => stale;
};

describe("client-v2-layers: A listed file that no longer spells a cluster name", () => {
  describe("WHEN a file on the rule's baseline list holds no cluster name", () => {
    const stale = staleOfBaseline(probeHolding("export const c = 1;\n"), [
      PROBE,
    ]);

    it("THEN fails `scripts/eslint-layers.test.mjs`, naming the file", () =>
      assert.deepEqual(stale(), [STALE.clean(PROBE)]));
  });
});

describe("client-v2-layers: A listed file that no longer exists", () => {
  describe("WHEN the rule's baseline list names a file that does not exist", () => {
    const stale = staleOfBaseline(readOnDisk, [MISSING]);

    it("THEN fails `scripts/eslint-layers.test.mjs`, naming the file", () =>
      assert.deepEqual(stale(), [STALE.missing(MISSING)]));
  });
});

describe("an empty owned-literal baseline", () => {
  it("still lints, the rule on every file", async () => {
    const eslint = new ESLint({
      cwd,
      overrideConfigFile: true,
      overrideConfig: layersConfigWith([]),
    });
    const [result] = await eslint.lintText(DEVNET, {
      filePath: "api/probe.mjs",
    });
    assert.deepEqual(
      result.messages.map((m) => m.ruleId),
      [OWNED_LITERAL]
    );
  });
});

const PACKAGE_JSON = "package.json";
const LINT_LAYERS = "lint:layers";
const API_ROOT = "api";

// A package script cannot read layers.json, so it holds a copy this test pins
describe(`the ${LINT_LAYERS} script`, () => {
  it("lints each layer of layers.json and api/", async () => {
    const model = requireHere("../layers.json");
    const { scripts } = JSON.parse(
      await fs.readFile(path.join(cwd, PACKAGE_JSON), ENCODING)
    );
    const folders = scripts[LINT_LAYERS].split(" ")
      .filter((word) => !word.startsWith("-"))
      .slice(1);
    assert.deepEqual(
      folders,
      model.layers
        .map((layer) => path.posix.join(model.root, layer))
        .concat(API_ROOT)
    );
  });
});

// A new import across the pair, in a listed file or a newly listed one, or a
// listed file that stopped importing across, fails here
describe("the recorded exception", () => {
  it("warns on exactly the known imports and fails none", async () => {
    const files = layersConfig.find(
      (o) => o.rules !== undefined && "layers/recorded-exception" in o.rules
    ).files;
    const results = await untypedEslintAt(cwd).lintFiles(files);
    const found = results.flatMap((result) =>
      result.messages
        .filter((m) => LAYER_RULES.has(m.ruleId))
        .map((m) => [
          path.relative(cwd, result.filePath),
          m.ruleId,
          m.severity,
          m.message.match(/imports "([^"]+)"/)?.[1],
        ])
    );
    const expected = Object.entries(RECORDED_IMPORTS).map(
      ([file, specifier]) => [file, "layers/recorded-exception", 1, specifier]
    );
    assert.deepEqual(found.sort(), expected.sort());
  });
});
