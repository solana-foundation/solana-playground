/** `manual-section.mjs <url>`: the `## Manual scenarios` section of a pull request, from the manual register. */
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

import { readReasons } from "../../quality-gates/checks/scenario-coverage.mjs";
import { readConfig, rootAbove } from "../../quality-gates/scripts/config.mjs";
import { splitKey } from "./spec-tests.mjs";

// What may follow a pull request URL in a link to that same pull request
const URL_CONTINUATIONS = "#/?";
const LIST_WORDS = { pair: " and ", comma: ", ", last: ", and " };
const FORMAT = {
  heading: "## Manual scenarios",
  intro: (capabilities) =>
    `The scenarios of ${capabilities} this pull request marks \`(manual)\`, each with the reason no automated test can check it:`,
  code: (text) => `\`${text}\``,
  bullet: (s) => `- **${s.name}:** ${s.reason}`,
  noUrl: "manual-section: needs a pull request URL",
  noLine: (register, pr) =>
    `manual-section: no line of ${register} links ${pr}`,
};

// `<pr>/pull/1` must not take the lines of `<pr>/pull/12`
const links = (url, pr) =>
  url === pr ||
  (url?.startsWith(pr) && URL_CONTINUATIONS.includes(url[pr.length]));

const listOf = (names) =>
  names.length < 3
    ? names.join(LIST_WORDS.pair)
    : `${names.slice(0, -1).join(LIST_WORDS.comma)}${LIST_WORDS.last}${names.at(
        -1
      )}`;

/** Code 0 with the section; 1 when no register line links `pr`; 2 without `pr` */
export const run = async (root, [pr]) => {
  if (!pr) return { code: 2, output: FORMAT.noUrl };
  const register = (await readConfig(root)).layout.manualRegister.path;
  const lines = (await readReasons(path.join(root, register))).filter((r) =>
    links(r.url, pr)
  );
  if (!lines.length) {
    return { code: 1, output: FORMAT.noLine(register, pr) };
  }
  const split = lines.map((r) => ({ ...splitKey(r.key), reason: r.reason }));
  const capabilities = [
    ...new Set(split.map((s) => FORMAT.code(s.capability))),
  ];
  return {
    code: 0,
    output: [
      FORMAT.heading,
      "",
      FORMAT.intro(listOf(capabilities)),
      "",
      ...split.map(FORMAT.bullet),
    ].join("\n"),
  };
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const root = await rootAbove(path.dirname(fileURLToPath(import.meta.url)));
  const { code, output } = await run(root, process.argv.slice(2));
  (code === 0 ? console.log : console.error)(output);
  process.exitCode = code;
}
