/** A call the page sends the Rust Analyzer worker */
export type WorkerCall = { id: number; method: string; args: unknown[] };

/** The worker's answer to one `WorkerCall` */
export type WorkerReply =
  | { id: number; kind: "result"; result: unknown }
  /** The call was wrong (no such method); the analyzer goes on */
  | { id: number; kind: "error"; message: string }
  /** The analyzer panicked, on this call or an earlier one, and answers nothing more */
  | { id: number; kind: "down"; message: string };

/**
 * Answers the page's calls on one `WorldState`.
 *
 * A Rust panic traps the WASM in the middle of a method, so wasm-bindgen never
 * releases its borrow of the object, and the WASM state is no longer
 * trustworthy: after a `&mut self` method such as `update`, every later call
 * throws "recursive use of an object detected which would lead to unsafe
 * aliasing in rust" (SOLANA-PLAYGROUND-32). So the first call that throws puts
 * the analyzer down for good: it is answered `down`, and so is every call
 * after it, without touching the object again.
 *
 * @param takePanic the message Rust's panic hook printed during the call, if
 * any, cleared once taken
 * @returns a function from the world state to its call answerer
 */
export const answerWith =
  (takePanic: () => string | undefined) => (state: object) => {
    let down: string | undefined;
    return ({ id, method, args }: WorkerCall): WorkerReply => {
      if (down !== undefined) return { id, kind: "down", message: down };
      const fn: unknown = Reflect.get(state, method);
      if (typeof fn !== "function") {
        return {
          id,
          kind: "error",
          message: `Rust Analyzer has no method \`${method}\``,
        };
      }
      try {
        return { id, kind: "result", result: fn.apply(state, args) };
      } catch (e) {
        down = `${method}: ${takePanic() ?? String(e)}`;
        return { id, kind: "down", message: down };
      }
    };
  };

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("components/Editor/Monaco/languages/rust/rust-analyzer/worker-answer", () => {
    const RECURSIVE_USE =
      "recursive use of an object detected which would lead to unsafe aliasing in rust";

    /**
     * A `WorldState` that borrows itself the way wasm-bindgen does: a panic
     * (a WASM trap) leaves the borrow taken, so the next call throws
     */
    const wasmLikeState = () => {
      let isBorrowed = false;
      const state = {
        calls: 0,
        update(_path: string, content: string) {
          if (isBorrowed) throw new Error(RECURSIVE_USE);
          isBorrowed = true;
          state.calls += 1;
          if (content === "panics") {
            throw new WebAssembly.RuntimeError("unreachable");
          }
          isBorrowed = false;
          return { diagnostics: [] };
        },
      };
      return state;
    };

    const updateCall = (id: number, content: string): WorkerCall => ({
      id,
      method: "update",
      args: ["/src/lib.rs", content],
    });

    it("throws recursive use on the call after a panic, when the object is called again", () => {
      const state = wasmLikeState();
      expect(() => state.update("/src/lib.rs", "panics")).toThrow(
        "unreachable"
      );
      expect(() => state.update("/src/lib.rs", "fn main() {}")).toThrow(
        RECURSIVE_USE
      );
    });

    it("answers a call with its result", () => {
      const answer = answerWith(() => undefined)(wasmLikeState());
      expect(answer(updateCall(1, "fn main() {}"))).toEqual({
        id: 1,
        kind: "result",
        result: { diagnostics: [] },
      });
    });

    it("answers a panic as down, with the panic hook's message", () => {
      const answer = answerWith(() => "panicked at src/world_state.rs:187")(
        wasmLikeState()
      );
      expect(answer(updateCall(1, "panics"))).toEqual({
        id: 1,
        kind: "down",
        message: "update: panicked at src/world_state.rs:187",
      });
    });

    it("answers every call after a panic as down without calling the object again", () => {
      const state = wasmLikeState();
      const answer = answerWith(() => undefined)(state);
      answer(updateCall(1, "panics"));
      expect(answer(updateCall(2, "fn main() {}"))).toEqual({
        id: 2,
        kind: "down",
        message: "update: RuntimeError: unreachable",
      });
      expect(state.calls).toBe(1);
    });

    it("answers an unknown method as an error and stays up", () => {
      const answer = answerWith(() => undefined)(wasmLikeState());
      expect(answer({ id: 1, method: "nope", args: [] })).toEqual({
        id: 1,
        kind: "error",
        message: "Rust Analyzer has no method `nope`",
      });
      expect(answer(updateCall(2, "fn main() {}")).kind).toBe("result");
    });
  });
}
