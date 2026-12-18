import { afterEach, beforeEach, expect, it } from "vitest";

import { createLogger, initLogger, resetLogger } from "./logger";
import { memoryProvider } from "./providers/memory";

// The scenarios of client-v2-logging's "A thrown value that is not an Error
// keeps its value"; the logger's other cases are its in-source tests
let logged: ReturnType<typeof memoryProvider>;

beforeEach(() => {
  logged = memoryProvider();
  initLogger({ providers: [logged] });
});

afterEach(() => resetLogger());

it("client-v2-logging: A promise rejects with a wallet's error object", () => {
  createLogger("logger:global").panic(
    { code: 4001, message: "User rejected the request." },
    { unhandled: true }
  );

  const { error } = logged.entries[0];
  expect(error?.message).toBe(
    "a promise rejected with an object (code 4001: User rejected the request.) and nothing caught it"
  );
  expect(error?.cause).toEqual({
    code: 4001,
    message: "User rejected the request.",
  });
});

it("client-v2-logging: An object with no message is logged", () => {
  createLogger("wallet:connect").error({
    isTrusted: true,
    secret: "s3cr3t",
  });

  const { error } = logged.entries[0];
  expect(error?.message).toBe(
    "wallet:connect logged an object (keys: isTrusted, secret) instead of an Error"
  );
  expect(error?.message).not.toContain("s3cr3t");
});

it("client-v2-logging: A key is logged as bytes", () => {
  createLogger("wallet:connect").error(new Uint8Array([7, 8, 9]));

  expect(logged.entries[0].error?.message).toBe(
    "wallet:connect logged a Uint8Array of 3 bytes instead of an Error"
  );
});

it("client-v2-logging: A long key in a message is masked, not cut", () => {
  const key = "4f".repeat(44);
  createLogger("logger:global").panic(
    { message: `first\n${"word ".repeat(30)}${key}` },
    { unhandled: true }
  );

  const message = logged.entries[0].error?.message ?? "";
  expect(message).toContain(`(first ${"word ".repeat(30)}[redacted])`);
  expect(message).not.toContain("4f4f");
  expect(message).not.toContain("\n");
});

it("client-v2-logging: An object throws while it is read", () => {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  createLogger("logger:global").panic(proxy, { unhandled: true });

  expect(logged.entries[0].error?.message).toBe(
    "a promise rejected with an object that could not be read and nothing caught it"
  );
});

it("client-v2-logging: A long message would cut a key's bytes short", () => {
  const bytes = Array.from({ length: 64 }, (_, i) => (i * 37 + 11) % 256);
  createLogger("logger:global").panic(
    { message: `${"word ".repeat(14)}${bytes.join(", ")}` },
    { unhandled: true }
  );

  const message = logged.entries[0].error?.message ?? "";
  expect(message).toContain("[redacted]");
  expect(message).not.toContain(bytes.slice(0, 3).join(", "));
});

it("client-v2-logging: A code and keys are kept short", () => {
  createLogger("wallet:connect").error({
    code: "word ".repeat(60),
    [`a_${"long_name_".repeat(5)}`]: 1,
  });

  expect(logged.entries[0].error?.message).toBe(
    `wallet:connect logged an object (code ${"word "
      .repeat(40)
      .trim()} ...; keys: code, ...) instead of an Error`
  );
});
