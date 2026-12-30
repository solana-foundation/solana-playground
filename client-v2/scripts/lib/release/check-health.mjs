// Checks a parked server version before cicd.yml sends it traffic: it refuses a build without a key, and builds a program the clusters accept.
// Usage: SERVER_URL=<the version's own URL> node check-health.mjs <the app.yaml it was deployed with>
// Loaded alone: cicd.yml runs it with bare `node`, before any install, so it imports nothing but node's own modules
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const TEMPLATE = new URL(
  "../../../src/frameworks/anchor/files/src/lib.rs",
  import.meta.url
);
/** Past the server's own limit on one build request, `REQUEST_TIME_LIMIT` in server/src/routes/build.rs */
const TIMEOUT_MS = 300_000;
const ATTEMPTS = 5;
const RETRY_MS = 15_000;
/** What App Engine's proxy answers while a new instance is not reachable yet */
const STARTING = new Set([502, 503, 504]);

const ELF_MAGIC = 0x7f454c46;
const ELF_FLAGS_OFFSET = 48;
/** `e_flags` of sBPF v0 to v2, the last with its legacy value too; every cluster refuses to deploy them (SIMD-0500) */
const REFUSED_FLAGS = new Set([0, 1, 2, 0x20]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {string} appYaml the text `api-keys.sh add` wrote its line to
 * @returns {string} the first key of `PG_API_KEYS`
 * @throws {Error} when there is none
 */
export function readKey(appYaml) {
  const line = appYaml.match(/^ {2}PG_API_KEYS: (".*")$/m);
  const key = line
    ? JSON.parse(line[1])
        .split(",")
        .map((entry) => entry.trim())
        .find(Boolean)
    : undefined;
  if (!key) throw new Error("The version was deployed without API keys");
  return key;
}

/**
 * @param {Uint8Array} bytes what the server gave as the built program
 * @throws {Error} unless it is a program the clusters accept
 */
export function assertDeployable(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    view.byteLength < ELF_FLAGS_OFFSET + 4 ||
    view.getUint32(0) !== ELF_MAGIC
  ) {
    throw new Error(`The built program is no ELF file: ${bytes.length} bytes`);
  }
  const flags = view.getUint32(ELF_FLAGS_OFFSET, true);
  if (REFUSED_FLAGS.has(flags)) {
    throw new Error(
      `The built program has e_flags ${flags}, an sBPF version the clusters refuse`
    );
  }
}

/** Waits `retryMs` between tries, for a version whose instance is still starting */
const requestWith = (retryMs) => async (url, init) => {
  for (let attempt = 1; ; attempt++) {
    let failure;
    try {
      const response = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!STARTING.has(response.status)) return response;
      failure = new Error(`${url.pathname} answered ${response.status}`);
    } catch (error) {
      failure = new Error(`${url.pathname} did not answer: ${error.message}`, {
        cause: error,
      });
    }
    if (attempt === ATTEMPTS) throw failure;
    console.log(`${failure.message}; trying again`);
    await sleep(retryMs);
  }
};

/**
 * @param {number} retryMs
 * @returns {(server: { url: string, key: string }) => Promise<void>} rejects
 * with the reason when the version must not get traffic
 */
export const checkHealthWith =
  (retryMs) =>
  async ({ url, key }) => {
    const request = requestWith(retryMs);
    const buildWith = (headers) =>
      request(new URL("/build", url), {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({
          files: [["/src/lib.rs", readFileSync(TEMPLATE, "utf8")]],
        }),
      });

    const open = await buildWith({});
    if (open.status !== 401) {
      throw new Error(`A build without a key answered ${open.status}, not 401`);
    }

    const built = await buildWith({ "x-api-key": key });
    if (!built.ok) {
      throw new Error(
        `The build answered ${built.status}: ${await built.text()}`
      );
    }
    const { uuid, stderr } = await built.json();
    const program = await request(new URL(`/deploy/${uuid}`, url), {
      headers: { "x-api-key": key },
    });
    if (!program.ok) {
      // The build route answers 200 to a program that does not compile, too
      throw new Error(
        `The template did not build (/deploy answered ${program.status}):\n${stderr}`
      );
    }
    assertDeployable(new Uint8Array(await program.arrayBuffer()));
  };

// Realpath: if this ever read false on a CI path, the step would pass having checked nothing
if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await checkHealthWith(RETRY_MS)({
      url: process.env.SERVER_URL,
      key: readKey(readFileSync(process.argv[2], "utf8")),
    });
    console.log("Healthy: refuses a build without a key, and builds a program");
  } catch (error) {
    // An annotation is one line; the compiler's output goes below it
    const [reason, ...details] = error.message.split("\n");
    console.error(`::error::${reason}`);
    if (details.length > 0) console.error(details.join("\n"));
    process.exit(1);
  }
}
