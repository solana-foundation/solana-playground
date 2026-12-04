import type { Page } from "@playwright/test";
import { address, getAddressEncoder, isAddress } from "@solana/kit";
import { readFileSync } from "fs";
import { join } from "path";

import type { TutorialDefinition } from "../../src/entities/tutorial";
import { PLANNED_1_1_2 } from "../../src/features/tutorial-conversation/model/build-logs.fixture";
import hello from "../../src/tutorials/hello-anchor/tutorial.json";

/**
 * The build server for the tutorial specs, answered in the test. A build of
 * the first step's `lib.rs` before its fix fails with the Anchor 1.1.2 server's
 * real log, as the step plans; a build of a program with `struct Hello` passes
 * with a uuid per program and no IDL, so a tutorial calls through the IDL it
 * ships. A deploy downloads the real program of the `hello` that was built,
 * under the program id the build's `declare_id!` named, so the chain runs it.
 */
export interface TestBuildServer {
  /** The `lib.rs` of every build, in order */
  readonly builds: string[];
  /** Requests the build server could not answer as the tutorial expects, and every deploy that threw */
  readonly unhandled: string[];
}

export type HelloAnchor = "world" | "name";

/**
 * Hello Anchor's two programs, built by `bash e2e/build-hello-anchor.sh`
 * from `server/templates/anchor-1.1.2`: `hello()` and `hello(name: String)`
 */
const PROGRAM_FILES: Record<HelloAnchor, string> = {
  world: join(__dirname, "..", "hello-anchor-world.so"),
  name: join(__dirname, "..", "hello-anchor-name.so"),
};

/** The `declare_id!` both programs were built with; `build-hello-anchor.sh` holds the same */
const BUILT_PROGRAM_ID = "FLCbA5rPHLmgEeQSg1CiewVizRGw6Gy5MXc1m17HyxUG";

/** sBPF's `lddw`, which loads a 64-bit immediate split over two instruction slots */
const LDDW = 0x18;

/** Where each 8-byte quarter of `id` sits as a `lddw` immediate in `elf`, which must hold each exactly once */
const lddwOffsetsFor = (elf: Uint8Array) => (id: Uint8Array) =>
  [0, 1, 2, 3].map((quarter) => {
    const low = id.subarray(quarter * 8, quarter * 8 + 4);
    const high = id.subarray(quarter * 8 + 4, quarter * 8 + 8);
    const found: number[] = [];
    for (let at = 0; at + 16 <= elf.length; at += 8) {
      const isMatch =
        elf[at] === LDDW &&
        Buffer.from(elf.subarray(at + 4, at + 8)).equals(low) &&
        Buffer.from(elf.subarray(at + 12, at + 16)).equals(high);
      if (isMatch) found.push(at);
    }
    if (found.length !== 1) {
      throw new Error(
        `expected one lddw of quarter ${quarter} of the declared id, found ${found.length}; rebuild with build-hello-anchor.sh`
      );
    }
    return found[0];
  });

/**
 * The `hello` program with its declared id rewritten to `programId`: Anchor
 * refuses a call under any other id, and compiles `declare_id!` into four
 * `lddw` immediates, so the build answers any program keypair
 */
export const helloAnchorFor =
  (program: HelloAnchor) =>
  (programId: string): Buffer => {
    const elf = readFileSync(PROGRAM_FILES[program]);
    const encode = getAddressEncoder();
    const built = encode.encode(address(BUILT_PROGRAM_ID)).slice();
    const wanted = encode.encode(address(programId)).slice();
    lddwOffsetsFor(elf)(built).forEach((at, quarter) => {
      elf.set(wanted.subarray(quarter * 8, quarter * 8 + 4), at + 4);
      elf.set(wanted.subarray(quarter * 8 + 4, quarter * 8 + 8), at + 12);
    });
    return elf;
  };

/** One build id per program, so a step 4 deploy cannot reuse step 2's bytes */
const UUIDS: Record<HelloAnchor, string> = {
  world: "e2e00000-0000-4000-8000-000000000001",
  name: "e2e00000-0000-4000-8000-000000000002",
};

const PASSED =
  "   Compiling solpg v0.1.0 (/home/solpg/programs)\n    Finished release [optimized] target(s) in 3.92s\n";

/** Whether `lib`'s `hello` takes a `name: String` */
const hasNameArgument = (lib: string) =>
  /fn\s+hello\s*(<[^>]*>)?\s*\([^)]*\bname\s*:\s*String\b/.test(lib);

