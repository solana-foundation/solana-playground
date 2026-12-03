// jsdom ships no Web Crypto. Browsers all do, so the app uses it directly and
// the gap is the test environment's, not the code's - polyfill rather than add
// a weaker fallback to production.
import { webcrypto } from "crypto";
import { readFileSync } from "fs";
import { createRequire } from "module";
import { TextDecoder, TextEncoder } from "util";

if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, "crypto", {
    value: webcrypto,
    configurable: true,
  });
}

// Same story: standard in browsers, absent from jsdom
if (!globalThis.TextEncoder) {
  Object.assign(globalThis, { TextEncoder, TextDecoder });
}

// And `ResizeObserver`, which the design system's message composer and chat
// parts observe their boxes with: a no-op, since jsdom lays nothing out. A
// test that needs its callbacks stubs its own (`vi.stubGlobal`).
const noopObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
if (typeof window !== "undefined" && !("ResizeObserver" in globalThis)) {
  Object.defineProperty(globalThis, "ResizeObserver", {
    value: noopObserver,
    configurable: true,
    writable: true,
  });
}
// Not `IntersectionObserver`: code that reads its absence as "cannot tell"
// (the tutorial feed's pill) is tested that way. A test that renders the DS's
// thinking mark, which watches its own visibility, stubs one of its own.

// And `Element.animate`, which the DS's thinking mark runs its dots with: a
// finished animation that does nothing
if (typeof Element !== "undefined" && !Element.prototype.animate) {
  Element.prototype.animate = function animate() {
    return {
      cancel() {},
      finish() {},
      pause() {},
      play() {},
      finished: Promise.resolve(),
      addEventListener() {},
      removeEventListener() {},
    } as unknown as Animation;
  };
}

// Same again for `matchMedia`, which `useViewport` reads: absent, every
// component that asks for the width class (a dialog's frame, the tab row)
// failed to render. Nothing matches, so the window reads as wide; a test of
// another width stubs its own (`vi.stubGlobal`). Node-environment specs have
// no `window` at all.
if (typeof window !== "undefined" && !window.matchMedia) {
  Object.defineProperty(window, "matchMedia", {
    value: (media: string) => ({
      matches: false,
      media,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
    configurable: true,
    writable: true,
  });
}

// jsdom has no IndexedDB, and `PgFs` constructs a lightning-fs store the
// moment it is imported -- so any module that transitively reaches it fails to
// load here, not just the ones that use it. Since chat threads now live in
// `PgFs`, that is most of the assistant.
//
// `fake-indexeddb` does not help: lightning-fs throws bare `DOMException`s
// against it and takes the worker down. So the module is replaced with an
// in-memory one, once per test file: the tests in one file share its files.
// Nothing under jsdom could use the real filesystem anyway; the browser round
// trip is covered in `e2e/`.
vi.mock("./utils/explorer/fs", async () =>
  (await import("./test-utils/mock-fs")).mockFsModule()
);

// A test that reaches the network without saying what it expects back is a
// bug, so `fetch` is replaced with a function that throws, rather than
// hanging or, worse, making the request: Node 22 has a real `fetch`, and
// vitest's jsdom environment exposes it. Tests install their own with
// `vi.spyOn`, which needs something on the global to replace; `writable`
// keeps the older tests that assign `global.fetch` working.
Object.defineProperty(globalThis, "fetch", {
  value: () => {
    throw new Error("fetch is not stubbed in this test");
  },
  configurable: true,
  writable: true,
});

// Webpack loads `.md` as raw text (`asset/source` in `craco.config.js`), and
// the tutorials `require` it lazily. vitest hands `require`
// straight to Node, past `vitest.config.ts`'s plugin, so Node is taught the
// same rule: a `.md` file's export is its text. Only `.md`: webpack's rule also
// covers `.rs`, `.py`, `.toml`, `.raw` and `.d.ts`, which no test loads; one
// that did would reach Node as JavaScript and fail with a SyntaxError.
createRequire(import.meta.url).extensions[".md"] = (module, filename) => {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- reads the repository's own files
  module.exports = readFileSync(filename, "utf8");
};

// Node 22 has a real `BroadcastChannel`, and vitest's jsdom environment
// exposes it, so the `typeof BroadcastChannel` checks in `effects/tab-sync`
// and `features/auth/lib/popup-channel.ts` opened real channels in every test
// that brought no fake. Deleted, as in a browser without one: a test that
// exercises cross-tab messaging installs its own on the global and says so.
delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
