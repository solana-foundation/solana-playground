// Test-only stand-in for the legacy `@/utils` barrel, which needs the webpack
// build's globals to load: the Kora flow's tests mock it with
// `vi.mock("@/utils", () => import("./__fixtures__/mock-utils"))`, as the
// pacing test of `BpfLoaderUpgradeable` mocks its own. Nothing outside tests
// imports this.

export const PgCommon = {
  // Rejects on a stop, and at once after one, as `PgCommon.sleep` does
  sleep: (ms: number, abortController: AbortController | undefined) =>
    new Promise<void>((res, rej) => {
      if (abortController?.signal.aborted) {
        rej(new DOMException("Aborted", "AbortError"));
        return;
      }
      const id = setTimeout(res, ms);
      abortController?.signal.addEventListener("abort", () => {
        clearTimeout(id);
        rej(new DOMException("Aborted", "AbortError"));
      });
    }),
};

export const PgConnection = {};
export const PgTx = {};
export const PgWallet = {};

export const PgWeb3 = {
  BpfLoaderUpgradeableProgram: {
    // `UpgradeableLoaderState::size_of_programdata_metadata()` + the binary
    getProgramDataAccountSize: (programLen: number) => 45 + programLen,
    MINIMUM_EXTEND_PROGRAM_BYTES: 10_240,
  },
};
