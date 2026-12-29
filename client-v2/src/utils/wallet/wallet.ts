import * as ed25519 from "@noble/ed25519";

import type { WalletNoticeKind } from "../../entities/wallet";
import { walletOriginEnv } from "../../shared/config/client-env";
import { createLogger, toError } from "../../shared/lib/logger";
import { PgCommon } from "../common";
import { PgConnection } from "../connection";
import {
  createDerivable,
  declareDecorator,
  derivable,
  updatable,
} from "../decorators";
import type { Disposable } from "../types";
import { PgView } from "../view";
import { PgWeb3 } from "../web3";
import { AccountsHeldError } from "./accounts-held";
import {
  type KeyFrame,
  keyFrame,
  KeyFrameUnavailable,
} from "./key-origin/client";
import { keyMoveWith } from "./key-origin/move";
import { keyOriginFor } from "./key-origin/origin";
import { keyOriginSignerProvider } from "./key-origin/provider";
import { parseKeypairFile } from "./keypair-file";
import { indexedDbStoreFor } from "./keystore";
import { RemovalNotSavedError } from "./removal-not-saved";
import {
  localSignerProviderWith,
  type WalletSignerProvider,
} from "./signer-provider";
import type {
  SerializedWalletState,
  StandardWallet,
  Wallet,
  WalletAccount,
  WalletState,
} from "./types";
import {
  isSavedForGood,
  WALLET_LOCAL_KEY,
  type WalletRead,
  walletStorageWith,
  type WriteOutcome,
} from "./wallet-storage";

const defaultState: WalletState = {
  state: "setup",
  accounts: [],
  currentIndex: -1,
  show: false,
  standardWallets: [],
  standardName: null,
};

/**
 * The key page, when the build names a key origin
 * (`REACT_APP_WALLET_KEY_ORIGIN`): the accounts' keys live there, not in the
 * page. Not looked up under Node, where the build imports this module
 * (`src/settings`) and there is no `window`.
 */
// `src/settings` runs this module under Node with a `window` shim that has no
// `location`, so both are checked
const { KEY_ORIGIN: keyOriginSetting } = walletOriginEnv();
const here = typeof window === "undefined" ? undefined : window.location;
const keyOrigin = here ? keyOriginFor(keyOriginSetting)(here) : undefined;

// Logged here, once per load, not in `origin.ts`: the key page imports that
// module too, and its bundle carries no logger
if (here && keyOriginSetting && !keyOrigin) {
  createLogger("wallet:key-origin").warn(
    `REACT_APP_WALLET_KEY_ORIGIN="${keyOriginSetting}" names no usable origin from ${here.origin}; the keys stay in the page`
  );
}

const keyPage = keyOrigin ? keyFrame : undefined;

/**
 * Holds the accounts' keys and signs with them (`signer-provider.ts`). Every
 * use of an account's key goes through it: `key-origin` when the build names a
 * key origin, else `local`, which keeps the keys in the page as the wallet
 * always has.
 */
let signerProvider: WalletSignerProvider = keyPage
  ? keyOriginSignerProvider(keyPage)
  : localSignerProviderWith(
      (publicKey) =>
        PgWallet.accounts.find(
          (account) => account.publicKey === publicKey.toBase58()
        )?.kp
    );

let walletStorageInstance:
  | ReturnType<ReturnType<typeof walletStorageWith>>
  | undefined;

/**
 * The wallet's storage (`wallet-storage.ts`): its own IndexedDB database,
 * `pg-wallet`, with `localStorage` as what it moves from and falls back to.
 *
 * Made on first use, not at import: the build imports this module under Node
 * (`src/settings`), where `localStorage` does not exist. A save still waiting
 * for the lock when the page hides is kept in `localStorage`
 * (`keepUnsaved`), so closing the tab cannot lose a new account's key.
 */
const walletStorage = () => {
  if (walletStorageInstance) return walletStorageInstance;
  const instance = walletStorageWith(indexedDbStoreFor("pg-wallet"))(
    localStorageOrRefusal()
  );
  window.addEventListener("pagehide", instance.keepUnsaved);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") instance.keepUnsaved();
  });
  walletStorageInstance = instance;
  return instance;
};

/**
 * `localStorage`, or, where reading the global itself throws (a sandboxed or
 * storage-blocked origin), a stand-in that throws the same error on every
 * call, so `wallet-storage.ts` handles the refusal and reads IndexedDB.
 */
const localStorageOrRefusal = (): Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
> => {
  try {
    return localStorage;
  } catch (error) {
    const refuse = () => {
      throw error;
    };
    return { getItem: refuse, setItem: refuse, removeItem: refuse };
  }
};

const log = createLogger("wallet:notice");

const migrateLog = createLogger("wallet:migrate");

/** The notices this page load has already raised, each at most once */
const toldNotices = new Set<WalletNoticeKind>();

/**
 * Notices raised before the toast host listens (the wallet is read before
 * the app mounts); `PgWallet.releaseNotices` shows them and ends the hold
 */
let heldNotices: WalletNoticeKind[] | undefined = [];

/** Show a wallet storage notice until the user closes it */
const show = async (notice: WalletNoticeKind) => {
  const { WalletNotice } = await import("../../entities/wallet");
  PgView.setToast(WalletNotice, {
    componentProps: { notice },
    options: { name: `wallet-${notice}`, duration: "persistent" },
  });
};

