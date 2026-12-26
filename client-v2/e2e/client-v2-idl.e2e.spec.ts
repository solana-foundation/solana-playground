import type { Locator, Page } from "@playwright/test";
import { Keypair } from "@solana/web3.js";

import { Endpoint } from "../src/entities/cluster/model/endpoint";
import {
  editorTookFocus,
  expect,
  json,
  LONG,
  openTerminal,
  replaceFile,
  runInTerminal,
  seedLocalWalletFor,
  seedWorkspace,
  terminalRows,
  test,
} from "./fixtures";

/**
 * The scenarios of `client-v2-idl` that show in Interact, and the
 * `client-v2-interact` scenario for a refused 1.x IDL: the build server's
 * answer carries an Anchor 1.x IDL, the cluster says the program is deployed.
 */

/** An Anchor 1.x IDL (spec 0.1.0), as `anchor idl build` writes one */
const IDL_V1 = {
  address: "6PNd3SLJU8V6mqVmDNaV6x2UR6A8ZedA3p5FPrBjAVkj",
  metadata: {
    name: "e2e_project",
    version: "0.1.0",
    spec: "0.1.0",
    description: "Created with Anchor",
  },
  instructions: [
    {
      name: "initialize",
      discriminator: [175, 175, 109, 31, 13, 152, 155, 237],
      accounts: [
        {
          name: "counter",
          writable: true,
          pda: {
            seeds: [
              { kind: "const", value: [99, 111, 117, 110, 116, 101, 114] },
            ],
          },
        },
        { name: "user", writable: true, signer: true },
        {
          name: "system_program",
          address: "11111111111111111111111111111111",
        },
      ],
      args: [],
    },
    {
      name: "increment_by",
      discriminator: [103, 82, 124, 55, 231, 50, 146, 138],
      accounts: [
        { name: "counter", writable: true },
        { name: "referrer", optional: true },
      ],
      args: [{ name: "amount", type: "u64" }],
    },
  ],
  accounts: [
    { name: "Counter", discriminator: [255, 176, 4, 245, 188, 253, 124, 25] },
  ],
  types: [
    {
      name: "Counter",
      type: { kind: "struct", fields: [{ name: "count", type: "u64" }] },
    },
  ],
};

/** A program account owned by the non-upgradeable loader: "deployed" */
const DEPLOYED_ACCOUNT = {
  data: ["", "base64"],
  executable: true,
  lamports: 1141440,
  owner: "BPFLoader2111111111111111111111111111111111",
  rentEpoch: 0,
  space: 0,
};

/** Builds with `idl` as the build server's IDL, then opens Interact */
const buildThenInteract = async (page: Page, idl: object) => {
  await page.route(`${Endpoint.DEVNET}/**`, async (route) => {
    const body = route.request().postDataJSON() as {
      id?: unknown;
      method?: string;
    } | null;
    if (body?.method !== "getAccountInfo") return route.continue();
    return json(route, {
      jsonrpc: "2.0",
      id: body.id,
      result: { context: { slot: 1 }, value: DEPLOYED_ACCOUNT },
    });
  });
  // CI has no build server: the request is answered here
  await page.route("**/build", (route) =>
    json(route, {
      stderr: "",
      // eslint-disable-next-line unicorn/no-null -- the build server answers `uuid: null` when nothing was stored
      uuid: null,
      idl,
    })
  );
  await page.locator("#flow-stage-tab-build").click();
  const build = page.locator("#flow-stage-panel-build");
  await build.getByRole("button", { name: /^Build$/ }).click();
  await expect(
    build.getByRole("heading", { name: "Build succeeded" })
  ).toBeVisible(LONG);

  await page.locator("#flow-stage-tab-interact").click();
  return page.locator("#flow-stage-panel-interact");
};

/** The labels of the open cards' inputs, in order: name, type, then the `mut` and `signer` tags */
const inputLabels = (panel: Locator) =>
  panel.locator('div:has(> [data-slot="input-type"])');

