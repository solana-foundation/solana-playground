/** Engine files for the tests of the quality-gates skill. */
import path from "node:path";

import { CONFIG_FILE } from "../../quality-shared/scripts/config.mjs";
import { fixtureConfig } from "../../quality-shared/scripts/fixture.mjs";
import { INDEX, renderIndex } from "./lint-gates.mjs";

const CHECK_EXT = ".mjs";
const reExport = (module) => `export * from ${JSON.stringify(module)};\n`;

/** The configuration completed by {@link fixtureConfig}, the gate files and their index, and a re-export of each module of `checks` ({ name: path }) */
export const engineFiles = (partial, gateFiles, checks = {}) => {
  const config = fixtureConfig(partial);
  const { gates, checks: checksDir } = config.layout;
  const under = (dir, files) =>
    Object.fromEntries(
      Object.entries(files).map(([rel, text]) => [
        path.posix.join(dir, rel),
        text,
      ])
    );
  return {
    [CONFIG_FILE]: JSON.stringify(config),
    [path.posix.join(gates, INDEX)]: renderIndex(config.bindings, gateFiles),
    ...under(gates, gateFiles),
    ...under(
      checksDir,
      Object.fromEntries(
        Object.entries(checks).map(([name, module]) => [
          name + CHECK_EXT,
          reExport(module),
        ])
      )
    ),
  };
};
