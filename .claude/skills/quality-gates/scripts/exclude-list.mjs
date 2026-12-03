/** The exclude list of `yarn gates:check`: one `<gate id>: <key>` per line, shrinking only against the base branch's copy. */
import {
  duplicateLines,
  parseExcluded,
} from "../../quality-shared/scripts/line-list.mjs";

export { duplicateLines, parseExcluded };

const SEPARATOR = ": ";

export const formatLine = ({ gate, key }) => `${gate}${SEPARATOR}${key}`;

// A gate id holds no separator, and a key may, so the line splits at its first one
export const parseLine = (line) => {
  const at = line.indexOf(SEPARATOR);
  return { gate: line.slice(0, at), key: line.slice(at + SEPARATOR.length) };
};

export const addedLines = (base, head, allowed) => {
  const had = new Set(base);
  return head.filter((k) => !had.has(k) && !allowed.has(k));
};
