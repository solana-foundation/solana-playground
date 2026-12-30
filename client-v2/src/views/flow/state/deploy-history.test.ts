import type { Mock } from "vitest";
vi.mock("../../../utils", () => ({
  PgCommand: {
    deploy: {
      onDidFinish: vi.fn(() => ({ dispose: vi.fn() })),
    },
  },
  PgConnection: {
    cluster: "devnet",
  },
  PgExplorer: {
    currentWorkspaceName: "test-workspace",
  },
  PgGlobal: {
    deployState: "ready",
  },
  PgProgramInfo: {
    getPkStr: vi.fn(() => "testProgramId"),
  },
}));

import { requireFor } from "../../../test-utils/require-for";
import { PgDeployHistory } from "./deploy-history";

// eslint-disable-next-line unicorn/no-null -- a stored record writes an absent signature as null
const NONE = null;

/** The mocked utils module, in the shape the factory above gives it */
const mockedUtils = async () =>
  (await import("../../../utils")) as unknown as {
    PgCommand: { deploy: { onDidFinish: Mock } };
    PgConnection: { cluster: string };
    PgExplorer: { currentWorkspaceName: string | null };
    PgGlobal: { deployState: string };
    PgProgramInfo: { getPkStr: Mock };
  };

describe("PgDeployHistory", () => {
  beforeEach(() => localStorage.clear());

  it("is empty for an unknown workspace", () => {
    expect(PgDeployHistory.list("none")).toEqual([]);
    expect(PgDeployHistory.latest("none")).toBeNull();
  });

  it("adds records newest-first and persists them", () => {
    PgDeployHistory.add({
      workspace: "w",
      cluster: "devnet",
      programId: "A",
      signature: "s1",
    });
    PgDeployHistory.add({
      workspace: "w",
      cluster: "devnet",
      programId: "B",
      signature: null,
    });
    const list = PgDeployHistory.list("w");
    expect(list.map((r) => r.programId)).toEqual(["B", "A"]);
    expect(PgDeployHistory.latest("w")?.programId).toBe("B");
    expect(
      JSON.parse(localStorage.getItem("flow.deploys") ?? "[]")
    ).toHaveLength(2);
  });

  it("notifies listeners on add", () => {
    const cb = vi.fn();
    PgDeployHistory.onDidChange(cb);
    PgDeployHistory.add({
      workspace: "w",
      cluster: "devnet",
      programId: "A",
      signature: null,
    });
    expect(cb).toHaveBeenCalledTimes(2); // once immediately, once on add
  });

  it("returns the record and notifies listeners where the storage refuses writes", () => {
    // What `shared/lib/storage-fallback` puts in place of a blocked storage
    const refused = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("blocked", "SecurityError");
      });
    try {
      const cb = vi.fn();
      PgDeployHistory.onDidChange(cb);

      const record = PgDeployHistory.add({
        workspace: "w",
        cluster: "devnet",
        programId: "A",
        // eslint-disable-next-line unicorn/no-null -- `DeployRecord.signature` is null for a deploy without one
        signature: null,
      });

      expect(record.programId).toBe("A");
      expect(cb).toHaveBeenCalledTimes(2);
    } finally {
      refused.mockRestore();
    }
  });
});

