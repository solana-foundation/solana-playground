// The waits and time limits of the slice's network reads

/** How long one read of the RPC may take, but for a confirmation's: a stalled RPC must not hold the deploy and the wallet */
export const READ_LIMIT_MS = 30_000;

/** `read`, or a rejection once `ms` pass */
export const withinFor =
  (ms: number) =>
  <T>(read: Promise<T>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(new Error(`The network gave no answer in ${ms / 1000} s.`)),
        ms
      );
    });
    return Promise.race([read, timedOut]).finally(() => clearTimeout(timer));
  };

/** `answer`, or a rejection once `signal` aborts; it has no time limit */
export const orStopFor =
  (signal: AbortSignal) =>
  <T>(answer: Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      const handleAbort = () => reject(new Error("stopped while waiting"));
      if (signal.aborted) handleAbort();
      else signal.addEventListener("abort", handleAbort, { once: true });
      answer
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", handleAbort));
    });

/** `read`, or a rejection once `ms` pass or `signal` aborts */
export const withinOrStopFor =
  (signal: AbortSignal) =>
  (ms: number) =>
  <T>(read: Promise<T>) =>
    orStopFor(signal)(withinFor(ms)(read));

/** Sleeps `ms`, ending early once `signal` aborts */
export const waitFor = (signal: AbortSignal) => (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    if (signal.aborted) done();
    else signal.addEventListener("abort", done, { once: true });
  });
