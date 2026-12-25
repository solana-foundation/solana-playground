/** The part of a Monaco text model read here */
interface TextModel {
  uri: { path: string };
  getValue: () => string;
  getVersionId: () => number;
}

/**
 * Keeps an editor's question and the text it is about together.
 *
 * The analyzer answers from the one text it was last sent, and a position past
 * that text panics, which stops it for the session. The editor's text runs
 * ahead of it: an edit is sent only once the crates the code names have loaded,
 * and a click meanwhile asked about a position the analyzer did not have
 * (SOLANA-PLAYGROUND-4Z). A question with no position, such as the folding
 * ranges, was answered for another text or file. So a question sends the
 * model's text first when the analyzer holds another one. The worker answers calls in the order they were
 * posted, so the question always finds that text.
 *
 * @param update the analyzer's `update`, which makes a file the open one and
 * replaces its text, and ignores a path it was not given by `loadLocalFiles`
 */
export const heldTextWith = <T>(
  update: (path: string, text: string) => Promise<T>
) => {
  let paths = new Set<string>();
  let held: { model: TextModel; version: number } | undefined;

  const isHeld = (model: TextModel) =>
    held?.model === model && held.version === model.getVersionId();

  const send = (model: TextModel): Promise<T> => {
    if (paths.has(model.uri.path)) {
      held = { model, version: model.getVersionId() };
    }
    return update(model.uri.path, model.getValue());
  };

  return {
    /** Call with the paths `loadLocalFiles` sends: it replaces every text */
    replaceFiles(loaded: string[]) {
      paths = new Set(loaded);
      held = undefined;
    },

    /** Sends the model's text, whether or not the analyzer holds it */
    send,

    /**
     * Asks about a model once the analyzer holds its text. The text and the
     * question are posted in the same tick, so no edit comes between them.
     *
     * @returns the answer, or `undefined` for a file the analyzer does not have
     */
    askAbout:
      (model: TextModel) =>
      async <A>(ask: () => Promise<A>): Promise<A | undefined> => {
        if (!paths.has(model.uri.path)) return undefined;
        if (isHeld(model)) return ask();
        const sent = send(model);
        // Together, so that a panic rejects both with a handler on each
        const [, answer] = await Promise.all([sent, ask()]);
        return answer;
      },
  };
};

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("components/Editor/Monaco/languages/rust/rust-analyzer/held-text", () => {
    const PATH = "/src/lib.rs";

    const modelOf = (text: string) => {
      const model = {
        uri: { path: PATH },
        text,
        version: 1,
        getValue: () => model.text,
        getVersionId: () => model.version,
      };
      return model;
    };

    const setUp = () => {
      /** The calls the worker gets, in the order they are posted */
      const posted: string[] = [];
      const heldText = heldTextWith((_path, text) => {
        posted.push(`update ${text}`);
        return Promise.resolve();
      });
      heldText.replaceFiles([PATH]);
      const ask = () => {
        posted.push("ask");
        return Promise.resolve("answer");
      };
      return { posted, heldText, ask };
    };

    it("sends the text before the first question, and not again for the next", async () => {
      const { posted, heldText, ask } = setUp();
      const model = modelOf("a");
      await expect(heldText.askAbout(model)(ask)).resolves.toBe("answer");
      await heldText.askAbout(model)(ask);
      expect(posted).toEqual(["update a", "ask", "ask"]);
    });

    it("posts the text and the question together, so no edit comes between", async () => {
      const { posted, heldText, ask } = setUp();
      const answer = heldText.askAbout(modelOf("a"))(ask);
      expect(posted).toEqual(["update a", "ask"]);
      await answer;
    });

    it("sends the text of a new model of the same file and version", async () => {
      const { posted, heldText, ask } = setUp();
      await heldText.askAbout(modelOf("a"))(ask);
      await heldText.askAbout(modelOf("b"))(ask);
      expect(posted).toEqual(["update a", "ask", "update b", "ask"]);
    });

    it("sends nothing more for a text `send` already sent", async () => {
      const { posted, heldText, ask } = setUp();
      const model = modelOf("a");
      await heldText.send(model);
      await heldText.askAbout(model)(ask);
      expect(posted).toEqual(["update a", "ask"]);
    });

    it("sends an edited text again", async () => {
      const { posted, heldText, ask } = setUp();
      const model = modelOf("a");
      await heldText.askAbout(model)(ask);
      model.text = "ab";
      model.version += 1;
      await heldText.askAbout(model)(ask);
      expect(posted).toEqual(["update a", "ask", "update ab", "ask"]);
    });

    it("sends the text again once the files are replaced", async () => {
      const { posted, heldText, ask } = setUp();
      const model = modelOf("a");
      await heldText.askAbout(model)(ask);
      heldText.replaceFiles([PATH]);
      await heldText.askAbout(model)(ask);
      expect(posted).toEqual(["update a", "ask", "update a", "ask"]);
    });

    it("asks nothing about a file the analyzer does not have", async () => {
      const { posted, heldText, ask } = setUp();
      heldText.replaceFiles([]);
      await expect(
        heldText.askAbout(modelOf("a"))(ask)
      ).resolves.toBeUndefined();
      expect(posted).toEqual([]);
    });
  });
}