describe("PgDeployHistory.init wiring", () => {
  beforeEach(() => localStorage.clear());

  it("records deploys from onDidFinish callback", async () => {
    const { PgCommand, PgConnection, PgExplorer, PgProgramInfo } =
      await mockedUtils();
    let deployCallback: ((result: unknown) => void) | undefined;

    // Set up mocks
    const deployFinishMock = PgCommand.deploy.onDidFinish;
    const deployFinishReturn = { dispose: vi.fn() };
    deployFinishMock.mockImplementation((cb) => {
      deployCallback = cb;
      return deployFinishReturn;
    });

    const { PgGlobal } = await mockedUtils();
    PgGlobal.deployState = "ready";
    PgConnection.cluster = "devnet";
    PgExplorer.currentWorkspaceName = "w";
    PgProgramInfo.getPkStr.mockReturnValue("Prog111");

    // Initialize and verify callback was captured
    const sub = PgDeployHistory.init();
    expect(deployCallback).toBeDefined();

    // Test error case: should not record
    requireFor("the deploy listener")(deployCallback)({
      err: new Error("deploy failed"),
    });
    expect(PgDeployHistory.list("w")).toHaveLength(0);

    // A finish that reports no result records a null signature
    requireFor("the deploy listener")(deployCallback)({ ok: undefined });
    const list = PgDeployHistory.list("w");
    expect(list).toHaveLength(1);
    expect(list[0].programId).toBe("Prog111");
    expect(list[0].cluster).toBe("devnet");
    expect(list[0].signature).toBeNull();

    // Clean up
    sub.dispose();
  });

  it("does not record a finish caused by pausing/resuming a deploy", async () => {
    const { PgCommand, PgConnection, PgExplorer, PgGlobal, PgProgramInfo } =
      await mockedUtils();
    let deployCallback: ((result: unknown) => void) | undefined;

    const deployFinishMock = PgCommand.deploy.onDidFinish;
    deployFinishMock.mockImplementation((cb) => {
      deployCallback = cb;
      return { dispose: vi.fn() };
    });

    PgConnection.cluster = "devnet";
    PgExplorer.currentWorkspaceName = "w";
    PgProgramInfo.getPkStr.mockReturnValue("Prog111");

    const sub = PgDeployHistory.init();
    expect(deployCallback).toBeDefined();

    // A second click while a deploy is running pauses it and resolves the
    // command promise with `ok: undefined` -- not a real completion.
    PgGlobal.deployState = "paused";
    requireFor("the deploy listener")(deployCallback)({ ok: undefined });
    expect(PgDeployHistory.list("w")).toHaveLength(0);

    // Resuming does the same: the resume click itself resolves immediately.
    PgGlobal.deployState = "loading";
    requireFor("the deploy listener")(deployCallback)({ ok: undefined });
    expect(PgDeployHistory.list("w")).toHaveLength(0);

    // The real completion, once the deploy command actually finishes.
    PgGlobal.deployState = "ready";
    requireFor("the deploy listener")(deployCallback)({ ok: undefined });
    expect(PgDeployHistory.list("w")).toHaveLength(1);

    sub.dispose();
  });
});