const showOrLog = (notice: WalletNoticeKind) => {
  show(notice).catch((error: unknown) => {
    // The failure it tells of is logged already; this is the notice's own
    log.error(error, { report: true, context: { notice } });
  });
};

/**
 * Tell the user of a wallet storage failure, once a page load: every failure
 * is logged, and a toast per save would bury the page
 */
const tell = (notice: WalletNoticeKind) => {
  if (toldNotices.has(notice)) return;
  toldNotices.add(notice);
  if (heldNotices) heldNotices.push(notice);
  else showOrLog(notice);
};

const persistenceLog = createLogger("wallet:persistence");

/** Whether this page load has asked the browser to keep storage persistent */
let hasRequestedPersistence = false;

/**
 * Ask the browser, once a page load, not to evict the origin's storage, the
 * wallet's database with it. Asked after a save landed in the store, so it
 * is asked only where the store works. The answer is the browser's to give
 * (Chrome grants by engagement, Firefox may prompt), so it is logged, not
 * reported.
 */
const requestPersistence = async () => {
  if (hasRequestedPersistence) return;
  hasRequestedPersistence = true;
  if (typeof navigator === "undefined" || !navigator.storage?.persist) return;
  try {
    const isPersisted = await navigator.storage.persist();
    persistenceLog.info("storage persistence requested", {
      context: { isPersisted },
    });
  } catch (error) {
    persistenceLog.info("storage persistence request failed", {
      context: { error: String(error) },
    });
  }
};

const keyOriginLog = createLogger("wallet:key-origin");

/**
 * The wallet as read under the key-origin provider: only once the key page
 * answers. While it cannot be reached the wallet is `unavailable`, never
 * Setup, so nothing is written over the stored record; reading again (`Try
 * again`, `connect`) asks the key page again. Each failure is reported: a
 * misconfigured key origin or a protocol skew reads unavailable for every
 * user.
 *
 * @param origin the key origin, which the report names
 * @returns for the connection to the key page, a function of the read to run
 * once the key page answers
 */
export const readWith =
  (origin: string) =>
  (frame: () => Promise<KeyFrame>) =>
  async (read: () => Promise<WalletState>): Promise<WalletState> => {
    try {
      await frame();
    } catch (error) {
      // Its name and reason only: no failure here carries key bytes, and
      // naming them keeps it so
      const { name } = toError(error);
      const reason =
        error instanceof KeyFrameUnavailable ? error.reason : undefined;
      keyOriginLog.error(new Error(`wallet key page unreachable: ${name}`), {
        report: true,
        context: { what: "reach the wallet key page failed", reason, origin },
      });
      return { ...defaultState, state: "unavailable" };
    }
    return read();
  };

/** Report a failure of the background read by its name only, as `readWith` does */
const reportBackgroundReadFor = (what: string) => (error: unknown) => {
  keyOriginLog.error(new Error(`${what}: ${toError(error).name}`), {
    report: true,
    context: { what },
  });
};

/**
 * The page load's read under the key-origin provider: the key page may take
 * up to `KEY_PAGE_LOAD_TIMEOUT_MS` and more to answer, and the app's first
 * render waits for every global's init, so the wallet starts `loading` and
 * takes the read once it lands. A failure reads `unavailable`, as `readWith`
 * does for a key page it cannot reach. Every failure is reported by its name
 * only: a storage error's message may quote wallet text.
 *
 * @param take what to do with the wallet once it is read
 * @returns for the read, the wallet to start from, and when it was taken
 */
export const loadingWith =
  (take: (wallet: WalletState) => void) => (reading: Promise<WalletState>) => {
    const taken = reading
      .then(take, (error: unknown) => {
        reportBackgroundReadFor("read the wallet in the background failed")(
          error
        );
        take({ ...defaultState, state: "unavailable" });
      })
      .catch(
        reportBackgroundReadFor("take the wallet read in the background failed")
      );
    const wallet: WalletState = { ...defaultState, state: "loading" };
    return { wallet, taken };
  };

/**
 * Take the wallet the page load's read found, unless the wallet has left
 * `loading` since: a read the user started (`connect`, Try again) answered
 * first. The state goes last, so
 * nothing derives a connected wallet from the accounts before they are set.
 *
 * @param wallet the wallet read
 */
const takeLoaded = (wallet: WalletState) => {
  if (PgWallet.state !== "loading") return;
  PgWallet.update({
    accounts: wallet.accounts,
    currentIndex: wallet.currentIndex,
    standardName: wallet.standardName,
    state: wallet.state,
  });
};

/** How long `PgWallet.untilCurrent` waits for a connected wallet's `current` */
const CURRENT_TIMEOUT_MS = 15_000;

/** Whether the next read is the page load's, which `loadingWith` runs */
let isPageLoadRead = true;

/** Settles once the page load's read was taken (`PgWallet.untilLoaded`) */
let pageLoadTaken: Promise<void> = Promise.resolve();

/**
 * The wallet as read under the local provider: a record with an account whose
 * key is not in it reads `unavailable`. That is a build that lost the
 * key-origin variable after the keys moved out; the keys are still in the key
 * origin, so the wallet must not offer Setup, sign, or save over the record
 * (`storage.write` skips an unavailable wallet). Setting the variable back
 * restores it.
 *
 * @param read the storage's read
 * @returns `read`, or an unavailable read
 */
export const refuseKeylessRecord = (read: WalletRead): WalletRead =>
  read.kind === "wallet" && read.wallet.accounts.some((a) => !a.kp)
    ? { kind: "unavailable" }
    : read;

