// A Kora program's closing date as the stage bar shows it: the real date source reads a fake devnet
import { PublicKey } from "@solana/web3.js";
import { act, render, screen } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { BPF_LOADER_UPGRADEABLE_ID } from "@/entities/bpf-loader";
import { TooltipProvider } from "@/shared/ui/tooltip";

import { PgProgramCloses } from "../model/program-closes";
import ProgramCloses from "./ProgramCloses";

const PROGRAM = new PublicKey("8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR");
const PROGRAM_DATA = new PublicKey(
  "5ZWj7a1f8tWkjBESHKgrLmXshuXxqeY9SYcfbshpAqPG"
);
const PAYER = new PublicKey("6QqhM6ffwu1gjQ5Da5wqjSFmQZeoh4Gmyb6hAxBUcYAH");

/** A day of 2026 in the reader's zone, at noon */
const at = (month: number, day: number) =>
  new Date(2026, month, day, 12).getTime();

const env = vi.hoisted(() => ({
  connection: undefined as unknown,
  deployFinished: new Set<() => void>(),
  programInfoChanged: new Set<() => void>(),
}));

// The legacy barrel reads webpack's globals and imports the wasm packages, which a plain test lacks
vi.mock("@/utils", () => {
  const programInfo = {
    get pk() {
      return PROGRAM;
    },
    getPkStr: () => PROGRAM.toBase58(),
    // As the real store: a listener, and the value the first render reads
    onDidChange: Object.assign(
      (cb: () => void) => {
        env.programInfoChanged.add(cb);
        return { dispose: () => env.programInfoChanged.delete(cb) };
      },
      { getValue: (): unknown => programInfo }
    ),
  };
  return {
    PgCommand: {
      deploy: {
        onDidFinish: (cb: () => void) => {
          env.deployFinished.add(cb);
          return { dispose: () => env.deployFinished.delete(cb) };
        },
      },
    },
    PgConnection: {
      cluster: "devnet",
      get current() {
        return env.connection;
      },
      onDidChangeCluster: () => ({ dispose: () => undefined }),
    },
    PgProgramInfo: programInfo,
  };
});

/** The date `getSignaturesForAddress` answers as the program's latest transaction */
let latest = at(11, 4);

let following: { dispose: () => void };

beforeAll(() => {
  // Radix's popper measures with it; jsdom has none
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});

beforeEach(() => {
  vi.stubEnv("REACT_APP_KORA_DEPLOY", "true");
  // Reading the paymaster's address is the only request the deployer gets
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () =>
      new Response(
        JSON.stringify({ result: { signer_address: PAYER.toBase58() } }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
  );
  env.connection = {
    getAccountInfo: async (
      address: PublicKey,
      read: { dataSlice?: { length: number } } | undefined
    ) => {
      if (address.equals(PROGRAM)) {
        const data = new Uint8Array(36);
        data[0] = 2;
        data.set(PROGRAM_DATA.toBytes(), 4);
        return { owner: BPF_LOADER_UPGRADEABLE_ID, data };
      }
      // The program data's header: tag 3, an upgrade authority, the paymaster
      const header = new Uint8Array(45);
      header[0] = 3;
      header[12] = 1;
      header.set(PAYER.toBytes(), 13);
      return {
        owner: BPF_LOADER_UPGRADEABLE_ID,
        data: header.slice(0, read?.dataSlice?.length ?? header.length),
        space: 1000,
      };
    },
    getSignaturesForAddress: async () => [
      { blockTime: Math.floor(latest / 1000) },
    ],
  };
  latest = at(11, 4);
  // The spec's day: 5 December, before the date shown
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at(11, 5));
});

afterEach(() => {
  following.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** The stage bar's label after the Flow started following the project */
const showStageBar = async () => {
  render(
    <TooltipProvider>
      <ProgramCloses />
    </TooltipProvider>
  );
  await act(async () => {
    following = PgProgramCloses.init();
    // The first read: the program is set on the project
    for (const cb of env.programInfoChanged) cb();
  });
  expect(await screen.findByText("Closes 11 Dec")).toBeTruthy();
};

describe("client-v2-kora-deploy: Header after a deploy", () => {
  it("shows Closes 11 Dec for a latest transaction on 4 December", async () => {
    latest = at(11, 4);

    await showStageBar();

    expect(document.getElementById("flow-program-closes")?.textContent).toBe(
      "Closes 11 Dec"
    );
  });
});

describe("client-v2-kora-deploy: The date moves", () => {
  it("shows Closes 13 Dec once a deploy lands a transaction on 6 December", async () => {
    await showStageBar();

    latest = at(11, 6);
    await act(async () => {
      for (const cb of env.deployFinished) cb();
    });

    expect(await screen.findByText("Closes 13 Dec")).toBeTruthy();
    expect(screen.queryByText("Closes 11 Dec")).toBeNull();
  });

  it("shows Closes 13 Dec once an Interact call lands a transaction on 6 December", async () => {
    const { PgCallHistory } = await import("@/views/flow/state/call-history");
    await showStageBar();

    latest = at(11, 6);
    await act(async () => {
      PgCallHistory.add({
        programId: PROGRAM.toBase58(),
        cluster: "devnet",
        instruction: "increment",
        ok: true,
        // eslint-disable-next-line unicorn/no-null -- a record's signature is `null` when the call sent none
        signature: null,
        // eslint-disable-next-line unicorn/no-null -- a record's failing line is `null` on success
        failingLine: null,
      });
    });

    expect(await screen.findByText("Closes 13 Dec")).toBeTruthy();
  });
});
