import { PublicKey } from "@solana/web3.js";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BPF_LOADER_UPGRADEABLE_ID } from "@/entities/bpf-loader";

import { useDeployPath } from "./use-deploy-path";

const KORA_PROGRAM = new PublicKey(
  "8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR"
);
const PROGRAM_DATA = new PublicKey(
  "5ZWj7a1f8tWkjBESHKgrLmXshuXxqeY9SYcfbshpAqPG"
);
const NEXT_PROGRAM = new PublicKey(
  "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi"
);
const PAYER = new PublicKey("6QqhM6ffwu1gjQ5Da5wqjSFmQZeoh4Gmyb6hAxBUcYAH");

const env = vi.hoisted(() => ({
  program: undefined as unknown,
  connection: undefined as unknown,
  programInfoChanged: new Set<() => void>(),
}));

// The legacy barrel reads webpack's globals and imports the wasm packages, which a plain test lacks
vi.mock("@/utils", () => {
  const programInfo = {
    get pk() {
      return env.program;
    },
    onChain: undefined,
    onDidChange: Object.assign(
      (cb: () => void) => {
        env.programInfoChanged.add(cb);
        return { dispose: () => env.programInfoChanged.delete(cb) };
      },
      { getValue: (): unknown => programInfo }
    ),
  };
  return {
    PgConnection: {
      cluster: "devnet",
      get current() {
        return env.connection;
      },
    },
    PgExplorer: { currentWorkspaceName: "counter" },
    PgProgramInfo: programInfo,
    PgWallet: { onDidChangeCurrent: () => ({ dispose: () => undefined }) },
  };
});

beforeEach(() => {
  vi.stubEnv("REACT_APP_KORA_DEPLOY", "true");
  vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({ result: { signer_address: PAYER.toBase58() } })
  );
  env.program = KORA_PROGRAM;
  env.connection = {
    getAccountInfo: async (address: PublicKey) => {
      // The next program's read is still under way
      if (address.equals(NEXT_PROGRAM)) return new Promise(() => undefined);
      if (address.equals(KORA_PROGRAM)) {
        const data = new Uint8Array(36);
        data[0] = 2;
        data.set(PROGRAM_DATA.toBytes(), 4);
        return { owner: BPF_LOADER_UPGRADEABLE_ID, data };
      }
      // The program data's header: tag 3, an upgrade authority, the paymaster
      const data = new Uint8Array(45);
      data[0] = 3;
      data[12] = 1;
      data.set(PAYER.toBytes(), 13);
      return { owner: BPF_LOADER_UPGRADEABLE_ID, data, space: 1000 };
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("features/deploy/model/use-deploy-path", () => {
  it("claims no path for the next program until its own state is read", async () => {
    const { result } = renderHook(() => useDeployPath(true));
    await waitFor(() =>
      expect(result.current).toMatchObject({ path: "kora", redeploy: true })
    );

    env.program = NEXT_PROGRAM;
    act(() => {
      for (const cb of env.programInfoChanged) cb();
    });

    expect(result.current).toBe("reading");
  });

  it("says the path is unknown once the program's state could not be read", async () => {
    env.connection = {
      getAccountInfo: async () => {
        throw new Error("the RPC is down");
      },
    };
    const { result } = renderHook(() => useDeployPath(true));

    expect(result.current).toBe("reading");
    await waitFor(() => expect(result.current).toBe("unknown"));
  });

  it("claims no path where the Kora path is not offered", () => {
    vi.stubEnv("REACT_APP_KORA_DEPLOY", "false");
    const { result } = renderHook(() => useDeployPath(true));

    expect(result.current).toBeUndefined();
  });
});