/**
 * Serialize the wallet and write it to storage.
 *
 * @param wallet the wallet's stored fields
 * @returns where it landed (`WriteOutcome`); nothing for an unavailable
 * wallet, which is never written
 */
const writeWallet = async (
  wallet: Pick<
    WalletState,
    "accounts" | "currentIndex" | "state" | "standardName"
  >
): Promise<WriteOutcome | undefined> => {
  // Saving it would replace the stored wallet that could not be read, or
  // that is still being read
  if (wallet.state === "unavailable" || wallet.state === "loading") {
    return undefined;
  }

  // Don't use spread operator(...) because of the extra state
  const serializedState: SerializedWalletState = {
    accounts: wallet.accounts,
    currentIndex: wallet.currentIndex,
    state: wallet.state,
    standardName: wallet.standardName,
  };

  const outcome = await walletStorage().write(serializedState);
  if (outcome === "store") await requestPersistence();
  return outcome;
};

/**
 * The account lists `PgWallet.remove` made whose save on change has yet to
 * run. When that save is lost, the removal tells it (`RemovalNotSavedError`):
 * `save-failed` advises exporting a keypair, and here nothing is lost, an
 * account comes back. The first save of the list takes the mark, so a later
 * change is told as any other, also `add`'s, which pushes into this list.
 */
const removalsToSave = new WeakSet<WalletAccount[]>();

const storage = {
  /**
   * Read from storage and deserialize the data, keeping the standard wallets
   * detected so far: they are never stored, and each announces itself once
   * per page load, so a `refresh` (`connect`, Get set up's Try again) that
   * dropped them could not connect one again until the page reloaded.
   */
  async read(): Promise<WalletState> {
    const stored = await storage.readFresh();
    // Taken after the read, so a wallet announced meanwhile is kept too; empty
    // on the first read, which runs before `init` defines the field
    return { ...stored, standardWallets: PgWallet.standardWallets ?? [] };
  },

  /** The wallet as stored, with no standard wallet detected yet */
  readFresh(): Promise<WalletState> {
    if (!keyOrigin || !keyPage) {
      return storage.readStored(
        walletStorage().read().then(refuseKeylessRecord)
      );
    }
    // The keys still in the page move into the key page under the read's
    // lock, once it answers: copy, confirm, then drop (`moveKeysWith`); an
    // unreadable wallet goes as text (`keepTextWith`)
    const move = keyMoveWith(keyPage);
    const reading = readWith(keyOrigin)(keyPage)(() =>
      storage.readStored(walletStorage().readMovingKeys(move))
    );
    // A later read is the user's (`connect`, Try again), and waits
    if (!isPageLoadRead) return reading;
    isPageLoadRead = false;
    const { wallet, taken } = loadingWith(takeLoaded)(reading);
    pageLoadTaken = taken;
    return Promise.resolve(wallet);
  },

  /**
   * The wallet as stored
   *
   * @param reading the storage's read, with or without moving the keys
   */
  async readStored(reading: Promise<WalletRead>): Promise<WalletState> {
    const read = await reading;
    switch (read.kind) {
      case "wallet":
        if (read.setAside > 0) tell("set-aside");
        return { ...defaultState, ...read.wallet };
      case "none":
        // A stored record that could not be read was set aside
        if (read.setAside > 0) tell("set-aside");
        return defaultState;
      case "unavailable":
        return { ...defaultState, state: "unavailable" };
    }
  },

  /** Serialize the data and write to storage. */
  async write(wallet: WalletState) {
    const isRemoval = removalsToSave.delete(wallet.accounts);
    const outcome = await writeWallet(wallet);
    // Before there is an account, a lost save costs nothing to be told about
    if (outcome === "lost" && wallet.accounts.length && !isRemoval) {
      tell("save-failed");
    }
  },
};

