import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { INDEX, lintGates, renderIndex } from "./lint-gates.mjs";

const gate = (frontmatter) =>
  `---\n${frontmatter}\n---\n\nA text never restates the code it names.\n`;

const withIndex = (path, text) => {
  const files = { [path]: text };
  files[INDEX] = renderIndex({}, files);
  return files;
};

const assertOneError = (errors, fragments) => {
  assert.equal(errors.length, 1, errors.join("\n"));
  for (const fragment of fragments)
    assert.ok(errors[0].includes(fragment), errors[0]);
};

describe("quality-gates: A well-formed gate", () => {
  describe("WHEN the gates linter runs over a gate at `writing/<name>.md` with `weight: 0.8` and `test: judgement`", () => {
    it("THEN reports no error for that gate", () => {
      const files = withIndex(
        "writing/a.md",
        gate("weight: 0.8\ntest: judgement")
      );
      assert.deepEqual(lintGates({}, files), []);
    });
  });
});

describe("quality-gates: A weight off the scale", () => {
  describe("WHEN the gates linter runs over a gate with `weight: 0.5`", () => {
    it("THEN exits with an error, naming the gate id and the allowed weights", () => {
      const files = withIndex(
        "writing/a.md",
        gate("weight: 0.5\ntest: judgement")
      );
      assertOneError(lintGates({}, files), [
        "writing/a",
        "0.2, 0.4, 0.6, 0.8, 1.0",
      ]);
    });
  });
});

describe("quality-gates: A gate without a test", () => {
  describe("WHEN the gates linter runs over a gate whose frontmatter has no `test`", () => {
    it("THEN exits with an error, naming the gate id", () => {
      const files = withIndex("writing/a.md", gate("weight: 0.8"));
      assertOneError(lintGates({}, files), ["writing/a", "test"]);
    });
  });
});

describe("quality-gates: A gate outside a topic folder", () => {
  describe("WHEN the gates linter runs over a gate file directly under `.agents/gates/`", () => {
    it("THEN exits with an error, naming the file and the `<topic>/<name>.md` layout", () => {
      const files = withIndex("a.md", gate("weight: 0.8\ntest: judgement"));
      assertOneError(lintGates({}, files), ["a.md", "<topic>/<name>.md"]);
    });
  });
});

describe("quality-gates: A 1.0 gate settled by judgement", () => {
  describe("WHEN the gates linter runs over a gate with `weight: 1.0` and `test: judgement`", () => {
    it("THEN exits with an error, naming the gate id", () => {
      const files = withIndex(
        "writing/a.md",
        gate("weight: 1.0\ntest: judgement")
      );
      assertOneError(lintGates({}, files), ["writing/a", "not judgement"]);
    });
  });

  describe("WHEN the weight and the test are quoted, as `weight: \"1.0\"` and `test: 'judgement'`", () => {
    it("THEN exits with the same error", () => {
      const files = withIndex(
        "writing/a.md",
        gate(`weight: "1.0"\ntest: 'judgement'`)
      );
      assertOneError(lintGates({}, files), ["writing/a", "not judgement"]);
    });
  });
});

describe("quality-gates: Writing the index", () => {
  describe("WHEN the gates linter writes the index over a folder that holds `README.md` and one gate", () => {
    it("THEN writes the gate's id, weight, test, how the map settles it, and rule, and leaves out the text of `README.md`", () => {
      const index = renderIndex(
        { "writing/a": { check: "prose" } },
        {
          "writing/a.md": gate("weight: 0.8\ntest: judgement"),
          "README.md": "# Gates\n",
        }
      );
      assert.ok(
        index.includes(
          "## writing/a\n\nweight: 0.8 · test: judgement · settled by the prose check\n\nA text never restates the code it names."
        ),
        index
      );
      assert.ok(!index.includes("# Gates"), index);
    });
  });

  describe("WHEN the gates linter writes the index over gates `writing/a-b` and `writing/a`", () => {
    it("THEN writes them sorted by id, `writing/a` first", () => {
      const index = renderIndex(
        {},
        {
          "writing/a-b.md": gate("weight: 0.8\ntest: judgement"),
          "writing/a.md": gate("weight: 0.8\ntest: judgement"),
        }
      );
      assert.ok(
        index.indexOf("## writing/a\n") < index.indexOf("## writing/a-b\n"),
        index
      );
    });
  });
});

describe("quality-gates: A gate the index misses", () => {
  describe("WHEN the gates linter runs over a folder with a gate that `INDEX.md` does not hold", () => {
    it("THEN exits with an error, naming `INDEX.md` and the command that regenerates it", () => {
      const files = withIndex(
        "writing/a.md",
        gate("weight: 0.8\ntest: judgement")
      );
      files["writing/b.md"] = gate("weight: 0.4\ntest: judgement");
      assertOneError(lintGates({}, files), [INDEX, "--write-index"]);
    });
  });
});
