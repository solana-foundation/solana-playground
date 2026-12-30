// Runs the plan and migrate scripts of production-db.yml (`.github/scripts/`)
// against migrations folders made per test. The migrate script runs against
// stub `dbmate` and `psql` on PATH, which answer from a scripted state, and,
// where dbmate and sqlite3 are installed, against the real dbmate on SQLite.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "../../../.github/scripts");
const PLAN = join(SCRIPTS, "production-db-plan.sh");
const MIGRATE = join(SCRIPTS, "production-db-migrate.sh");

const MASTER = ["20261105120000_a.sql", "20261123120000_b.sql"];

let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "production-db-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const folder = (name, files) => {
  const path = join(dir, name);
  mkdirSync(path, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    writeFileSync(join(path, file), text);
  }
  return path;
};
const masterFiles = () =>
  Object.fromEntries(MASTER.map((name) => [name, "select 1;\n"]));

const run = (script, args, env) =>
  spawnSync("bash", [script, ...args], { encoding: "utf8", env });
const read = (name) => {
  try {
    return readFileSync(join(dir, name), "utf8");
  } catch (error) {
    // A script that stops early writes no output or summary file, which reads as empty; any other error is a broken test
    if (error.code === "ENOENT") return "";
    throw error;
  }
};

describe("production-db-plan.sh", () => {
  // `setup` turns the branch's copy of master's migrations into the case's
  const plan = (label, setup) => {
    const master = folder("master", masterFiles());
    const branch = folder("branch", masterFiles());
    setup(branch);
    return run(PLAN, [master, branch], {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      GITHUB_STEP_SUMMARY: join(dir, "summary"),
      GITHUB_OUTPUT: join(dir, "output"),
      DRY_RUN: "false",
      LABEL: label,
      SHA: "abc123",
    });
  };

  it("passes a migration that sorts after master's newest and shows its SQL", () => {
    const result = plan("PR #9 (hoodieshq:feat)", (b) =>
      writeFileSync(
        join(b, "20261201000000_drafts.sql"),
        "-- ````\ncreate table drafts ();\n"
      )
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(read("output"), /^added=20261201000000_drafts\.sql$/m);
    assert.match(result.stdout, /PR #9 \(hoodieshq:feat\) at abc123/);
    // A fence longer than the file's longest run of backticks
    assert.match(
      read("summary"),
      /### `20261201000000_drafts\.sql`\n\n`````sql\n-- ````\ncreate table drafts \(\);\n`````\n/
    );
  });

  describe("client-v2-production-database: A branch behind master is refused", () => {
    const refused = (setup, message) => {
      const result = plan("Branch `feat`", setup);
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stdout, message);
      assert.doesNotMatch(read("output"), /added=/);
    };

    it("lacking one of master's migrations", () =>
      refused(
        (b) => rmSync(join(b, MASTER[0])),
        /lacks master's migration 20261105120000_a\.sql: rebase/
      ));

    it("changing one of master's migrations", () =>
      refused(
        (b) => writeFileSync(join(b, MASTER[0]), "select 2;\n"),
        /changes master's migration 20261105120000_a\.sql/
      ));

    it("adding a migration without a version", () =>
      refused(
        (b) => writeFileSync(join(b, "add_drafts.sql"), "x"),
        /add_drafts\.sql: a migration's name must be/
      ));

    it("adding a name that could hide SQL in the summary", () =>
      refused(
        (b) => writeFileSync(join(b, "2099_a\n<!--\n.sql"), "x"),
        /::error::Branch `feat`'s \$'2099_a\\n<!--\\n\.sql': a migration's name must be/
      ));

    it("adding a symlink", () =>
      refused(
        (b) => symlinkSync("/etc/hosts", join(b, "20261201000000_link.sql")),
        /20261201000000_link\.sql is not a regular file/
      ));

    it("reusing a version master has", () =>
      refused(
        (b) => writeFileSync(join(b, "20261123120000_drafts.sql"), "x"),
        /adds 20261123120000_drafts\.sql with version 20261123120000, which master's 20261123120000_b\.sql already has/
      ));

    it("adding two migrations with one version", () =>
      refused((b) => {
        writeFileSync(join(b, "20261201000000_x.sql"), "x");
        writeFileSync(join(b, "20261201000000_y.sql"), "y");
      }, /adds (20261201000000_x\.sql and 20261201000000_y\.sql|20261201000000_y\.sql and 20261201000000_x\.sql) with the same version 20261201000000/));

    it("adding a version that sorts before master's newest", () =>
      refused(
        (b) => writeFileSync(join(b, "20261110000000_old.sql"), "x"),
        /adds 20261110000000_old\.sql, whose version 20261110000000 does not sort after master's newest, 20261123120000/
      ));
  });
});

// What the stubs answer. `status`: the lines dbmate prints; `applied`: the
// versions psql reads from schema_migrations, or NO_TABLE; the exit codes of
// `dbmate migrate` and of every psql call.
const NO_TABLE = undefined;
const healthy = (status, applied) => ({
  status,
  applied,
  migrateExit: 0,
  psqlExit: 0,
});
const migrateFailing = (status, applied) => ({
  status,
  applied,
  migrateExit: 3,
  psqlExit: 0,
});
// Every psql call exits 2, as on a dropped connection
const psqlFailing = (status, applied) => ({
  status,
  applied,
  migrateExit: 0,
  psqlExit: 2,
});

const stubs = ({ status, applied, migrateExit, psqlExit }) => {
  const bin = folder("bin", {});
  const log = join(dir, "dbmate.log");
  writeFileSync(join(dir, "status"), status.join("\n") + "\n");
  writeFileSync(
    join(bin, "dbmate"),
    `#!/usr/bin/env bash
echo "$*" >> "${log}"
case " $* " in
  *" status "*) cat "${join(dir, "status")}" ;;
  *" migrate "*) exit ${migrateExit} ;;
esac
`
  );
  writeFileSync(
    join(bin, "psql"),
    `#!/usr/bin/env bash
[ ${psqlExit} = 0 ] || exit ${psqlExit}
case "$*" in
  *to_regclass*) echo ${applied === NO_TABLE ? "f" : "t"} ;;
  *) printf '%s\\n' ${(applied ?? []).join(" ")} ;;
esac
`
  );
  chmodSync(join(bin, "dbmate"), 0o755);
  chmodSync(join(bin, "psql"), 0o755);
  return { bin, log };
};

// The variables the migrate step gives the script; `run` names the dispatch:
// the branch, the migrations its plan added, and the dry run input.
const migrateEnv = ({ bin, databaseUrl, migrations, run: dispatch }) => ({
  PATH: `${bin}:${process.env.PATH}`,
  HOME: process.env.HOME,
  GITHUB_STEP_SUMMARY: join(dir, "summary"),
  DATABASE_URL: databaseUrl,
  DBMATE_MIGRATIONS_DIR: migrations,
  BRANCH: dispatch.branch,
  ADDED: dispatch.added,
  DRY_RUN: dispatch.dryRun,
});
const BRANCH_RUN = {
  branch: "feat",
  added: "20261201000000_new.sql",
  dryRun: "false",
};
const MASTER_RUN = { branch: "master", added: "", dryRun: "false" };

const migrate = ({ files, stub, run: dispatch }) => {
  const migrations = folder("migrations", files);
  const { bin, log } = stubs(stub);
  const result = run(
    MIGRATE,
    [],
    migrateEnv({
      bin,
      databaseUrl: "postgres://stub@127.0.0.1:5499/solpg",
      migrations,
      run: dispatch,
    })
  );
  return {
    status: result.status,
    stdout: result.stdout,
    calls: readFileSync(log, "utf8"),
  };
};
const FILES = {
  "20261105120000_a.sql": "",
  "20261201000000_new.sql": "",
};

describe("production-db-migrate.sh", () => {
  it("applies with migrate --strict, the order dbmate accepts", () => {
    const result = migrate({
      files: FILES,
      stub: healthy(
        ["[X] 20261105120000_a.sql", "[ ] 20261201000000_new.sql"],
        ["20261105120000"]
      ),
      run: BRANCH_RUN,
    });
    assert.equal(result.status, 0, result.stdout);
    assert.match(result.calls, /^--no-dump-schema migrate --strict$/m);
    assert.match(read("summary"), /### After/);
  });

  it("reports nothing to apply and does not migrate", () => {
    const result = migrate({
      files: FILES,
      stub: healthy(
        ["[X] 20261105120000_a.sql", "[X] 20261201000000_new.sql"],
        ["20261105120000", "20261201000000"]
      ),
      run: BRANCH_RUN,
    });
    assert.equal(result.status, 0, result.stdout);
    assert.match(result.stdout, /Nothing to apply\./);
    assert.match(
      result.stdout,
      /::warning::20261201000000_new\.sql is already applied in production/
    );
    assert.doesNotMatch(result.calls, /migrate/);
  });

  describe("client-v2-production-database: A migration out of order is refused", () => {
    it("when production holds a version the branch lacks", () => {
      const result = migrate({
        files: FILES,
        stub: healthy(
          ["[X] 20261105120000_a.sql", "[ ] 20261201000000_new.sql"],
          ["20261105120000", "20261210000000"]
        ),
        run: BRANCH_RUN,
      });
      assert.equal(result.status, 1);
      assert.match(
        result.stdout,
        /::error::production holds migration 20261210000000, which this branch lacks/
      );
      assert.doesNotMatch(result.calls, /migrate/);
    });

    it("when a pending version sorts before an applied one", () => {
      const result = migrate({
        files: {
          "20261105120000_a.sql": "",
          "20261201000000_new.sql": "",
          "20261210000000_later.sql": "",
        },
        stub: healthy(
          [
            "[X] 20261105120000_a.sql",
            "[ ] 20261201000000_new.sql",
            "[X] 20261210000000_later.sql",
          ],
          ["20261105120000", "20261210000000"]
        ),
        run: BRANCH_RUN,
      });
      assert.equal(result.status, 1);
      assert.match(
        result.stdout,
        /pending migration 20261201000000 does not sort after 20261210000000/
      );
      assert.doesNotMatch(result.calls, /migrate/);
    });
  });

  describe("client-v2-production-database: A migration the plan did not show is refused", () => {
    const status = [
      "[X] 20261105120000_a.sql",
      "[ ] 20261120000000_merged.sql",
      "[ ] 20261201000000_new.sql",
    ];
    const files = {
      "20261105120000_a.sql": "",
      "20261120000000_merged.sql": "",
      "20261201000000_new.sql": "",
    };

    it("for a branch, naming master's pending migration", () => {
      const result = migrate({
        files,
        stub: healthy(status, ["20261105120000"]),
        run: BRANCH_RUN,
      });
      assert.equal(result.status, 1);
      assert.match(
        result.stdout,
        /::error::production lacks master's 20261120000000_merged\.sql, which this run's plan did not show: run this workflow for master first/
      );
      assert.doesNotMatch(result.calls, /migrate/);
    });

    it("but applied by a run for master", () => {
      const result = migrate({
        files,
        stub: healthy(status, ["20261105120000"]),
        run: MASTER_RUN,
      });
      assert.equal(result.status, 0, result.stdout);
      assert.match(
        result.stdout,
        /::warning::applying master's 20261120000000_merged\.sql/
      );
      assert.match(result.calls, /migrate --strict/);
    });
  });

  it("warns that a dry run migrates nothing", () => {
    const result = migrate({
      files: FILES,
      stub: healthy(
        ["[X] 20261105120000_a.sql", "[ ] 20261201000000_new.sql"],
        ["20261105120000"]
      ),
      run: { branch: "feat", added: "20261201000000_new.sql", dryRun: "true" },
    });
    assert.equal(result.status, 0, result.stdout);
    assert.match(
      result.stdout,
      /::warning::dry run: 1 migration\(s\) pending, nothing applied; production is not migrated/
    );
    assert.doesNotMatch(result.calls, /migrate/);
  });

  it("writes the status after a failed migration and keeps its exit code", () => {
    const result = migrate({
      files: FILES,
      stub: migrateFailing(
        ["[X] 20261105120000_a.sql", "[ ] 20261201000000_new.sql"],
        ["20261105120000"]
      ),
      run: BRANCH_RUN,
    });
    assert.equal(result.status, 3);
    assert.match(result.stdout, /After:\n\[X\] 20261105120000_a\.sql/);
    assert.match(read("summary"), /### After/);
  });

  it("stops when production's applied versions cannot be read", () => {
    const result = migrate({
      files: FILES,
      stub: psqlFailing(
        ["[X] 20261105120000_a.sql", "[ ] 20261201000000_new.sql"],
        ["20261105120000", "20261210000000"]
      ),
      run: BRANCH_RUN,
    });
    assert.notEqual(result.status, 0, result.stdout);
    assert.doesNotMatch(result.calls, /migrate/);
  });

  it("starts on a database dbmate has not migrated", () => {
    const result = migrate({
      files: FILES,
      stub: healthy(
        ["[ ] 20261105120000_a.sql", "[ ] 20261201000000_new.sql"],
        NO_TABLE
      ),
      run: MASTER_RUN,
    });
    assert.equal(result.status, 0, result.stdout);
    assert.match(result.calls, /migrate --strict/);
  });
});

// The real dbmate, so its arguments are checked as the workflow passes them;
// psql is a stub that reads the SQLite database dbmate migrates.
const has = (tool) =>
  spawnSync("sh", ["-c", `command -v ${tool}`]).status === 0;
const real = has("dbmate") && has("sqlite3");

describe(
  "production-db-migrate.sh with the real dbmate",
  { skip: !real && "needs dbmate and sqlite3" },
  () => {
    it("applies the pending migration", () => {
      const db = join(dir, "db.sqlite3");
      const migrations = folder("migrations", {
        "20261105120000_a.sql":
          "-- migrate:up\ncreate table a (id int);\n-- migrate:down\n",
        "20261201000000_new.sql":
          "-- migrate:up\ncreate table b (id int);\n-- migrate:down\n",
      });
      const bin = folder("bin", {
        psql: `#!/usr/bin/env bash
case "$*" in
  *to_regclass*) [ "$(sqlite3 "${db}" "select count(*) from sqlite_master where name = 'schema_migrations'")" = 1 ] && echo t || echo f ;;
  *) sqlite3 "${db}" "select version from schema_migrations" ;;
esac
`,
      });
      chmodSync(join(bin, "psql"), 0o755);
      const env = migrateEnv({
        bin,
        databaseUrl: `sqlite:${db}`,
        migrations,
        run: BRANCH_RUN,
      });
      // Production already holds master's migration
      rmSync(join(migrations, "20261201000000_new.sql"));
      const seed = spawnSync("dbmate", ["--no-dump-schema", "migrate"], {
        encoding: "utf8",
        env,
      });
      assert.equal(seed.status, 0, seed.stderr);
      writeFileSync(
        join(migrations, "20261201000000_new.sql"),
        "-- migrate:up\ncreate table b (id int);\n-- migrate:down\n"
      );

      const result = run(MIGRATE, [], env);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(
        result.stdout,
        /After:\n\[X\] 20261105120000_a\.sql\n\[X\] 20261201000000_new\.sql/
      );
    });
  }
);
