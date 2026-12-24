/**
 * Scopes the Solana design system's stylesheet (`src/app/styles/design-system.css`)
 * to the areas that opt in, so the rest of the app keeps its own Tailwind theme.
 *
 * The DS clears Tailwind's defaults and gives shared names other meanings
 * (`bg-primary`, `rounded-sm`, `--radius-md`, `--font-text`…), so it is built as
 * a Tailwind compilation of its own, and this plugin narrows every rule in it to
 * a scope root and what is inside one:
 *
 * - `[data-ds]`: an area moved onto the DS (docs/design-system.md);
 * - `[data-base-ui-portal]`: the node every Base UI portal renders into
 *   `<body>`, so a DS dialog, menu or toast is in scope wherever it portals.
 *   Nothing outside the DS uses Base UI.
 *
 * The scope is added with `:where()`, so no selector gains specificity: inside
 * an area the DS's rules keep their own order, and win over the legacy rule of
 * the same name because they come later in the same layer. The token rules
 * written for `:root` move onto the roots; a mode rule (`[data-mode="dark"]`)
 * also reaches a root from `<html>`, where `applyThemeMode` puts the mode.
 *
 * Going global (every area moved): drop this plugin from postcss.config.js and
 * import the DS the way its docs do.
 */
const path = require("path");
const selectorParser = require("postcss-selector-parser");

const ROOTS = "[data-ds], [data-base-ui-portal]";
const IN_SCOPE = `:where(${ROOTS}, [data-ds] *, [data-base-ui-portal] *)`;
/** Attributes the theme reads off an ancestor: the mode and its overrides */
const CONTEXT_ATTRIBUTES = new Set([
  "data-mode",
  "data-primary",
  "data-contrast",
]);
/** At-rules whose blocks hold no selectors to scope */
const UNSCOPED_AT_RULES = new Set([
  "keyframes",
  "-webkit-keyframes",
  "font-face",
  "property",
  "counter-style",
  "page",
]);

const parse = (selector) => selectorParser().astSync(selector);

const isDocumentRoot = (node) =>
  (node.type === "pseudo" &&
    (node.value === ":root" || node.value === ":host")) ||
  (node.type === "tag" && (node.value === "html" || node.value === "body"));

/** The nodes of a selector's last compound, the one it matches */
const subjectOf = (selector) => {
  const nodes = [];
  for (const node of selector.nodes) {
    if (node.type === "combinator") nodes.length = 0;
    else nodes.push(node);
  }
  return nodes;
};

/**
 * The pseudo-elements CSS also takes with one colon. A production build
 * minifies the sheet before this plugin runs, which rewrites `::before` to
 * `:before`.
 */
const ONE_COLON_PSEUDO_ELEMENTS = new Set([
  ":before",
  ":after",
  ":first-line",
  ":first-letter",
]);

const isPseudoElement = (node) =>
  node.type === "pseudo" &&
  (node.value.startsWith("::") ||
    ONE_COLON_PSEUDO_ELEMENTS.has(node.value.toLowerCase()));

/** `X` → `X:where(<in scope>)`, ahead of a pseudo-element if there is one */
const scopeSubject = (selector) => {
  const subject = subjectOf(selector);
  const where = parse(IN_SCOPE).first.first;
  const pseudoElement = subject.find(isPseudoElement);
  if (pseudoElement) selector.insertBefore(pseudoElement, where);
  else if (subject.length) selector.insertAfter(subject.at(-1), where);
  else selector.append(where);
};

/**
 * `:root` → the roots, at `:root`'s specificity; `html` and `body` at none.
 * `:root:not([data-mode])` (no mode set: follow the system) also needs no
 * ancestor with the mode, since `<html>` carries it.
 */
const toRoots = (selector, subject) => {
  for (const node of subject) {
    if (!isDocumentRoot(node)) continue;
    const pseudo = node.type === "pseudo" && node.value !== ":host";
    node.replaceWith(
      parse(`${pseudo ? ":is" : ":where"}(${ROOTS})`).first.first
    );
  }
  for (const node of subjectOf(selector)) {
    if (node.type !== "pseudo" || node.value !== ":not") continue;
    for (const inner of [...node.nodes]) {
      if (inner.nodes.length === 1 && inner.first.type === "attribute") {
        node.append(parse(`${inner.toString().trim()} *`).first);
      }
    }
  }
};

/** A selector that is one context attribute, such as `[data-mode="dark"]` */
const isContextOnly = (selector) =>
  selector.nodes.length === 1 &&
  selector.first.type === "attribute" &&
  CONTEXT_ATTRIBUTES.has(selector.first.attribute);

const scopeSelectorList = (list) => {
  const out = [];
  parse(list).each((selector) => {
    // The space after a comma: kept, it would sit between the scope and a
    // lone pseudo-element (`, ::before`) and make it a descendant
    if (selector.first) selector.first.spaces.before = "";
    const subject = subjectOf(selector);
    if (subject.some(isDocumentRoot)) {
      toRoots(selector, subject);
      out.push(selector.toString().trim());
      return;
    }
    if (isContextOnly(selector)) {
      out.push(`${selector.toString().trim()} :where(${ROOTS})`);
    }
    scopeSubject(selector);
    out.push(selector.toString().trim());
  });
  return [...new Set(out)].join(", ");
};

const isInside = (rule, test) => {
  for (let node = rule.parent; node; node = node.parent) {
    if (test(node)) return true;
  }
  return false;
};

/** @param {{ file: string }} options the stylesheet to scope, absolute */
const plugin = ({ file }) => ({
  postcssPlugin: "postcss-ds-scope",
  Once(root, { result }) {
    const from = result.opts.from && path.resolve(result.opts.from);
    if (from !== path.resolve(file)) return;
    root.walkRules((rule) => {
      const atRule = (node) =>
        node.type === "atrule" &&
        UNSCOPED_AT_RULES.has(node.name.toLowerCase());
      if (isInside(rule, atRule)) return;
      // A nested rule is already inside its scoped parent
      if (isInside(rule, (node) => node.type === "rule")) return;
      rule.selector = scopeSelectorList(rule.selector);
    });
  },
});
plugin.postcss = true;
plugin.scopeSelectorList = scopeSelectorList;

module.exports = plugin;
