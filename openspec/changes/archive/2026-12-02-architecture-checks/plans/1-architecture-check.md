# 1 Architecture gates and check: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task by task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `yarn arch:check` fails on an architecture finding of the slices of `client-v2/src` that its exclude list
does not name, and the list only shrinks; four portable gates state the rules the findings test.

**Architecture:** The check is a skill folder, `.claude/skills/quality-architecture/`, beside
`quality-spec-coverage`, and shares its exclude-list code through `.claude/skills/quality-shared/scripts/`. It parses
files with the TypeScript compiler API loaded from `client-v2`, and resolves `export *` with a type checker over the
slice entries. CI and `yarn run check` reach it through `yarn arch:check`; developer flows are Make targets.

**Tech stack:** Node ESM (`.mjs`), `node:test`, the `typescript` package of `client-v2`, GNU Make. No new dependency.

**Spec:** [`../specs/architecture-checks/spec.md`](../specs/architecture-checks/spec.md) and
[`../design.md`](../design.md).

## Global constraints

- Slices are the folders under `client-v2/src/{features,entities,widgets}/`, as `client-v2/eslint-layers.js` defines
  them. Entry files are a slice's `index.ts` and `server.mjs`.
- Production files only: `*.test.*`, `*.spec.*`, `__tests__/`, and `__fixtures__/` are skipped everywhere.
- Finding lines: `cohesion: <layer>/<slice>`, `coupling: <layer>/<slice>`, `unused-export: <layer>/<slice>#<name>`,
  `concept: <name> <path>` with a path relative to the repository root.
- Gates name no path, symbol, or tool of this repository (`.agents/gates/README.md`).
- Test titles: the outer `describe` is `architecture-checks: <scenario>`, with the spec's scenario names; fixtures use
  made-up slice names in a temporary directory.
- No Python. Comments are one line, the non-obvious why. British English in new prose, no em dashes. Markdown is
  formatted by markdownlint, never Prettier; `client-v2`'s `check-format` does not cover `.claude/skills/`, so run
  `yarn --cwd client-v2 prettier --check` on the three skill folders by hand.