const derive = () => ({
  /**
   * The current active wallet.
   *
   * It will be one of the following:
   *
   * - A Playground wallet
   * - A Wallet Standard wallet
   * - `null` if not connected.
   */
  current: createDerivable({
    derive: async (): Promise<Wallet | null> => {
      switch (PgWallet.state) {
        case "pg": {
          // Check whether the current account exists
          const currentAccount = PgWallet.accounts[PgWallet.currentIndex];
          if (!currentAccount) {
            if (!PgWallet.accounts.length) {
              // Once per failure: after one, Deploy and Create wallet try
              // again, not every change of the wallet (`canDeriveFirst`)
              if (PgWallet.canDeriveFirst()) {
                PgWallet.addFirst().catch(() => tell("first-account-failed"));
              }
            } else {
              // A repair of an index that names no account, not a change of
              // account, so a deploy's hold does not refuse it
              PgWallet.update({ state: "pg", currentIndex: 0 });
            }

            return null;
          }

          return PgWallet.create(currentAccount);
        }

        case "sol": {
          const standard = PgWallet.standardWallets.find(
            (wallet) => wallet.name === PgWallet.standardName
          );
          if (!standard || standard.connecting) return null;
          if (!standard.connected) await standard.connect();
          return standard as StandardWallet<true>;
        }

        case "disconnected":
        case "setup":
        case "unavailable":
        case "loading":
          return null;
      }
    },
    onChange: [
      "state",
      "accounts",
      "currentIndex",
      "standardWallets",
      "standardName",
    ],
    // Do not cache because changing standard wallets accounts inside extensions
    // keeps the same object in memory, and thus making the value stale when
    // comparing cached object values by reference.
    //
    // TODO: Should we allow customizing the logic? For example:
    // `cache: (value: Wallet | null) => !value || value.isPg`
    noCache: true,
  }),

  // TODO: Use the raw lamports value?
  /** Balance of the current wallet in SOL */
  balance: createDerivable({
    derive: async (value): Promise<number | null> => {
      // Direct value from `connection.onAccountChange`
      if (typeof value === "number") return PgWeb3.lamportsToSol(value);

      // Check wallet status
      if (!PgWallet.current) return null;

      // Check connection status (it can be `undefined` at the start of the app)
      if (!PgConnection.isConnected) return null;

      const lamports = await PgConnection.current.getBalance(
        PgWallet.current.publicKey
      );
      return PgWeb3.lamportsToSol(lamports);
    },
    onChange: [
      "current",
      PgConnection.onDidChangeCurrent,
      PgConnection.onDidChangeIsConnected,
      // Listen to account changes via WS to re-derive as necessary
      (cb) => {
        const disposables = [
          PgCommon.batchChanges(() => {
            if (disposables[1]) disposables.pop()!.dispose();

            if (!PgWallet.current || !PgConnection.isConnected) return;

            // Declare the connection here because if the connection changes,
            // using `PgConnection.current.removeAccountChangeListener` in
            // `dispose` doesn't remove the existing subscription (since a new
            // `Connection` object that doesn't have access to the previous
            // subscriptions gets created)
            const conn = PgConnection.current;

            // Listen for balance changes
            const id = PgConnection.current.onAccountChange(
              PgWallet.current.publicKey,
              (acc) => cb(acc.lamports)
            );
            disposables.push({
              dispose: () => conn.removeAccountChangeListener(id),
            });
          }, [
            PgWallet.onDidChangeCurrent,
            PgConnection.onDidChangeCurrent,
            PgConnection.onDidChangeIsConnected,
          ]),
        ];

        return {
          dispose: () => {
            disposables.forEach(({ dispose }) => dispose());
          },
        };
      },
    ],
  }),
});

/**
 * Upgrade the pre-accounts format (`sk`) in place in `localStorage`.
 *
 * `updatable` runs this before `storage.read`, so in this tab
 * `walletStorage().read` finds the accounts format. A legacy copy it does see
 * belongs to another tab mid-upgrade and is left alone; any other shape is
 * set aside as unreadable.
 */
const migrate = () => {
  let walletStr: string | null;
  try {
    walletStr = localStorage.getItem(WALLET_LOCAL_KEY);
  } catch (error) {
    // Nothing to upgrade where storage is refused: `walletStorage().read`
    // meets the same refusal, reports it and reads IndexedDB
    migrateLog.warn(
      `legacy wallet upgrade skipped, localStorage refused: ${
        toError(error).name
      }`
    );
    return;
  }
  if (!walletStr) return;

  interface OldWalletState {
    setupCompleted: boolean;
    connected: boolean;
    sk: Array<number>;
  }

  let oldOrNewWallet: OldWalletState | WalletState;
  try {
    oldOrNewWallet = JSON.parse(walletStr);
  } catch (error) {
    // The name only: the `SyntaxError`'s message quotes the text, and so key
    // bytes. `walletStorage().read` reports the unreadable wallet itself.
    migrateLog.warn(
      `legacy wallet upgrade skipped, unreadable JSON: ${toError(error).name}`
    );
    return;
  }
  if (typeof oldOrNewWallet !== "object" || oldOrNewWallet === null) return;
  if ((oldOrNewWallet as WalletState).accounts) return;

  const oldWallet = oldOrNewWallet as OldWalletState;
  // An account without its public key, as stored before accounts had one:
  // reading the wallet fills it in from the keypair
  const newWallet = {
    ...defaultState,
    state: oldWallet.setupCompleted
      ? oldWallet.connected
        ? "pg"
        : "disconnected"
      : "setup",
    accounts: [{ kp: oldWallet.sk, name: "Wallet 1" }],
  };

  // Set the new wallet format
  localStorage.setItem(WALLET_LOCAL_KEY, JSON.stringify(newWallet));

  // Remove wallet adapter key
  localStorage.removeItem("walletName");
};

const accountLog = createLogger("wallet:account");

/**
 * Make the first account. A wallet still loading may hold accounts: it is
 * read first, and then none is made when it brought some.
 *
 * @returns whether an account was made
 */
const addFirstOnce = (): Promise<boolean> =>
  PgWallet.state === "loading"
    ? PgWallet.untilLoaded().then(() =>
        PgWallet.accounts.length ? false : PgWallet.addNew()
      )
    : PgWallet.addNew();

/**
 * Where making the first account stands (`addFirst`). `adding` holds the
 * attempt every caller meanwhile shares. `failed` stops the wallet's derive
 * from trying again on every change, which would report and tell the user
 * each time; Deploy and Create wallet call `addFirst` and do try again.
 */
type FirstAccount =
  | { kind: "none" }
  | { kind: "adding"; attempt: Promise<boolean> }
  | { kind: "failed" };

let firstAccount: FirstAccount = { kind: "none" };

/** Whether `attempt` is still the first-account attempt in progress */
const isCurrentAttempt = (attempt: Promise<boolean>) =>
  firstAccount.kind === "adding" && firstAccount.attempt === attempt;

