/** A text file of one entry per line, with `#` comment lines: the exclude list and the manual register. */

export const parseExcluded = (text) =>
  text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line && !line.startsWith("#"));

export const duplicateLines = (lines) => [
  ...new Set(lines.filter((k, i) => lines.indexOf(k) !== i)),
];
