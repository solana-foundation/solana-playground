/** The exclude list of `yarn gates:check`: one `<gate id>: <key>` per line, shrinking only against the base branch's copy. */
import {
  duplicateLines,
  parseExcluded,
} from "../../quality-shared/scripts/line-list.mjs";

export { duplicateLines, parseExcluded };

/** The separator of a line; a gate id never holds it */
export const SEPARATOR = ": ";

export const formatLine = ({ gate, key }) => `${gate}${SEPARATOR}${key}`;

/** The `{ gate, key }` of a line, split at its first separator since a key may hold one; `undefined` without one */
export const parseLine = (line) => {
  const at = line.indexOf(SEPARATOR);
  if (at <= 0) return undefined;
  return { gate: line.slice(0, at), key: line.slice(at + SEPARATOR.length) };
};