/**
 * Tell of a key the provider failed to drop: by public key only,
 * which names the account and is not key material
 */
const reportKeyFailure =
  (action: "forget", publicKey: string) => (error: unknown) => {
    accountLog.error(error, { report: true, context: { action, publicKey } });
  };

/**
 * How many deploys hold the wallet's accounts. A deploy signs with the account
 * it started with, so a change of account meanwhile would leave the chip and
 * the Deploy payer line naming an account that is not paying
 */
let switchHolds = 0;
const switchHoldListeners = new Set<(isHeld: boolean) => void>();
const tellSwitchHold = () => {
  for (const cb of switchHoldListeners) cb(switchHolds > 0);
};

/** Refuse to change the wallet's accounts while a deploy holds them */
const refuseWhileSwitchHeld = () => {
  if (switchHolds > 0) throw new AccountsHeldError();
};

/**
 * Refuse a new account while the wallet is unavailable or loading: it is
 * never saved then, so the account would live only in memory and be lost on
 * reload, and a loading wallet may already hold accounts
 */
const refuseWhileUnavailable = () => {
  if (PgWallet.state === "unavailable") {
    throw new Error(
      "Wallet unavailable: it could not be read, so no account can be added. Run connect to try again."
    );
  }
  if (PgWallet.state === "loading") {
    throw new Error(
      "Wallet still loading: no account can be added until it is read. Try again in a moment."
    );
  }
};

@derivable(derive)
@updatable({ defaultState, storage, migrate })
class _PgWallet {
  /**
   * Add a new account.
   *
   * Under a provider that keeps the keys out of the page
   * (`hasKeysInPage === false`) the account is its name and public key: its
   * key is the provider's, stored by `makeKey` or the key panel's import, and
   * a keypair is refused.
   *
   * @param params.name name of the account
   * @param params.publicKey public key of a key the provider holds (from
   * `makeKey`)
   * @param params.keypair keypair to add, under a provider that holds keys in
   * the page; with neither, a random one
   * @returns `false` when an account with the name or key already existed
   * and it switched to that account instead
   * @throws while the wallet is unavailable or still loading
   * @throws {AccountsHeldError} while a deploy holds the accounts
   */
  static add(params?: {
    name?: string;
    publicKey?: string;
    keypair?: PgWeb3.Keypair;
  }) {
    refuseWhileSwitchHeld();
    refuseWhileUnavailable();
    const hasKeysInPage = signerProvider.hasKeysInPage;
    if (!hasKeysInPage && params?.keypair) {
      throw new Error("Import the key file from the key panel.");
    }
    if (!hasKeysInPage && !params?.publicKey) {
      throw new Error("A new account's key comes from PgWallet.addNew.");
    }
    const name = params?.name ?? PgWallet.getNextAvailableAccountName();
    const keypair =
      params?.keypair ??
      (params?.publicKey ? undefined : PgWeb3.Keypair.generate());
    const publicKey = keypair?.publicKey.toBase58() ?? params?.publicKey;
    if (!publicKey) throw new Error("No public key for the new account");

    // Validate name
    PgWallet.validateAccountName(name);

    // Check if account exists
    const accountIndex = PgWallet.accounts.findIndex((acc) => {
      return (name && acc.name === name) || acc.publicKey === publicKey;
    });
    if (accountIndex !== -1) {
      // Account exists, switch to the account
      PgWallet.switch(accountIndex);
      return false;
    }

    // Add the account
    if (hasKeysInPage) {
      const kp = keypair
        ? Array.from(keypair.secretKey)
        : Array.from(
            signerProvider.secretKeyFor(new PgWeb3.PublicKey(publicKey))
          );
      PgWallet.accounts.push({ kp, name, publicKey });
    } else {
      PgWallet.accounts.push({ name, publicKey });
    }

    // Update the accounts
    PgWallet.update({
      state: "pg",
      accounts: PgWallet.accounts,
      currentIndex: PgWallet.accounts.length - 1,
    });

    return true;
  }

  /**
   * Add an account with a new key, which the signer provider makes.
   *
   * @param name name of the account, by default the next free default name
   * @returns `false` when an account with the name already existed and it
   * switched to that account instead
   * @throws while the wallet is unavailable or still loading, or when the provider cannot make
   * the key
   * @throws {AccountsHeldError} while a deploy holds the accounts
   */
  // eslint-disable-next-line layers/curry-order -- the name is optional as in `add`, a call of the wallet API
  static async addNew(name?: string) {
    refuseWhileSwitchHeld();
    refuseWhileUnavailable();
    const publicKey = await signerProvider.makeKey();
    const forget = () =>
      signerProvider
        .forgetKey(publicKey)
        .catch(reportKeyFailure("forget", publicKey));
    try {
      const added = PgWallet.add({ name, publicKey });
      if (!added) await forget();
      return added;
    } catch (error) {
      await forget();
      throw error;
    }
  }

