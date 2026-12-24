import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PATH = "/project/src/lib.rs";

/** The Monaco model of the file, which the user types into */
const { model, explorer } = vi.hoisted(() => {
  const buffer = {
    uri: { path: "/project/src/lib.rs" },
    text: "",
    getValue: () => buffer.text,
  };
  const pgExplorer = {
    convertToFullPath: (path: string) => path,
    getFileContent: vi.fn(),
    createItem: vi.fn(),
    onDidDeleteItem: vi.fn(),
    onDidMoveItem: vi.fn(),
    editorBuffers: {
      read: (path: string) =>
        path === "/project/src/lib.rs" ? buffer.text : undefined,
      write: vi.fn((path: string, content: string) => {
        if (path === "/project/src/lib.rs") buffer.text = content;
      }),
      discard: () => {},
    },
  };
  return { model: buffer, explorer: pgExplorer };
});

const mocks = vi.hoisted(() => ({
  cluster: "devnet" as string | undefined,
  deployState: "ready",
  execute: vi.fn(),
  wallet: undefined as undefined | { isPg?: boolean },
  isKora: false,
  /** What the path of no pick answers: a path, or a refusal */
  defaultPath: { path: "kora" } as { path: "kora" | "own_sol" } | Error,
}));

// The legacy barrel reads webpack's globals and imports wasm packages a plain test lacks
vi.mock("../../../../utils", () => ({
  PgBlockExplorer: {},
  PgCommand: { deploy: { execute: mocks.execute } },
  PgConnection: {
    get cluster() {
      return mocks.cluster;
    },
  },
  PgExplorer: explorer,
  PgGlobal: {
    get deployState() {
      return mocks.deployState;
    },
  },
  PgProgramInfo: {},
  PgWallet: {
    get current() {
      return mocks.wallet;
    },
  },
}));
import * as deployPath from "../../../../commands/deploy/deploy-path";
import * as estimate from "../../../../commands/deploy/estimate";
import { realBridge } from "./playground-bridge";