- Two commits, one line each, no body, no trailer, no push: `docs(openspec): propose architecture-checks` (this
  change's files) and `feat(quality): add architecture gates and a shrink-only architecture check` (Tasks 1 to 4).

## Review focus

1. A base branch without `excluded.txt` (the PR that adds the check) skips the comparison instead of failing every line.
2. A namespace import, dynamic import, or `export *` of an entry marks every export used; a test import marks none.
3. With the entry files left in the cohesion graph, every slice would be one component; they are left out.
4. On a pull request, `actions/checkout` fetches one commit by default; `git diff <base>...HEAD` needs the merge base,
   so the `checks` job fetches two.
5. A package import never resolves into a slice: only `./`, `../`, and `@/` specifiers are resolved.

---

### Task 1: The shared exclude-list module

**Files:**

- Create: `.claude/skills/quality-shared/scripts/exclude-list.mjs`, `exclude-list.test.mjs`
- Modify: `.claude/skills/quality-spec-coverage/scripts/spec-coverage.mjs`, `spec-coverage.test.mjs`

**Interfaces:**

- Produces: `parseExcluded(text: string): string[]`; `duplicateLines(lines: string[]): string[]`;
  `addedLines(base: string[] | undefined, head: string[], allowed?: Set<string>): string[]`;
  `readExcludedAt(repoDir: string, ref: string, relPath: string): Promise<string[] | undefined>`, which throws on a
  bad ref.
- `spec-coverage.mjs` keeps `addedLines(manualOnBase)(base, head)`, passing `manualOnBase` as `allowed`.

- [ ] **Step 1:** move the parser test, the `addedLines` table (with an `allowed` row), and the git test of the base
  list into `exclude-list.test.mjs`; `spec-coverage.test.mjs` keeps one wiring case for the `(manual)` allowance.
- [ ] **Step 2:** `node --test` over both test files passes, and `yarn --cwd client-v2 spec:coverage` exits 0.

### Task 2: The gates

**Files:**

- Create: `.agents/gates/architecture/{one-owner-per-concept,shared-has-no-domain,cohesive-module,narrow-coupling}.md`
- Modify: `.agents/gates/INDEX.md` (generated)

| Gate | Weight | `test` |
| --- | --- | --- |
| `one-owner-per-concept` | 0.8 | a count of a domain value outside its owner |
| `shared-has-no-domain` | 0.6 | a count of domain values in the lowest layer |
| `cohesive-module` | 0.6 | components of the module's internal import graph |
| `narrow-coupling` | 0.6 | dependencies over the limit, entry exports no caller imports |

- [ ] **Step 1:** write each gate with its rule and a `Fails:` and `Passes:` line.
- [ ] **Step 2:** `node .claude/skills/quality-gates/scripts/lint-gates.mjs --write-index .agents/gates`, then
  `make quality-lint-gates` exits 0.

### Task 3: The check

**Files:**

- Create: `.claude/skills/quality-architecture/scripts/architecture.mjs`, `architecture.test.mjs`, `concepts.json`,
  `excluded.txt` (generated)

**Interfaces:**

- Consumes: Task 1's module.
- Produces: `COUPLING_LIMIT: number`; `EXCLUDED_PATH: string`;
  `analyse(root: string, concepts: object): Promise<{ findings: string[], metrics: { slice, ca, ce }[] }>`;
  `addedLegacyTsx(root: string, base: string): Promise<string[]>`;
  `run(root: string, args: string[]): Promise<{ failed: boolean, lines: string[] }>`, reading `concepts.json` and
  `excluded.txt` under `<root>/.claude/skills/quality-architecture/`.

- [ ] **Step 1: Write the failing tests**, one outer `describe` per scenario of the spec. One fixture tree serves the
  finding scenarios through `analyse`; `run` serves the list scenarios over a one-finding tree, and the base and legacy
  scenarios over a temporary git repository with a `base` tag.
- [ ] **Step 2:** they fail; implement; they pass.
- [ ] **Step 3:** run `--report`, pick the limit (a round number near the 90th percentile of Ce), set
  `COUPLING_LIMIT`, and record the distribution in design.md, decision 6.
- [ ] **Step 4:** `--update-excluded` writes `excluded.txt`; `node .claude/skills/quality-architecture/scripts/architecture.mjs`
  exits 0, and one bogus line makes it exit 1 naming the line.

### Task 4: Wiring and docs

**Files:**

- Modify: `client-v2/package.json` (`arch:check`, and `check` runs it after `spec:coverage`),
  `.github/workflows/reusable-client-v2.yml` (`fetch-depth: 2` and the "Architecture" step after "Scenario coverage"
  in the `checks` job), `Makefile.quality`, `client-v2/CLAUDE.md` ("Layers")
- Create: `.claude/skills/quality-architecture/SKILL.md`

| Target | Runs |
| --- | --- |
| `quality-architecture` | `yarn --cwd client-v2 arch:check $(ARGS)` |
| `quality-architecture-update` | `node .claude/skills/quality-architecture/scripts/architecture.mjs --update-excluded` |
| `quality-architecture-report` | `node .claude/skills/quality-architecture/scripts/architecture.mjs --report` |

- [ ] **Step 1:** the CI step runs `git fetch origin "$GITHUB_BASE_REF"` and `yarn arch:check --base FETCH_HEAD` on
  `pull_request`, otherwise `yarn arch:check`.
- [ ] **Step 2:** `SKILL.md` says when to use the check and, per finding kind, what it means and how to fix it.
- [ ] **Step 3:** `make help` lists the three targets; `yarn --cwd client-v2 run check` passes;
  `yarn --cwd client-v2 arch:check --base foundation/master` exits 0.
- [ ] **Step 4:** tick tasks 1.1 to 1.4 in
  [`tasks.md`](https://github.com/solana-foundation/solana-playground/blob/d032a76d4738559656d987d2e32c2c2028062227/openspec/changes/architecture-checks/tasks.md);
  commit 2.