  /**
   * The wallet's first account, for a wallet with none. Making its key is
   * asynchronous, so every caller meanwhile (a derive, Deploy) shares this
   * attempt instead of adding a second account. A failure (the key page is
   * down) leaves the wallet with no account, as before the attempt, and is
   * reported once per attempt. It does not refuse the next call: Deploy and
   * Create wallet try again, where a kept failure refused both until the page
   * reloaded. Only the derive holds off after one (`FirstAccount`).
   *
   * @returns what `addNew` resolves with, or `false` when a wallet that was
   * loading brought accounts of its own
   * @throws what `addNew` threw, to the callers that shared that attempt
   */
  static addFirst() {
    if (firstAccount.kind === "adding") return firstAccount.attempt;

    const attempt: Promise<boolean> = addFirstOnce().then(
      (added) => {
        // A provider change meanwhile started over: leave its state alone
        if (isCurrentAttempt(attempt)) firstAccount = { kind: "none" };
        return added;
      },
      (error: unknown) => {
        if (isCurrentAttempt(attempt)) firstAccount = { kind: "failed" };
        accountLog.error(error, { report: true });
        throw error;
      }
    );
    firstAccount = { kind: "adding", attempt };
    return attempt;
  }

  /**
   * Whether the wallet's derive may make the first account: not after an
   * attempt failed, until Deploy, Create wallet or a provider change succeeds
   * or starts over.
   */
  static canDeriveFirst() {
    return firstAccount.kind === "none";
  }

  /**
   * Settles once the page load's read was taken: at once unless the wallet
   * started `loading` under the key-origin provider. Whatever needs the
   * wallet's accounts waits on it rather than reading a loading wallet's
   * empty list.
   */
  static untilLoaded(): Promise<void> {
    return pageLoadTaken;
  }

  /**
   * Settles once the page load's read was taken and, for a connected wallet
   * (`pg` or `sol`), once `current` is derived or `CURRENT_TIMEOUT_MS` has
   * passed. `current` is derived a tick after the read is taken, so whatever
   * reads `current` itself, such as a run building `pg.wallet`, waits on
   * this rather than `untilLoaded`. After the timeout `current` may still be
   * missing, and the caller says so as it would for no wallet.
   */
  static async untilCurrent(): Promise<void> {
    await PgWallet.untilLoaded();
    if (PgWallet.current) return;
    if (PgWallet.state !== "pg" && PgWallet.state !== "sol") return;
    await new Promise<void>((resolve) => {
      const settle = () => {
        clearTimeout(timer);
        sub.dispose();
        resolve();
      };
      const timer = setTimeout(settle, CURRENT_TIMEOUT_MS);
      const sub = PgWallet.onDidChangeCurrent((current) => {
        // The derive answers asynchronously, never inside this call
        if (current) settle();
      });
    });
  }

  /**
   * Whether the accounts' keys are held in the page (the `local` provider).
   * When not, a dialog makes a key with `makeKey`, adds it with
   * `add({ publicKey })`, and imports and exports key files through the key
   * page's panel.
   */
  static hasKeysInPage() {
    return signerProvider.hasKeysInPage;
  }

  /**
   * Make a key for an account a dialog is about to add, stored at once by
   * the key-origin provider. One the dialog does not add is dropped with
   * `forgetKey`.
   *
   * @returns the new key's public key
   * @throws while the wallet is unavailable or still loading, or when the provider cannot make
   * the key
   */
  static makeKey() {
    refuseWhileUnavailable();
    return signerProvider.makeKey();
  }

  /**
   * Drop a key `makeKey` made that no account took. A key an account holds
   * is kept: it is the account's.
   *
   * @param publicKey the key's public key
   */
  static async forgetKey(publicKey: string) {
    if (PgWallet.accounts.some((account) => account.publicKey === publicKey)) {
      return;
    }
    await signerProvider
      .forgetKey(publicKey)
      .catch(reportKeyFailure("forget", publicKey));
  }

  /**
   * Remove the account at the given index, then its key. The last of the
   * accounts that remain becomes the current one. Does nothing when no account is at `index`.
   *
   * The key goes only once every record that could bring the account back
   * is stored without it (`isSavedForGood`): a key dropped under a record
   * that still lists its account leaves an account with no key on reload.
   * Otherwise the key stays and this throws, each time, for the caller to
   * show: a save that landed nowhere, or one that landed in `localStorage`
   * while the store may still list the account (`local-store-stale`), which
   * the next read merges back. The account has left `accounts` by then. A
   * key that could not be dropped is reported and the user is told.
   *
   * @param index account index
   * @throws {AccountsHeldError} while a deploy holds the accounts
   * @throws {RemovalNotSavedError} when the account may come back on reload
   */
  static async remove(index: number = PgWallet.currentIndex) {
    refuseWhileSwitchHeld();
    const removed: WalletAccount | undefined = PgWallet.accounts[index];
    if (!removed) return;

    // A new list, never the old one cut in place: a change is told only when
    // the value differs, by reference, from the one last told, and
    // `currentIndex` may stay the same number. With neither told, `current`
    // stays the removed account, and the account menu keeps listing it with
    // indexes that no longer match
    const accounts = PgWallet.accounts.filter((acc) => acc !== removed);
    const currentIndex = accounts.length - 1;
    removalsToSave.add(accounts);
    PgWallet.update({ accounts, currentIndex });

    const outcome = await writeWallet({
      state: PgWallet.state,
      accounts,
      currentIndex,
      standardName: PgWallet.standardName,
    });
    if (outcome === undefined || !isSavedForGood(outcome)) {
      accountLog.warn("account removal not saved", { context: { outcome } });
      throw new RemovalNotSavedError();
    }
    try {
      await signerProvider.forgetKey(removed.publicKey);
    } catch (error) {
      reportKeyFailure("forget", removed.publicKey)(error);
      tell("forget-failed");
    }
  }

