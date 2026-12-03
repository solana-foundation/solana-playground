/**
 * The exclude list of `yarn gates:check`: one `<gate id>: <key>` per line, `#` comment lines, and a list that only
 * shrinks against the base branch's copy.
 */

const SEPARATOR = ": ";

export const parseExcluded = (text) =>
  text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line && !line.startsWith("#"));

export const formatLine = ({ gate, key }) => `${gate}${SEPARATOR}${key}`;

// A gate id holds no separator, and a key may, so the line splits at its first one
export const parseLine = (line) => {
  const at = line.indexOf(SEPARATOR);
  return { gate: line.slice(0, at), key: line.slice(at + SEPARATOR.length) };
};

export const duplicateLines = (lines) => [
  ...new Set(lines.filter((k, i) => lines.indexOf(k) !== i)),
];

// A base without the list (`undefined`) adds none, so the PR that introduces a list passes its own check
export const addedLines = (base, head, allowed = new Set()) => {
  if (base === undefined) return [];
  const had = new Set(base);
  return head.filter((k) => !had.has(k) && !allowed.has(k));
};
