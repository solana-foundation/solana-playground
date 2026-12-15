import init, {
  initThreadPool,
  WorldState,
} from "@solana-playground/rust-analyzer";

import { answerWith } from "./worker-answer";

// Rust's panic hook (`console_error_panic_hook`) prints the panic here just
// before the WASM traps; keep the first line, so the page can report which
// Rust code panicked instead of only "unreachable"
let lastPanic: string | undefined;
// eslint-disable-next-line no-console -- the worker keeps printing the panic where Rust's hook sent it
const consoleError = console.error.bind(console);
// eslint-disable-next-line no-console -- reads the panic hook's output, see above
console.error = (...args: unknown[]) => {
  lastPanic = String(args[0]).split("\n", 1)[0].slice(0, 300);
  consoleError(...args);
};

(async () => {
  await init();

  // Thread pool initialization with the given number of threads
  // (pass `navigator.hardwareConcurrency` if you want to use all cores)
  // https://github.com/GoogleChromeLabs/wasm-bindgen-rayon
  await initThreadPool(navigator.hardwareConcurrency);

  const answer = answerWith(() => {
    const panic = lastPanic;
    lastPanic = undefined;
    return panic;
  })(new WorldState());

  onmessage = (ev) => {
    lastPanic = undefined;
    postMessage(answer(ev.data));
  };

  postMessage({ id: "ra-worker-ready" });
})();