  /**
   * Rename the account.
   *
   * @param name new name of the account
   * @param index account index
   */
  static rename(name: string, index: number = PgWallet.currentIndex) {
    PgWallet.validateAccountName(name);
    const accounts = structuredClone(PgWallet.accounts);
    accounts[index].name = name;
    PgWallet.update({ accounts });
  }

  /**
   * Import a keypair from the user's file system.
   *
   * @param name name of the account
   * @returns the imported keypair and whether it was added (`false`: the
   * wallet already held it and switched to it), or `undefined` when no file
   * was chosen
   * @throws {KeypairFileError} when the file is not a keypair; any other
   * failure, such as an unreadable file, propagates as it is
   * @throws while the wallet is unavailable or still loading, or under a provider that keeps
   * the keys out of the page (the key page's own panel imports there), before
   * the file picker opens
   * @throws {AccountsHeldError} while a deploy holds the accounts, before the
   * file picker opens
   */
  static async import(name?: string) {
    refuseWhileSwitchHeld();
    refuseWhileUnavailable();
    if (!signerProvider.hasKeysInPage) {
      throw new Error("Import the key file from the key panel.");
    }
    try {
      return await PgCommon.import(
        async (ev) => {
          const files = ev.target.files;
          if (!files?.length) return;

          const keypair = parseKeypairFile(await files[0].text());
          const added = PgWallet.add({ name, keypair });

          return { keypair, added };
        },
        { accept: ".json" }
      );
    } catch (err) {
      // Closing the picker imports nothing; it is not a failure
      if (PgCommon.isImportCancelled(err)) return;
      throw err;
    }
  }

  /**
   * Export the given or the existing keypair to the user's file system.
   *
   * @param params optional parameters
   * @param params.name optional name, defaults to the current wallet's name
   * @param params.keypair optional keypair, defaults to the current wallet
   * @throws under a provider that keeps the keys out of the page: the key
   * page's own panel exports the key file there
   */
  static export(params?: { name?: string; keypair?: PgWeb3.Keypair }) {
    if (!signerProvider.hasKeysInPage) {
      throw new Error("Export the key file from the key panel.");
    }
    params ??= {};
    if (!params.name || !params.keypair) {
      if (!PgWallet.current) throw new Error("Not connected");
      if (!PgWallet.current.isPg) throw new Error("Not Playground Wallet");

      params.name ??= PgWallet.current.name;
      params.keypair ??= PgWeb3.Keypair.fromSecretKey(
        signerProvider.secretKeyFor(PgWallet.current.publicKey)
      );
    }

    return PgCommon.export(
      `${PgCommon.toKebabFromTitle(params.name)}-keypair.json`,
      Array.from(params.keypair.secretKey)
    );
  }

  /**
   * Hold the wallet's accounts for a deploy: until the returned release runs,
   * `switch`, `selectStandard`, `add`, `addNew`, `import` and `remove` throw
   * `AccountsHeldError`. Other writes of the wallet's state (a load, a
   * disconnect, the repair of an index that names no account) are not held.
   * A connect (`setStandardCurrentWith`) refuses to make an extension current
   * once it is held, even for an approval asked before the deploy began.
   * Releasing twice releases once.
   */
  static holdSwitch() {
    switchHolds++;
    if (switchHolds === 1) tellSwitchHold();
    let isReleased = false;
    return () => {
      if (isReleased) return;
      isReleased = true;
      switchHolds--;
      if (switchHolds === 0) tellSwitchHold();
    };
  }

  /** Whether a deploy holds the wallet's accounts */
  static get isSwitchHeld() {
    return switchHolds > 0;
  }

  /** Called when a deploy takes or lets go of the wallet's accounts */
  static onDidChangeSwitchHeld(cb: (isHeld?: boolean) => void): Disposable {
    switchHoldListeners.add(cb);
    return { dispose: () => void switchHoldListeners.delete(cb) };
  }

  /**
   * Make a connected Wallet Standard wallet the current one.
   *
   * @throws {AccountsHeldError} while a deploy holds the accounts
   */
  static selectStandard(name: string) {
    refuseWhileSwitchHeld();
    PgWallet.update({ state: "sol", standardName: name });
  }

  /**
   * Switch to the given account index.
   *
   * @param index account index to switch to
   * @throws {AccountsHeldError} while a deploy holds the accounts
   */
  static switch(index: number) {
    refuseWhileSwitchHeld();
    if (!PgWallet.accounts[index]) {
      throw new Error(`Account index '${index}' not found`);
    }

    PgWallet.update({ state: "pg", currentIndex: index });
  }

  /**
   * Get the next available default account name.
   *
   * This method recurses until it founds an available wallet account name.
   *
   * @param index account index
   * @returns the next available default account name
   */
  static getNextAvailableAccountName(
    index: number = PgWallet.accounts.length
  ): string {
    try {
      const name = this._getDefaultAccountName(index);
      PgWallet.validateAccountName(name);
      return name;
    } catch {
      return PgWallet.getNextAvailableAccountName(index + 1);
    }
  }

  /**
   * Get all of the connected standard wallet adapters.
   *
   * @returns the connected standard wallet adapters
   */
  static getConnectedStandardWallets() {
    return PgWallet.standardWallets.filter(
      (w) => w.connected
    ) as StandardWallet<true>[];
  }

