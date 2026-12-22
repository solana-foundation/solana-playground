import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import postcss from "postcss";

const require = createRequire(import.meta.url);
const dsScope = require("./postcss-ds-scope.cjs");

const FILE = path.resolve("src/app/styles/design-system.css");
const IN =
  ":where([data-ds], [data-base-ui-portal], [data-ds] *, [data-base-ui-portal] *)";
const ROOTS = "[data-ds], [data-base-ui-portal]";

const scopeWith = (from) => async (css) =>
  (await postcss([dsScope({ file: FILE })]).process(css, { from })).css;
const scope = scopeWith(FILE);

describe("postcss-ds-scope", () => {
  it("narrows a utility to the DS areas without adding specificity", async () => {
    assert.equal(
      await scope(".bg-primary { color: red; }"),
      `.bg-primary${IN} { color: red; }`
    );
  });

  it("puts the scope ahead of a pseudo-element, a lone one included", async () => {
    assert.equal(
      await scope("*, ::before, .a::placeholder { x: 1; }"),
      `*${IN}, ${IN}::before, .a${IN}::placeholder { x: 1; }`
    );
  });

  it("puts the scope ahead of a pseudo-element minified to one colon", async () => {
    assert.equal(
      await scope(
        ".before\\:absolute:before,.a:hover:after,.b:first-line,.c:first-letter,:before{x:1}"
      ),
      `.before\\:absolute${IN}:before, .a:hover${IN}:after, .b${IN}:first-line, .c${IN}:first-letter, ${IN}:before{x:1}`
    );
    // A pseudo-class is part of the element it narrows
    assert.equal(
      await scope(".a:first-child{x:1}"),
      `.a:first-child${IN}{x:1}`
    );
  });

  it("moves the token rules written for :root onto the scope roots", async () => {
    assert.equal(
      await scope(":root, :host { --radius-md: 12px; }"),
      `:is(${ROOTS}), :where(${ROOTS}) { --radius-md: 12px; }`
    );
  });

  it("lets a mode on <html> reach a scope root", async () => {
    assert.equal(
      await scope('[data-mode="dark"] { --x: 1; }'),
      `[data-mode="dark"] :where(${ROOTS}), [data-mode="dark"]${IN} { --x: 1; }`
    );
  });

  it("keeps an ancestor on <html> and scopes the element it styles", async () => {
    assert.equal(
      await scope(
        ':root[data-input-modality="pointer"] .field-focus { x: 1; }'
      ),
      `:root[data-input-modality="pointer"] .field-focus${IN} { x: 1; }`
    );
  });

  it("leaves keyframes and font faces alone", async () => {
    const css =
      '@keyframes spin { to { rotate: 1turn; } } @font-face { font-family: "A"; }';
    assert.equal(await scope(css), css);
  });

  it("leaves every other stylesheet alone", async () => {
    const css = ".bg-primary { color: red; }";
    assert.equal(await scopeWith(path.resolve("src/index.css"))(css), css);
  });
});
