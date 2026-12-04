import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { actedBy } from "../../quality-shared/scripts/fixture.mjs";
import { FLAGS, INDEX, lintGates, renderIndex } from "./lint-gates.mjs";

const RULE = "A text never restates the code it names.";
const gate = (frontmatter) => `---\n${frontmatter}\n---\n\n${RULE}\n`;

// A fixture gate's id, file, and the frontmatters the cases need
const ID = "writing/a";
const FILE = `${ID}.md`;
const FRONTMATTER = {
  judged: "weight: 0.8\ntest: judgement",
  offScale: "weight: 0.5\ntest: judgement",
  noTest: "weight: 0.8",
  heavyJudged: "weight: 1.0\ntest: judgement",
  heavyQuoted: `weight: "1.0"\ntest: 'judgement'`,
  light: "weight: 0.4\ntest: judgement",
};
const EXPECTED = {
  weights: "0.2, 0.4, 0.6, 0.8, 1.0",
  noTest: "test",
  outsideTopic: "a.md",
  topicLayout: "<topic>/<name>.md",
  judgement: "not judgement",
};

const withIndex = (path, text) => {
  const files = { [path]: text };
  files[INDEX] = renderIndex([], files);
  return files;
};

const assertOneError = (errors, fragments) => {
  assert.equal(errors.length, 1, errors.join("\n"));
  for (const fragment of fragments)
    assert.ok(errors[0].includes(fragment), errors[0]);
};

describe("quality-gates: A well-formed gate", () => {
  describe("WHEN the gates linter runs over a gate at `writing/<name>.md` with `weight: 0.8` and `test: judgement`", () => {
    const errors = actedBy(() =>
      lintGates([], withIndex(FILE, gate(FRONTMATTER.judged)))
    );

    it("THEN reports no error for that gate", () => {
      assert.deepEqual(errors(), []);
    });
  });
});

describe("quality-gates: A weight off the scale", () => {
  describe("WHEN the gates linter runs over a gate with `weight: 0.5`", () => {
    const errors = actedBy(() =>
      lintGates([], withIndex(FILE, gate(FRONTMATTER.offScale)))
    );

    it("THEN exits with an error, naming the gate id and the allowed weights", () => {
      assertOneError(errors(), [ID, EXPECTED.weights]);
    });
  });
});

describe("quality-gates: A gate without a test", () => {
  describe("WHEN the gates linter runs over a gate whose frontmatter has no `test`", () => {
    const errors = actedBy(() =>
      lintGates([], withIndex(FILE, gate(FRONTMATTER.noTest)))
    );

    it("THEN exits with an error, naming the gate id", () => {
      assertOneError(errors(), [ID, EXPECTED.noTest]);
    });
  });
});

describe("quality-gates: A gate outside a topic folder", () => {
  describe("WHEN the gates linter runs over a gate file directly under `.agents/gates/`", () => {
    const errors = actedBy(() =>
      lintGates([], withIndex(EXPECTED.outsideTopic, gate(FRONTMATTER.judged)))
    );

    it("THEN exits with an error, naming the file and the `<topic>/<name>.md` layout", () => {
      assertOneError(errors(), [EXPECTED.outsideTopic, EXPECTED.topicLayout]);
    });
  });
});

describe("quality-gates: A 1.0 gate settled by judgement", () => {
  describe("WHEN the gates linter runs over a gate with `weight: 1.0` and `test: judgement`", () => {
    const errors = actedBy(() =>
      lintGates([], withIndex(FILE, gate(FRONTMATTER.heavyJudged)))
    );

    it("THEN exits with an error, naming the gate id", () => {
      assertOneError(errors(), [ID, EXPECTED.judgement]);
    });
  });

  describe("WHEN the weight and the test are quoted, as `weight: \"1.0\"` and `test: 'judgement'`", () => {
    const errors = actedBy(() =>
      lintGates([], withIndex(FILE, gate(FRONTMATTER.heavyQuoted)))
    );

    it("THEN exits with the same error", () => {
      assertOneError(errors(), [ID, EXPECTED.judgement]);
    });
  });
});

describe("quality-gates: Writing the index", () => {
  const README = { file: "README.md", text: "# Gates\n", heading: "# Gates" };
  const BINDING = { gate: ID, check: "prose", kinds: ["restated"] };
  const ENTRY = `## ${ID}\n\nweight: 0.8 · test: judgement · settled by the prose check\n\n${RULE}`;

  describe("WHEN the gates linter writes the index over a folder that holds `README.md` and one gate", () => {
    const index = actedBy(() =>
      renderIndex([BINDING], {
        [FILE]: gate(FRONTMATTER.judged),
        [README.file]: README.text,
      })
    );

    it("THEN writes the gate's id, weight, test, how its bindings settle it, and rule, and leaves out the text of `README.md`", () => {
      assert.ok(index().includes(ENTRY), index());
      assert.ok(!index().includes(README.heading), index());
    });
  });

  // `writing/a-b` sorts before `writing/a.md` by file name, after `writing/a` by id
  const LONGER = `${ID}-b`;
  const heading = (id) => `## ${id}\n`;

  describe("WHEN the gates linter writes the index over gates `writing/a-b` and `writing/a`", () => {
    const index = actedBy(() =>
      renderIndex([], {
        [`${LONGER}.md`]: gate(FRONTMATTER.judged),
        [FILE]: gate(FRONTMATTER.judged),
      })
    );

    it("THEN writes them sorted by id, `writing/a` first", () => {
      assert.ok(
        index().indexOf(heading(ID)) < index().indexOf(heading(LONGER)),
        index()
      );
    });
  });
});

describe("quality-gates: A gate the index misses", () => {
  const OTHER = "writing/b.md";

  describe("WHEN the gates linter runs over a folder with a gate that `INDEX.md` does not hold", () => {
    const errors = actedBy(() => {
      const files = withIndex(FILE, gate(FRONTMATTER.judged));
      files[OTHER] = gate(FRONTMATTER.light);
      return lintGates([], files);
    });

    it("THEN exits with an error, naming `INDEX.md` and the command that regenerates it", () => {
      assertOneError(errors(), [INDEX, FLAGS.writeIndex]);
    });
  });
});

describe("the gates linter", () => {
  const SPLIT_ID = "writing/a: b";

  it("rejects a gate id that holds the separator of an exclude list line", () => {
    const files = withIndex(`${SPLIT_ID}.md`, gate(FRONTMATTER.judged));
    assertOneError(lintGates([], files), [SPLIT_ID]);
  });
});
