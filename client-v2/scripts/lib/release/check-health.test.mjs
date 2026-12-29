import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { assertDeployable, checkHealthWith, readKey } from "./check-health.mjs";

const SCRIPT = fileURLToPath(new URL("./check-health.mjs", import.meta.url));
const KEY = "made-up-key";

/** A 64-bit ELF header whose `e_flags` is `flags` */
const elf = (flags) => {
  const bytes = Buffer.alloc(64);
  bytes.write("\x7fELF", "latin1");
  bytes.writeUInt32LE(flags, 48);
  return bytes;
};

/** Runs the check against a stand-in server, and returns what the server was asked */
async function check({ keyless, starting, build, program }) {
  const requests = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push({ path: request.url, body });
    if (requests.length <= starting) {
      response.writeHead(503).end();
    } else if (request.headers["x-api-key"] !== KEY) {
      response.writeHead(keyless).end();
    } else if (request.url === "/build") {
      response
        .writeHead(build)
        .end(
          JSON.stringify({ uuid: "made-up-uuid", stderr: "error: made up" })
        );
    } else {
      response.writeHead(program ? 200 : 500).end(program);
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await checkHealthWith(1)({
      url: `http://127.0.0.1:${server.address().port}`,
      key: KEY,
    });
  } finally {
    server.closeAllConnections();
    server.close();
  }
  return requests;
}

test("server-release: A healthy version", async () => {
  const requests = await check({
    keyless: 401,
    starting: 0,
    build: 200,
    program: elf(3),
  });
  assert.deepEqual(
    requests.map(({ path }) => path),
    ["/build", "/build", "/deploy/made-up-uuid"]
  );
  const [[path, source]] = JSON.parse(requests[1].body).files;
  assert.equal(path, "/src/lib.rs");
  assert.match(source, /^declare_id!/m);
});

test("waits for a version that is still starting, and gives up on one that never answers", async () => {
  const requests = await check({
    keyless: 401,
    starting: 2,
    build: 200,
    program: elf(3),
  });
  assert.equal(requests.length, 5);
  await assert.rejects(
    check({ keyless: 401, starting: 99, build: 200, program: elf(3) }),
    /\/build answered 503/
  );
});

test("server-release: A version that answers a build without a key", async () => {
  await assert.rejects(
    check({ keyless: 200, starting: 0, build: 200, program: elf(3) }),
    /without a key answered 200, not 401/
  );
});

test("server-release: A version that cannot build a program", async () => {
  await assert.rejects(
    check({ keyless: 401, starting: 0, build: 500, program: elf(3) }),
    /The build answered 500/
  );
  await assert.rejects(
    check({ keyless: 401, starting: 0, build: 200, program: undefined }),
    /did not build.*\nerror: made up/
  );
});

test("server-release: A version that builds what the clusters refuse", async () => {
  await assert.rejects(
    check({ keyless: 401, starting: 0, build: 200, program: elf(0) }),
    /e_flags 0, an sBPF version the clusters refuse/
  );
  for (const flags of [1, 2, 0x20]) {
    assert.throws(() => assertDeployable(elf(flags)), /the clusters refuse/);
  }
  assert.throws(
    () => assertDeployable(Buffer.from("<html>")),
    /no ELF file: 6 bytes/
  );
});

test("reads the first key, and refuses an app.yaml without one", () => {
  assert.equal(
    readKey('env_variables:\n  PG_API_KEYS: " one , two"\n  A: "b"\n'),
    "one"
  );
  assert.throws(() => readKey("env_variables:\n"), /without API keys/);
});

test("exits 1 through a symlink, so a step never passes having checked nothing", () => {
  const link = join(mkdtempSync(join(tmpdir(), "health-")), "check.mjs");
  symlinkSync(SCRIPT, link);
  const { status, stderr } = spawnSync(process.execPath, [link, "/dev/null"], {
    encoding: "utf8",
  });
  assert.equal(status, 1);
  assert.match(stderr, /^::error::The version was deployed without API keys/);
});
