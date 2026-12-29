import { afterEach, describe, expect, it, vi } from "vitest";

import type { WalletStore } from "./keystore";
import { RemovalNotSavedError } from "./removal-not-saved";
import type { SerializedWalletState } from "./types";
import { PgWallet } from "./wallet";
import { WALLET_LOCAL_KEY } from "./wallet-storage";

// The connection module reads build-time globals the unit runner does not
// define; the wallet's `balance` subscribes to these two
vi.mock("../connection", () => {
  const never = () => ({ dispose: () => undefined });
  return {
    PgConnection: {
      onDidChangeCurrent: never,
      onDidChangeIsConnected: never,
    },
  };
});

const ACCOUNTS = ["first", "second"];

/** A store that reads the wallet it holds and takes no write, as a full disk */
const store = vi.hoisted(() => ({
  held: undefined as SerializedWalletState | undefined,
}));
vi.mock("./keystore", async (importOriginal) => ({
  isIndexedDbMissing: (await importOriginal<typeof import("./keystore")>())
    .isIndexedDbMissing,
  indexedDbStoreFor: (): WalletStore => ({
    read: async () => store.held && structuredClone(store.held),
    write: async () => {
      throw new Error("quota");
    },
    exclusive: (task) => task(),
    setAside: async () => {},
    readAside: async () => [],
    updateAside: async () => {},
  }),
}));

afterEach(() => {
  localStorage.clear();
});

describe("wallet-storage: The record lands only in localStorage while the store lists the account", () => {
  it("refuses, and keeps the key the next read needs", async () => {
    const { PgWeb3 } = await import("../web3");
    store.held = {
      state: "pg",
      accounts: ACCOUNTS.map((name) => {
        const keypair = PgWeb3.Keypair.generate();
        return {
          name,
          kp: Array.from(keypair.secretKey),
          publicKey: keypair.publicKey.toBase58(),
        };
      }),
      currentIndex: 0,
      // eslint-disable-next-line unicorn/no-null -- the stored shape: no standard wallet
      standardName: null,
    };
    const forgetKey = vi.fn(async () => {});
    const { dispose } = await PgWallet.init();
    try {
      const unused = () => {
        throw new Error("not part of a removal");
      };
      PgWallet.setSignerProvider({
        name: "fake",
        hasKeysInPage: true,
        makeKey: unused,
        walletFor: unused,
        secretKeyFor: unused,
        forgetKey,
      });
      expect(PgWallet.accounts.map(({ name }) => name)).toEqual(ACCOUNTS);

      await expect(PgWallet.remove(0)).rejects.toThrow(RemovalNotSavedError);

      expect(localStorage.getItem(WALLET_LOCAL_KEY)).toContain("second");
      expect(localStorage.getItem(WALLET_LOCAL_KEY)).not.toContain("first");
      expect(forgetKey).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });
});
