/** The client's own `typescript`, which the quality checks parse sources with. */
import { createRequire } from "module";
import path from "path";

const PACKAGE_JSON = "package.json";
const NODE_MODULES = "node_modules";
const TYPESCRIPT = "typescript";
const FORMAT = {
  noTypescript: (clientDir) =>
    `${TYPESCRIPT} was not found under ${path.join(
      clientDir,
      NODE_MODULES
    )}: run \`yarn install\` in ${clientDir}.`,
};

/** The typescript module of `clientDir`; throws naming `yarn install` when it is not installed */
export const typescriptIn = (clientDir) => {
  try {
    return createRequire(path.join(clientDir, PACKAGE_JSON))(TYPESCRIPT);
  } catch (cause) {
    throw new Error(FORMAT.noTypescript(clientDir), { cause });
  }
};