  /**
   * Get all of the connected wallets (both playground and standard).
   *
   * @returns all connected wallets
   */
  static getConnectedWallets() {
    return PgWallet.accounts
      .map(PgWallet.create)
      .concat(PgWallet.getConnectedStandardWallets());
  }

  /**
   * Create a Playground Wallet instance from the given account.
   *
   * @param account wallet account to derive the instance from
   * @returns a Playground Wallet instance
   */
  static create(account: WalletAccount): Wallet {
    return signerProvider.walletFor({
      name: account.name,
      publicKey: new PgWeb3.PublicKey(account.publicKey),
    });
  }

  /**
   * Show the storage notices raised before the toast host listened, and show
   * later ones at once. The `wallet-notice` effect calls it after mount.
   */
  static releaseNotices() {
    const held = heldNotices ?? [];
    heldNotices = undefined;
    held.forEach(showOrLog);
  }

  /**
   * Replace the provider that holds the accounts' keys and signs with them.
   * A first account still being made, or one that failed (`addFirst`), was the
   * old provider's, so the next call starts afresh.
   *
   * The local provider is the default. Set another before the wallet loads:
   * a wallet already derived keeps the provider it was made with.
   *
   * @param provider signer provider for every Playground Wallet account
   */
  static setSignerProvider(provider: WalletSignerProvider) {
    signerProvider = provider;
    // An attempt in flight, or a failure, was the old provider's
    firstAccount = { kind: "none" };
  }

  /**
   * Check whether the given wallet account name is valid.
   *
   * @param name wallet account name
   * @throws if the name is not valid
   */
  static validateAccountName(name: string) {
    name = name.trim();

    // Empty check
    if (!name) throw new Error("Account name can't be empty");

    // Check whether the name exists
    const nameExists = PgWallet.accounts.some((acc) => acc.name === name);
    if (nameExists) throw new Error(`Account '${name}' already exists`);
  }

  /**
   * Get the keypair bytes of the current wallet.
   *
   * NOTE: Used by WASM packages built against a `PgWallet` without
   * `signTransactionMessage`, and by client-v2's CLIs under the local provider,
   * where the page holds the key anyway; under the key origin they never call it.
   */
  static getKeypairBytes() {
    if (!PgWallet.current) throw new Error("Not connected");
    if (!PgWallet.current.isPg) throw new Error("Not Playground Wallet");

    return Array.from(signerProvider.secretKeyFor(PgWallet.current.publicKey));
  }

  /**
   * Get the public key bytes of the current wallet. Under the key origin the
   * WASM CLIs take it as their wallet signer's public key and leave the
   * signature to `signTransactionMessage`, so they never read the key.
   *
   * NOTE: Used by WASM packages (`wasm/utils/solana-playground-utils`).
   */
  static getPublicKeyBytes() {
    if (!PgWallet.current) throw new Error("Not connected");
    if (!PgWallet.current.isPg) throw new Error("Not Playground Wallet");

    return Array.from(PgWallet.current.publicKey.toBytes());
  }

  /**
   * Have the built-in wallet a WASM CLI started with sign the legacy
   * transaction message it is about to send. It goes through the wallet's
   * `signTransaction`, so the key page signs it as a transaction under the key
   * origin. The signature is checked against the bytes the CLI sent, so a
   * wallet that signed anything else is an error here, not a rejection from
   * the cluster.
   *
   * NOTE: Used by WASM packages (`wasm/utils/solana-playground-utils`).
   *
   * @param message serialized legacy message
   * @param publicKey base58 public key of the wallet the CLI started with
   * @returns the wallet's 64-byte signature over the message
   */
  static async signTransactionMessage(message: Uint8Array, publicKey: string) {
    const wallet = PgWallet.current;
    if (!wallet) throw new Error("Not connected");
    assertCurrentIs(publicKey);

    const tx = PgWeb3.Transaction.populate(
      PgWeb3.Message.from(Buffer.from(message))
    );
    const signed = await wallet.signTransaction(tx);
    const signature = signed.signatures.find((s) =>
      s.publicKey.equals(wallet.publicKey)
    )?.signature;
    if (!signature) {
      throw new Error(`The wallet ${publicKey} did not sign the transaction`);
    }
    const isValid = await ed25519.verify(
      Uint8Array.from(signature),
      Uint8Array.from(message),
      wallet.publicKey.toBytes()
    );
    if (!isValid) {
      throw new Error(
        `The wallet's signature for ${publicKey} does not match the transaction it was asked to sign`
      );
    }

    // The user may switch accounts or disconnect while the key page answers;
    // the CLI must not send from a wallet that is no longer current
    assertCurrentIs(publicKey);

    return Uint8Array.from(signature);
  }

  /**
   * Get the default name of the wallet account.
   *
   * @param index account index
   * @returns the wallet account name
   */
  private static _getDefaultAccountName(index: number = PgWallet.currentIndex) {
    return `Wallet ${index + 1}`;
  }
}

/**
 * Throw unless the current wallet is the built-in one with `publicKey`.
 *
 * @param publicKey base58 public key of the wallet a CLI run started with
 */
const assertCurrentIs = (publicKey: string) => {
  const wallet = PgWallet.current;
  if (!wallet?.isPg || wallet.publicKey.toBase58() !== publicKey) {
    throw new Error(
      `The wallet this command started with (${publicKey}) is no longer the current wallet`
    );
  }
};

export const PgWallet = declareDecorator(_PgWallet, {
  derivable: derive,
  updatable: { defaultState },
});
