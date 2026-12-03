import type { TupleFiles } from "@/utils";

/** The file a TypeScript client project opens on */
export const CLIENT_STARTER_FILE = "client/client.ts";

/** A TypeScript client's starter: no program, one client script */
export const CLIENT_STARTER: TupleFiles = [
  [
    CLIENT_STARTER_FILE,
    [
      "// Client",
      "const version = await pg.connection.getVersion();",
      'console.log("Cluster version:", version["solana-core"]);',
      "",
    ].join("\n"),
  ],
];
