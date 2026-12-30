import { PublicKey } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as deploySlice from "@/features/deploy";

import { PgProgramInfo, PgServer } from "../../utils";
import { PgServerError } from "../../utils/server-error";
import { TerminalLineError } from "../../utils/terminal/line-error";
import { processKoraDeploy } from "./deploy-kora";
import { forgetOpenBuffer, recordOpenBuffer } from "./open-buffers";
import { RebuildNeededError } from "./rebuild-needed";

/** A program of this sBPF version: a 64-bit little-endian ELF whose `e_flags` is the version */
const sbpf = (version: number) => {
  const bytes = new Uint8Array(100);
  bytes.set([0x7f, 0x45, 0x4c, 0x46, 2, 1]);
  new DataView(bytes.buffer).setUint32(48, version, true);
  return bytes;
};

/** What reached the Kora run: the grant's reserve and every request come after this */
const kora = vi.hoisted(() => ({
  run: vi.fn(),
}));

vi.mock("./open-buffers", () => ({
  recordOpenBuffer: vi.fn(async () => undefined),
  forgetOpenBuffer: vi.fn(async () => undefined),
}));

// The legacy barrel reads webpack's globals and imports wasm packages a plain test lacks
vi.mock("../../utils", () => {
  // SIMD-0500's feature account: active (an `Option<u64>` that is `Some`)
  const connection = {
    rpcEndpoint: "https://devnet.test",
    getAccountInfo: vi.fn(async () => ({ data: Buffer.from([1, 0]) })),
  };
  return {
    PgConnection: {
      current: connection,
      getReadBufferConnection: () => connection,
    },
    PgProgramInfo: {
      uuid: "build-1" as string | undefined,
      importedProgram: undefined,
      kp: { publicKey: { toBase58: () => "Program1111" } } as unknown,
      // The selected id: a custom one comes before the keypair's
      pk: { toBase58: () => "Program1111" } as unknown,
    },
    PgServer: { deploy: vi.fn() },
    PgTerminal: { println: vi.fn() },
    PgWallet: { current: { publicKey: { toBase58: () => "Wa11et" } } },
  };
});

const BUFFER = new PublicKey(new Uint8Array(32).fill(1));
const PAYER = new PublicKey(new Uint8Array(32).fill(2));

const signal = new AbortController().signal;
const lockStop = vi.fn();

afterEach(() => {
  vi.restoreAllMocks();
});

describe("A Kora deploy checks the binary before it spends the paymaster's SOL", () => {
  /** Every request of the deploy; the played run sends one through the real transport */
  let requests: string[];

  beforeEach(() => {
    kora.run.mockResolvedValue({
      signature: "sig",
      cost: 0,
      upgraded: false,
      path: "kora",
      cluster: "devnet",
    });
    requests = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      requests.push(String(url));
      return Response.json({ result: { signature: "kora-sig" } });
    });
    vi.spyOn(deploySlice, "runKoraDeployWithQuotaWith").mockImplementation(
      (deps) => async (input) => {
        await deps.openBuffers.record({ address: BUFFER, authority: PAYER });
        await deps.transport.signAndSend("dHg=", "user-1");
        await deps.openBuffers.forget(BUFFER);
        return await kora.run(input);
      }
    );
    PgProgramInfo.uuid = "build-1";
    // eslint-disable-next-line unicorn/no-null -- `PgProgramInfo.importedProgram` is `null` without an import
    PgProgramInfo.importedProgram = null;
  });

  describe("client-v2-kora-deploy: Build the cluster refuses", () => {
    it("asks for a new build of sBPF v0 the cluster refuses, before the grant", async () => {
      vi.mocked(PgServer.deploy).mockResolvedValue(sbpf(0));
      await expect(processKoraDeploy(lockStop, signal)).rejects.toThrow(
        new RebuildNeededError(
          "This build is sBPF v0, which this network no longer deploys. Build it again, then deploy."
        )
      );
      expect(requests).toEqual([]);
    });
  });

  describe("client-v2-kora-deploy: Build no longer held", () => {
    it("asks for a new build the build server no longer holds, before the grant", async () => {
      vi.mocked(PgServer.deploy).mockRejectedValue(
        new PgServerError({
          url: "https://server.test/deploy/build-1",
          status: 500,
          body: "Program is not built",
        })
      );
      await expect(processKoraDeploy(lockStop, signal)).rejects.toThrow(
        RebuildNeededError
      );
      expect(requests).toEqual([]);
    });
  });

  describe("client-v2-kora-deploy: Imported file that is no program", () => {
    it("stops an imported file that is no program, naming the import, before the grant", async () => {
      PgProgramInfo.importedProgram = {
        bytes: new Uint8Array(100),
        fileName: "notes.txt",
      };
      const error = await processKoraDeploy(lockStop, signal).catch(
        (e: unknown) => e
      );
      expect(error).toBeInstanceOf(TerminalLineError);
      expect(error).not.toBeInstanceOf(RebuildNeededError);
      expect((error as Error).message).toContain(
        "`.so` that `cargo build-sbf` writes"
      );
      expect(requests).toEqual([]);
    });
  });

  it("deploys an sBPF v3 build through Kora", async () => {
    const bytes = sbpf(3);
    vi.mocked(PgServer.deploy).mockResolvedValue(bytes);
    const result = await processKoraDeploy(lockStop, signal);
    expect(kora.run).toHaveBeenCalledWith(
      expect.objectContaining({ bytes, signal })
    );
    expect(result.signature).toBe("sig");
    // What the refused deploys above must not reach
    expect(requests).toHaveLength(1);
  });

  it("records the run's buffer where own-SOL deploys record theirs", async () => {
    vi.mocked(PgServer.deploy).mockResolvedValue(sbpf(3));
    vi.mocked(recordOpenBuffer).mockClear();
    vi.mocked(forgetOpenBuffer).mockClear();

    await processKoraDeploy(lockStop, signal);

    expect(recordOpenBuffer).toHaveBeenCalledExactlyOnceWith({
      address: BUFFER.toBase58(),
      authority: PAYER.toBase58(),
      endpoint: "https://devnet.test",
      cluster: "devnet",
      at: expect.any(String),
    });
    expect(forgetOpenBuffer).toHaveBeenCalledExactlyOnceWith(BUFFER.toBase58());
  });

  it("client-v2-kora-deploy: Project switched during the download", async () => {
    const started = { pk: PgProgramInfo.pk, kp: PgProgramInfo.kp };
    const other = { toBase58: () => "Other1111" };
    vi.mocked(PgServer.deploy).mockImplementation(async () => {
      Object.assign(PgProgramInfo, { pk: other, kp: { publicKey: other } });
      return sbpf(3);
    });
    kora.run.mockClear();
    try {
      await processKoraDeploy(lockStop, signal);
    } finally {
      Object.assign(PgProgramInfo, started);
    }
    expect(kora.run).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        programId: started.pk,
        programKeypair: started.kp,
      })
    );
  });

  it("deploys to the selected program id, a custom one before the keypair's, and passes the stop lock", async () => {
    vi.mocked(PgServer.deploy).mockResolvedValue(sbpf(3));
    const keypair = PgProgramInfo.kp;
    const selected = PgProgramInfo.pk;
    const custom = { toBase58: () => "Custom1111" };
    Object.assign(PgProgramInfo, { pk: custom });
    try {
      await processKoraDeploy(lockStop, signal);
    } finally {
      Object.assign(PgProgramInfo, { pk: selected });
    }
    expect(kora.run).toHaveBeenCalledWith(
      expect.objectContaining({
        programId: custom,
        programKeypair: keypair,
        lockStop,
      })
    );
  });
});
