import { isSeahorse } from "../../utils/seahorse";
import { createFramework } from "../create";
import icon from "./icon.svg";

export const anchor = createFramework({
  name: "Anchor",
  description:
    "Anchor is a framework providing several convenient developer tools for writing Solana programs.",
  language: "Rust",
  icon,
  docs: {
    url: "https://www.anchor-lang.com/docs/quickstart/solpg",
  },
  githubExample: {
    name: "Create Account",
    url: "https://github.com/solana-foundation/program-examples/tree/main/basics/create-account/anchor",
  },
  getIsCurrent: (files) => {
    // A Seahorse repository is also a valid Anchor workspace, with a
    // placeholder `lib.rs`; claiming it would import that and drop the
    // Python. Declining it leaves `convertToPlaygroundLayoutWith` to refuse
    // it by name, and Export to fall back to the files as they are
    if (isSeahorse(files)) return false;

    for (const [path, content] of files) {
      if (!path.endsWith("lib.rs")) continue;
      const hasProgramMacro = content.includes("#[program]");
      if (hasProgramMacro) return true;
    }

    return false;
  },
});
