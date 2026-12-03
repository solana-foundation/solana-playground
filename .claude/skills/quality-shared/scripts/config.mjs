/** `quality.config.json`: where it is and how to read it. */
import fs from "fs/promises";
import path from "path";

import { readAt } from "./git.mjs";

export const CONFIG_FILE = "quality.config.json";
const ENCODING = "utf8";
const FORMAT = {
  noConfig: (dir) => `no ${CONFIG_FILE} at or above ${dir}`,
};

/** The nearest folder at or above `dir` that holds the configuration; throws when none does */
export const rootAbove = async (dir) => {
  let at = path.resolve(dir);
  for (;;) {
    const found = await fs.access(path.join(at, CONFIG_FILE)).then(
      () => true,
      () => false
    );
    if (found) return at;
    if (path.dirname(at) === at) {
      throw new Error(FORMAT.noConfig(dir));
    }
    at = path.dirname(at);
  }
};

export const readConfig = async (root) =>
  JSON.parse(await fs.readFile(path.join(root, CONFIG_FILE), ENCODING));

/** The configuration at `ref`, or `undefined` when `ref` has none */
export const readConfigAt = async (root, ref) => {
  const text = await readAt(root, ref, CONFIG_FILE);
  return text === undefined ? undefined : JSON.parse(text);
};
