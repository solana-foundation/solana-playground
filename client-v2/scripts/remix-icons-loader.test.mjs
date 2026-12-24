import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import * as remix from "@remixicon/react";

const require = createRequire(import.meta.url);
const { splitIcons } = require("./remix-icons-loader.cjs");

const source = await fs.readFile(
  fileURLToPath(import.meta.resolve("@remixicon/react")),
  "utf8"
);
const NAMES = Object.keys(remix);

describe("remix-icons-loader", () => {
  it("re-exports every icon the package exports from a module of its own", () => {
    const exported = splitIcons(source, "")
      .split("\n")
      .map((line) => {
        const [, name, query] = line.match(
          /^export \{ (\w+) \} from "\.\/index\.mjs\?icon=(\w+)";$/
        );
        assert.equal(name, query);
        return name;
      });
    assert.notEqual(NAMES.length, 0);
    assert.deepEqual(exported.sort(), NAMES.slice().sort());
  });

  it("gives each icon the package's own component, and nothing else", () => {
    for (const name of NAMES) {
      const component = remix[name].toString();
      const react = component.match(/=>([\w$]+)\.createElement\(/)[1];
      assert.equal(
        splitIcons(source, `?icon=${name}`),
        `import ${react} from "react";\nexport const ${name} = ${component};\n`
      );
    }
  });

  it("throws on an icon the package does not have", () => {
    assert.throws(() => splitIcons(source, "?icon=RiNope"), /has no RiNope/);
  });

  it("throws when the package's file is laid out another way", () => {
    assert.throws(
      () => splitIcons('export { RiAB } from "./icons/RiAB.mjs";', ""),
      /update the loader/
    );
    assert.throws(
      () =>
        splitIcons(
          'import t from"react";const a=({color:C})=>t.createElement("svg"),b=memo(a);export{a as RiAB,b as RiAt};',
          ""
        ),
      /no component for RiAt/
    );
  });
});