/** The program id in `lib`'s `declare_id!`, which the app writes before it builds */
const declaredIdOf = (lib: string) =>
  /declare_id!\(\s*"(\w+)"\s*\)/.exec(lib)?.[1];

/** `code` without its `declare_id!` value and its whitespace, so the app's program id and line breaks do not count */
const shapeOf = (code: string) =>
  code
    .replace(/declare_id!\(\s*"\w*"\s*\)/, 'declare_id!("")')
    .replace(/\s+/g, "");

/** The shape of the first step's `lib.rs` at its build: the blocks its beats wrote, without the fix the failure asks for */
const SKELETON = shapeOf(
  (
    (hello as unknown as TutorialDefinition).steps.find(
      (s) => s.id === "write-program"
    )?.beats ?? []
  )
    .flatMap((b) =>
      "writes" in b && b.writes !== undefined && "block" in b.writes
        ? [b.writes.block]
        : []
    )
    .join("\n")
);

export const routeBuildServer = async (
  page: Page
): Promise<TestBuildServer> => {
  const builds: string[] = [];
  const unhandled: string[] = [];
  /** The program id each build declared, by build id */
  const declared = new Map<string, string>();
  await page.route("**/build", async (route) => {
    let files: [string, string][] | undefined;
    try {
      files = (
        route.request().postDataJSON() as { files?: [string, string][] } | null
      )?.files;
    } catch (error) {
      // Not JSON: recorded below with the cause, then refused
      unhandled.push(`build body is not JSON: ${String(error)}`);
      files = undefined;
    }
    if (!Array.isArray(files)) {
      unhandled.push("build with no `files` in its body");
      return route.fulfill({ status: 400, body: "no files" });
    }
    const lib = files.find(([path]) => path.endsWith("src/lib.rs"))?.[1];
    if (lib === undefined) {
      // Not the planned failure: the app sent no lib.rs at all
      unhandled.push(
        `build without src/lib.rs: ${files.map(([p]) => p).join(", ")}`
      );
      return route.fulfill({ status: 400, body: "no src/lib.rs" });
    }
    builds.push(lib);
    const programId = declaredIdOf(lib);
    if (!programId) {
      unhandled.push("build of a lib.rs with no declare_id!");
      return route.fulfill({ status: 400, body: "no declare_id!" });
    }
    // Checked here, so a bad id fails at its build and not inside the deploy's id rewrite
    if (!isAddress(programId)) {
      unhandled.push(
        `build of a lib.rs declaring ${programId}, not an address`
      );
      return route.fulfill({
        status: 400,
        body: "declare_id! is not an address",
      });
    }
    if (shapeOf(lib) === SKELETON) {
      return route.fulfill({
        // eslint-disable-next-line unicorn/no-null -- the server's JSON for a failed build
        json: { stderr: PLANNED_1_1_2, uuid: null, idl: null },
      });
    }
    // Comments aside, so a mention of the struct in one does not compile it
    if (!/struct Hello\b/.test(lib.replace(/\/\/.*$/gm, ""))) {
      unhandled.push(
        `build of a lib.rs that is neither the first step's skeleton nor a program with struct Hello: ${lib.slice(
          0,
          80
        )}`
      );
      return route.fulfill({ status: 400, body: "unexpected lib.rs" });
    }
    const uuid = UUIDS[hasNameArgument(lib) ? "name" : "world"];
    declared.set(uuid, programId);
    // No IDL, as an Anchor 1.1.2 build brings none: the tutorial calls
    // through the one it ships (HOO-2688)
    return route.fulfill({
      // eslint-disable-next-line unicorn/no-null -- the server's JSON for a build with no IDL
      json: { stderr: PASSED, uuid, idl: null },
    });
  });
  await page.route("**/deploy/*", async (route) => {
    const uuid = route.request().url().split("/").pop() ?? "";
    const program = (Object.keys(UUIDS) as HelloAnchor[]).find(
      (key) => UUIDS[key] === uuid
    );
    const programId = declared.get(uuid);
    if (!program || !programId) {
      unhandled.push(`deploy of an unknown build ${uuid}`);
      return route.fulfill({ status: 404, body: "" });
    }
    try {
      return await route.fulfill({
        contentType: "application/octet-stream",
        body: helloAnchorFor(program)(programId),
      });
    } catch (error) {
      unhandled.push(
        `deploy of ${uuid} threw: ${
          error instanceof Error ? error.stack : String(error)
        }`
      );
      return route.fulfill({ status: 500, body: "" });
    }
  });
  return { builds, unhandled };
};