test.describe("client-v2-idl", () => {
  test("client-v2-idl: A 1.x IDL", async ({ seededPage: page }) => {
    const panel = await buildThenInteract(page, IDL_V1);

    const initialize = panel.getByRole("button", { name: /^initialize/ });
    const incrementBy = panel.getByRole("button", { name: /^incrementBy/ });
    await expect(initialize).toBeVisible(LONG);
    await expect(incrementBy).toBeVisible();
    await initialize.click();
    await expect(panel.getByRole("button", { name: "Send" })).toBeVisible();
    await expect(inputLabels(panel)).toHaveText([
      "counterpublicKeymut",
      "userpublicKeymutsigner",
      "systemProgrampublicKey",
    ]);

    await initialize.click();
    await incrementBy.click();
    await expect(inputLabels(panel)).toHaveText([
      "amountu64",
      "counterpublicKeymut",
      "referrerpublicKey",
    ]);
    await expect(panel.locator('[data-slot="stage-empty"]')).toHaveCount(0);
  });
});

test.describe("client-v2-interact", () => {
  test("client-v2-interact: Arriving on the stage", async ({
    seededPage: page,
  }) => {
    const panel = await buildThenInteract(page, IDL_V1);

    for (const name of [/^initialize/, /^incrementBy/]) {
      await expect(panel.getByRole("button", { name })).toHaveAttribute(
        "aria-expanded",
        "false",
        LONG
      );
    }
    await expect(panel.getByRole("button", { name: "Send" })).toHaveCount(0);
  });

  test("client-v2-interact: Two cards open", async ({ seededPage: page }) => {
    const panel = await buildThenInteract(page, IDL_V1);

    const initialize = panel.getByRole("button", { name: /^initialize/ });
    await initialize.click(LONG);
    await panel.getByRole("button", { name: /^incrementBy/ }).click();
    await expect(initialize).toHaveAttribute("aria-expanded", "true");
    await expect(panel.getByRole("button", { name: "Send" })).toHaveCount(2);
  });

  test("client-v2-interact: A 1.x IDL with a custom discriminator", async ({
    seededPage: page,
  }) => {
    const idl = {
      address: IDL_V1.address,
      metadata: IDL_V1.metadata,
      instructions: [
        {
          name: "initialize",
          discriminator: [1],
          accounts: [],
          args: [],
        },
      ],
    };
    const panel = await buildThenInteract(page, idl);

    await expect(
      panel.getByRole("heading", { name: "This IDL can't be read" })
    ).toBeVisible(LONG);
    await expect(panel.locator('[data-slot="callout"]')).toHaveText(
      "This IDL uses a custom discriminator on initialize, which Interact cannot call yet."
    );
    await expect(
      panel.getByRole("button", { name: /^initialize/ })
    ).toHaveCount(0);
  });
});

test.describe("client-v2-idl, 0.29", () => {
  test("client-v2-idl: A 0.29 IDL", async ({ context, page }) => {
    const idl = {
      version: "0.1.0",
      name: "e2e_project",
      instructions: [
        {
          name: "incrementBy",
          accounts: [{ name: "counter", isMut: true, isSigner: false }],
          args: [{ name: "amount", type: "u64" }],
        },
      ],
    };
    // `pg.program` needs a wallet
    await seedLocalWalletFor(page)({
      state: "pg",
      accounts: [
        { kp: Array.from(Keypair.generate().secretKey), name: "Wallet 1" },
      ],
      currentIndex: 0,
    });
    await seedWorkspace(page);
    await editorTookFocus(page);
    const panel = await buildThenInteract(page, idl);

    const card = panel.getByRole("button", { name: /^incrementBy/ });
    await expect(card).toContainText("1 arg · 1 account", LONG);
    await card.click();
    await expect(panel.getByRole("button", { name: "Send" })).toBeVisible();

    // The runtime hands a script the Anchor client built from the same IDL
    await page.locator("#flow-stage-tab-write").click();
    await replaceFile(context)(page)("client")("client.ts")(
      [
        `const built = ${JSON.stringify(JSON.stringify(idl))};`,
        'console.log("same idl:", JSON.stringify(pg.program.idl) === built);',
        'console.log("method:", typeof pg.program.methods.incrementBy);',
      ].join("\n")
    );
    await openTerminal(page);
    await runInTerminal(page, "run");
    await expect(terminalRows(page)).toContainText("same idl: true", LONG);
    await expect(terminalRows(page)).toContainText("method: function");
  });
});
