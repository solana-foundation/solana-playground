import { ANCHOR_VERSION } from "@/shared/config/build-server";

import { createFramework } from "../create";
import icon from "./icon.svg";

export const anchor = createFramework({
  name: "Anchor",
  description:
    "Anchor is a framework providing several convenient developer tools for writing Solana programs.",
  language: "Rust",
  icon,
  versions: [ANCHOR_VERSION],
  docs: {
    url: "https://www.anchor-lang.com/docs/quickstart/solpg",
  },
  githubExample: {
    name: "Create Account",
    url: "https://github.com/solana-foundation/program-examples/tree/main/basics/create-account/anchor",
  },
  getIsCurrent: (files) => {
    for (const [path, content] of files) {
      if (!path.endsWith("lib.rs")) continue;
      const hasProgramMacro = content.includes("#[program]");
      if (hasProgramMacro) return true;
    }

    return false;
  },
});
