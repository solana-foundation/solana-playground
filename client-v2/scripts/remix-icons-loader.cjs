/**
 * A webpack loader that splits `@remixicon/react` into one module per icon.
 *
 * The package ships every icon in one file, `index.mjs`, and exports nothing
 * smaller. webpack wraps that file in a function, and esbuild, our minifier,
 * drops unused code only at the top level, so all ~3,000 icons shipped in
 * `main` (about 495 kB gzipped). Split, webpack leaves out an icon nobody
 * imports and puts the others in the chunks that use them.
 *
 * `index.mjs` becomes a list of re-exports from `index.mjs?icon=<name>`, and
 * each of those holds one icon. The package's `sideEffects: false` lets webpack
 * skip the re-exports nobody asks for.
 */
const ICON_START = /([\w$]+)=\(\{color:/g;

/** Every icon's component source by its exported name. Throws when the file is not laid out as expected, so a package update cannot lose icons unseen */
const parseIcons = (source) => {
  const layout = source.match(
    /import ([\w$]+) from ?"react";const ([^]+);export ?\{([^}]+)\};?\s*$/
  );
  if (!layout) {
    throw new Error(
      "remix-icons-loader: @remixicon/react's index.mjs is not one import, one const and one export; update the loader for this version"
    );
  }
  const [, react, declarations, exported] = layout;

  const starts = [...declarations.matchAll(ICON_START)];
  const components = new Map(
    starts.map((start, i) => [
      start[1],
      declarations
        .slice(start.index + start[1].length + 1, starts[i + 1]?.index)
        .replace(/,\s*$/, ""),
    ])
  );

  const icons = new Map(
    exported.split(",").map((specifier) => {
      const [local, name = local] = specifier.trim().split(" as ");
      const component = components.get(local);
      if (!component) {
        throw new Error(
          `remix-icons-loader: found no component for ${name} in @remixicon/react's index.mjs`
        );
      }
      return [name, component];
    })
  );
  return { react, icons };
};

/** The last source read, since webpack asks for the same file once per icon */
let last;
const iconsOf = (source) => {
  if (last?.source !== source) last = { source, ...parseIcons(source) };
  return last;
};

/** The module `index.mjs` becomes, or the one icon its `icon` query names */
const splitIcons = (source, resourceQuery) => {
  const { react, icons } = iconsOf(source);
  const name = new URLSearchParams(resourceQuery).get("icon");
  if (name === null) {
    return [...icons.keys()]
      .map((icon) => `export { ${icon} } from "./index.mjs?icon=${icon}";`)
      .join("\n");
  }
  const component = icons.get(name);
  if (!component) {
    throw new Error(`remix-icons-loader: @remixicon/react has no ${name}`);
  }
  return `import ${react} from "react";\nexport const ${name} = ${component};\n`;
};

module.exports = function remixIconsLoader(source) {
  return splitIcons(source, this.resourceQuery);
};
module.exports.splitIcons = splitIcons;