beforeEach(() => {
  vi.spyOn(deployPath, "isDefaultPathKora").mockImplementation(
    async () => mocks.isKora
  );
  vi.spyOn(deployPath, "resolveDefaultDeployPath").mockImplementation(
    async () => {
      if (mocks.defaultPath instanceof Error) throw mocks.defaultPath;
      return {
        path: mocks.defaultPath.path,
        state: { kind: "absent" },
      };
    }
  );
  vi.spyOn(estimate, "estimateDeployCostWithin").mockResolvedValue(
    1_420_000_000
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("realBridge", () => {
  /** What the explorer holds, which autosave updates about 500 ms after typing */
  let saved: string | undefined;

  beforeEach(() => {
    saved = "fn saved() {}";
    model.text = saved;
    explorer.getFileContent.mockImplementation(() => saved);
    explorer.createItem.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("readFile", () => {
    it("reads what the user typed before autosave has it", () => {
      model.text = "fn typed() {}";

      expect(realBridge.readFile(PATH)).toBe("fn typed() {}");
    });

    it("reads no file for a path the explorer no longer holds", () => {
      saved = undefined;

      expect(realBridge.readFile(PATH)).toBeNull();
    });
  });

  describe("applyPatch", () => {
    /** Stands in for the write, during which the user types `typed` */
    const typingDuringWrite = (typed: string) =>
      explorer.createItem.mockImplementation(async () => {
        model.text = typed;
      });

    it("puts the patch in the editor", async () => {
      explorer.createItem.mockResolvedValue(undefined);

      await realBridge.applyPatch({ path: PATH, content: "patched" });

      expect(model.text).toBe("patched");
    });

    // Edits, not `setValue` (HOO-3223, see `shrink-under-viewport.test.ts`)
    it("writes the editor through its buffers", async () => {
      explorer.createItem.mockResolvedValue(undefined);

      await realBridge.applyPatch({ path: PATH, content: "patched" });

      expect(explorer.editorBuffers.write).toHaveBeenCalledExactlyOnceWith(
        PATH,
        "patched"
      );
    });

    it("leaves the editor alone when it already holds the patch", async () => {
      model.text = "patched";
      explorer.createItem.mockResolvedValue(undefined);

      await realBridge.applyPatch({ path: PATH, content: "patched" });

      expect(explorer.editorBuffers.write).not.toHaveBeenCalled();
    });

    it("folds in a line typed during the write", async () => {
      model.text = "one\ntwo\nthree\nfour\nfive";
      typingDuringWrite("one\ntwo\nthree\nfour\nfive typed");

      await realBridge.applyPatch({
        path: PATH,
        content: "ONE\ntwo\nthree\nfour\nfive",
      });

      expect(model.text).toBe("ONE\ntwo\nthree\nfour\nfive typed");
    });

    it("keeps the typing when it overlaps the patch", async () => {
      model.text = "one";
      typingDuringWrite("one typed");

      await realBridge.applyPatch({ path: PATH, content: "patched" });

      expect(model.text).toBe("one typed");
    });
  });
});

describe("realBridge.quoteDeploy", () => {
  beforeEach(() => {
    mocks.cluster = "devnet";
    mocks.wallet = undefined;
  });

  it.each([
    {
      label: "no wallet yet, so the Playground wallet will be made and pay",
      wallet: undefined,
      expected: true,
    },
    { label: "the Playground wallet", wallet: { isPg: true }, expected: true },
    { label: "a connected wallet", wallet: { isPg: false }, expected: false },
  ])("says the Playground wallet pays with $label", async (row) => {
    mocks.wallet = row.wallet;
    expect((await realBridge.quoteDeploy()).playground).toBe(row.expected);
  });

  it.each([
    ["devnet", "devnet"],
    ["mainnet", "mainnet"],
    [undefined, undefined],
  ])("names %s as %s", async (cluster, network) => {
    mocks.cluster = cluster;
    expect(await realBridge.quoteDeploy()).toEqual({
      network,
      cost: 1_420_000_000,
      playground: true,
      isKora: false,
    });
  });

  it("says the deploy takes the Kora path when the shared resolution does", async () => {
    mocks.isKora = true;
    expect((await realBridge.quoteDeploy()).isKora).toBe(true);
    mocks.isKora = false;
  });
});

describe("realBridge.deploy", () => {
  beforeEach(() => {
    mocks.deployState = "ready";
    mocks.execute.mockReset();
  });

  it("runs the deploy command forced onto the path of no pick", async () => {
    mocks.defaultPath = { path: "kora" };
    mocks.execute.mockResolvedValue({ signature: "sig" });

    // The program id read after the run is not the case's concern
    await realBridge.deploy().catch(() => {});

    expect(mocks.execute).toHaveBeenCalledWith("--kora");
  });

  it("runs the bare command on a refused path, so the command prints the refusal", async () => {
    mocks.defaultPath = new Error("refused");
    mocks.execute.mockResolvedValue({ signature: "sig" });

    await realBridge.deploy().catch(() => {});

    expect(mocks.execute).toHaveBeenCalledWith();
  });

  it("refuses while another deploy runs, without pausing it", async () => {
    mocks.deployState = "loading";

    await expect(realBridge.deploy()).rejects.toThrow("nothing was deployed");
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("refuses a deploy started while it read the path, without pausing it", async () => {
    mocks.defaultPath = { path: "kora" };
    vi.mocked(deployPath.resolveDefaultDeployPath).mockImplementationOnce(
      async () => {
        mocks.deployState = "loading";
        return { path: "kora", state: { kind: "absent" } };
      }
    );

    await expect(realBridge.deploy()).rejects.toThrow("nothing was deployed");
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("calls a run that deployed nothing a failure", async () => {
    mocks.execute.mockResolvedValue(undefined);

    await expect(realBridge.deploy()).rejects.toThrow("nothing was deployed");
  });
});