describe("PgDeployHistory deploy result", () => {
  beforeEach(() => localStorage.clear());

  it("records the network the deploy ran on, not the one selected at its end", async () => {
    const { PgCommand, PgConnection, PgExplorer, PgGlobal, PgProgramInfo } =
      await mockedUtils();
    let deployCallback = undefined as ((result: unknown) => void) | undefined;
    PgCommand.deploy.onDidFinish.mockImplementation((cb) => {
      deployCallback = cb;
      return { dispose: vi.fn() };
    });
    PgGlobal.deployState = "ready";
    PgExplorer.currentWorkspaceName = "w";
    PgProgramInfo.getPkStr.mockReturnValue("Prog111");

    const sub = PgDeployHistory.init();
    // The deploy ran on devnet; the user switched to testnet before it ended
    PgConnection.cluster = "testnet";
    requireFor("the deploy listener")(deployCallback)({
      ok: { signature: "sig1", cost: 1, upgraded: false, cluster: "devnet" },
    });

    expect(PgDeployHistory.list("w").map((r) => r.cluster)).toEqual(["devnet"]);
    sub.dispose();
  });

  it("records nothing when the deploy could not name its network, not the one selected", async () => {
    const { PgCommand, PgConnection, PgExplorer, PgGlobal, PgProgramInfo } =
      await mockedUtils();
    let deployCallback = undefined as ((result: unknown) => void) | undefined;
    PgCommand.deploy.onDidFinish.mockImplementation((cb) => {
      deployCallback = cb;
      return { dispose: vi.fn() };
    });
    PgGlobal.deployState = "ready";
    PgConnection.cluster = "devnet";
    PgExplorer.currentWorkspaceName = "w";
    PgProgramInfo.getPkStr.mockReturnValue("Prog111");

    const sub = PgDeployHistory.init();
    requireFor("the deploy listener")(deployCallback)({
      ok: { signature: "sig1", cost: 1, upgraded: false, cluster: NONE },
    });

    expect(PgDeployHistory.list("w")).toEqual([]);
    sub.dispose();
  });

  it("keeps the signature, cost and upgrade the deploy reported", async () => {
    const { PgCommand, PgConnection, PgExplorer, PgGlobal, PgProgramInfo } =
      await mockedUtils();
    let deployCallback = undefined as ((result: unknown) => void) | undefined;
    PgCommand.deploy.onDidFinish.mockImplementation((cb) => {
      deployCallback = cb;
      return { dispose: vi.fn() };
    });
    PgGlobal.deployState = "ready";
    PgConnection.cluster = "devnet";
    PgExplorer.currentWorkspaceName = "w";
    PgProgramInfo.getPkStr.mockReturnValue("Prog111");

    const sub = PgDeployHistory.init();
    if (!deployCallback)
      throw new Error("the deploy finish was not subscribed");
    deployCallback({
      ok: {
        signature: "sig1",
        cost: 1_500_000_000,
        upgraded: true,
        cluster: "devnet",
      },
    });

    const [record] = PgDeployHistory.list("w");
    expect(record.signature).toBe("sig1");
    expect(record.cost).toBe(1_500_000_000);
    expect(record.upgraded).toBe(true);
    sub.dispose();
  });

  it.each(["kora", "own_sol"] as const)(
    "keeps the path %s the deploy reported",
    async (path) => {
      const { PgCommand, PgConnection, PgExplorer, PgGlobal, PgProgramInfo } =
        await mockedUtils();
      let deployCallback = undefined as ((result: unknown) => void) | undefined;
      PgCommand.deploy.onDidFinish.mockImplementation((cb) => {
        deployCallback = cb;
        return { dispose: vi.fn() };
      });
      PgGlobal.deployState = "ready";
      PgConnection.cluster = "devnet";
      PgExplorer.currentWorkspaceName = "w";
      PgProgramInfo.getPkStr.mockReturnValue("Prog111");

      const sub = PgDeployHistory.init();
      requireFor("the deploy listener")(deployCallback)({
        ok: {
          signature: "sig1",
          cost: 0,
          upgraded: false,
          path,
          cluster: "devnet",
        },
      });

      const [record] = PgDeployHistory.list("w");
      expect(record.path).toBe(path);
      sub.dispose();
    }
  );

  it("still reads a record written before cost and upgrade were kept", () => {
    const old = {
      id: "A-1",
      workspace: "w",
      cluster: "devnet",
      programId: "A",
      signature: NONE,
      at: 1,
    };
    localStorage.setItem("flow.deploys", JSON.stringify([old]));

    const [record] = PgDeployHistory.list("w");
    expect(record.programId).toBe("A");
    expect(record.cost).toBeUndefined();
    expect(record.upgraded).toBeUndefined();
    expect(record.path).toBeUndefined();
  });

  it("reads a record stored on mainnet-beta as mainnet", () => {
    const old = {
      id: "A-1",
      workspace: "w",
      cluster: "mainnet-beta",
      programId: "A",
      signature: NONE,
      at: 1,
    };
    localStorage.setItem("flow.deploys", JSON.stringify([old]));

    expect(PgDeployHistory.list("w")[0].cluster).toBe("mainnet");
  });

  it("drops a record whose cost is not a number", () => {
    const bad = {
      id: "A-1",
      workspace: "w",
      cluster: "devnet",
      programId: "A",
      signature: NONE,
      at: 1,
      cost: "lots",
    };
    localStorage.setItem("flow.deploys", JSON.stringify([bad]));

    expect(PgDeployHistory.list("w")).toEqual([]);
  });
});

describe("PgDeployHistory malformed records", () => {
  beforeEach(() => localStorage.clear());

  it("drops non-array storage entirely", () => {
    localStorage.setItem("flow.deploys", JSON.stringify({ not: "an array" }));
    expect(PgDeployHistory.list("w")).toEqual([]);
  });

  it("drops individual records missing or mistyped fields", () => {
    const good = {
      id: "A-1",
      workspace: "w",
      cluster: "devnet",
      programId: "A",
      signature: null,
      at: 1,
    };
    const badRecords = [
      good,
      // wrong type
      {
        id: "B-1",
        workspace: good.workspace,
        cluster: good.cluster,
        programId: 123,
        signature: good.signature,
        at: good.at,
      },
      // wrong type
      {
        id: "C-1",
        workspace: good.workspace,
        cluster: good.cluster,
        programId: good.programId,
        signature: good.signature,
        at: "yesterday",
      },
      // missing field
      {
        id: "D-1",
        workspace: good.workspace,
        cluster: undefined,
        programId: good.programId,
        signature: good.signature,
        at: good.at,
      },
      "just a string",
      null,
    ];
    localStorage.setItem("flow.deploys", JSON.stringify(badRecords));

    const list = PgDeployHistory.list("w");
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("A-1");
  });

  it("caps the stored list at 50 records", () => {
    for (let i = 0; i < 55; i++) {
      PgDeployHistory.add({
        workspace: "w",
        cluster: "devnet",
        programId: `P${i}`,
        signature: null,
      });
    }
    expect(PgDeployHistory.list("w")).toHaveLength(50);
    // Newest-first: the most recent 50 survive, not the oldest.
    expect(PgDeployHistory.list("w")[0].programId).toBe("P54");
  });
});
