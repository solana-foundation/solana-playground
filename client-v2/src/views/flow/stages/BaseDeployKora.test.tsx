// The Deploy stage on the Kora path: the plain action, "Change", the Kora who-pays line, the result card and the closing warning.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { DeployRunState } from "@/entities/deploy-run";
import { TooltipProvider } from "@/shared/ui/tooltip";

import { PROGRAM_ID, WALLET } from "../__fixtures__/addresses";
import type { DeployRecord } from "../state/deploy-history";
import type { BaseDeployProps } from "./BaseDeploy";
import BaseDeploy from "./BaseDeploy";
import { IDLE_VIEW } from "./deploy-view";

// `utils/settings.ts` reads this boot-time global as the `utils` barrel loads,
// which `@/features/deploy` reaches through its connected stage modules
vi.hoisted(() => {
  vi.stubGlobal("GLOBAL_SETTINGS", { default: {} });
});
// The wasm packages are built separately and absent from a plain checkout
vi.mock("@/utils/package", () => ({ PgPackage: {} }));

const IDLE_RUN: DeployRunState = {
  // eslint-disable-next-line unicorn/no-null -- `DeployRunState.step` is `null` while no deploy runs
  step: null,
  // eslint-disable-next-line unicorn/no-null -- `DeployRunState.approval` is `null` while none is asked
  approval: null,
  percent: 0,
  funds: false,
  upgrade: false,
};

const KORA: BaseDeployProps["deployPath"] = {
  path: "kora",
  redeploy: false,
  locked: undefined,
  isSignedIn: true,
};

const recordOf = (path: "kora" | "own_sol" | undefined): DeployRecord => ({
  id: "d1",
  workspace: "counter",
  cluster: "devnet",
  programId: PROGRAM_ID,
  // eslint-disable-next-line unicorn/no-null -- a stored record writes an absent signature as null
  signature: null,
  at: Date.UTC(2026, 11, 4),
  cost: 0,
  path,
});

const draw = (
  over: Pick<
    BaseDeployProps,
    "deployPath" | "closesOn" | "closingWarning" | "onPickPath"
  > & { history?: DeployRecord[] }
) => {
  const props: BaseDeployProps = {
    cluster: "devnet",
    built: true,
    view: IDLE_VIEW,
    details: {
      upgradable: undefined,
      authority: undefined,
      programSize: undefined,
    },
    history: over.history ?? [],
    payer: { address: WALLET, balance: 4.2, playground: true },
    run: IDLE_RUN,
    addressUrl: () => undefined,
    txUrl: () => undefined,
    onDeploy: vi.fn(),
    onAirdrop: vi.fn(),
    onSignIn: vi.fn(),
    backupSave: <button type="button">Save keypair</button>,
    onDismissBackup: vi.fn(),
    onStaleBuildAnswer: vi.fn(),
    onInteract: vi.fn(),
    onGoToBuild: vi.fn(),
    onShowLog: vi.fn(),
    onChangeNetwork: vi.fn(),
    isNetworkOffered: () => true,
    onShowNetwork: vi.fn(),
    idlName: undefined,
    idlUpload: <button>Upload IDL</button>,
    idlGuide: <button>Guide</button>,
    programKeypair: <section aria-label="Program id" />,
    onOpenCliGuide: vi.fn(),
    deployPath: over.deployPath,
    closesOn: over.closesOn,
    closingWarning: over.closingWarning,
    onPickPath: over.onPickPath,
    onOpenPathMenu: vi.fn(),
  };
  render(
    <TooltipProvider>
      <BaseDeploy {...props} />
    </TooltipProvider>
  );
  return props;
};

const action = () =>
  screen.getByRole("button", { name: /^(Re)?[Dd]eploy to devnet$/ });

describe("The payer line ends in Change on the Kora path", () => {
  it("reads Deploy to devnet and names Kora as the payer, ending in Change", () => {
    draw({ deployPath: KORA, onPickPath: vi.fn() });

    const line = screen.getByLabelText("Who pays");
    expect(line.textContent).toBe("Free, paid by Kora · Change");
    expect(
      screen.getByRole("button", { name: "Change who pays" })
    ).toBeTruthy();
  });

  it("reads Redeploy to devnet for an existing program", () => {
    draw({
      deployPath: {
        path: "kora",
        redeploy: true,
        locked: { path: "own_sol", holder: "paymaster" },
        isSignedIn: true,
      },
      onPickPath: vi.fn(),
      history: [recordOf("kora")],
    });
    expect(action().textContent).toBe("Redeploy to devnet");
  });

  it("names the Playground wallet on the own-wallet path, still ending in Change", () => {
    draw({
      deployPath: {
        path: "own_sol",
        redeploy: false,
        locked: undefined,
        isSignedIn: false,
      },
      onPickPath: vi.fn(),
    });
    expect(screen.getByLabelText("Who pays").textContent).toMatch(
      /^From your Playground wallet · .* · Change$/
    );
  });

  it("offers no Change where the Kora path is not offered", () => {
    draw({ deployPath: undefined });
    expect(action().textContent).toBe("Deploy to devnet");
    expect(
      screen.queryByRole("button", { name: "Change who pays" })
    ).toBeNull();
  });

  it("passes a pick with the program's redeploy flag and starts no deploy", async () => {
    const onPickPath = vi.fn();
    const props = draw({ deployPath: KORA, onPickPath });
    await userEvent.click(
      screen.getByRole("button", { name: "Change who pays" })
    );
    await userEvent.click(
      await screen.findByRole("menuitemradio", {
        name: /Deploy with your own wallet/,
      })
    );

    expect(onPickPath).toHaveBeenCalledExactlyOnceWith("own_sol", false);
    expect(props.onDeploy).not.toHaveBeenCalled();
  });
});

describe("client-v2-kora-deploy: Deploy pressed while the path is read", () => {
  it("names no payer and holds Deploy until the path is read", async () => {
    const props = draw({ deployPath: "reading", onPickPath: vi.fn() });

    expect(screen.getByLabelText("Who pays").textContent).toBe(
      "Checking who pays..."
    );
    expect(action()).toHaveProperty("disabled", true);
    await userEvent.click(action());
    expect(props.onDeploy).not.toHaveBeenCalled();
  });
});

describe("client-v2-kora-deploy: Path that could not be read", () => {
  it("names no payer and leaves Deploy on", async () => {
    const props = draw({ deployPath: "unknown", onPickPath: vi.fn() });

    expect(screen.getByLabelText("Who pays").textContent).toBe(
      "Who pays is checked when you deploy"
    );
    await userEvent.click(action());
    expect(props.onDeploy).toHaveBeenCalledOnce();
  });
});

describe("client-v2-deploy: Kora result", () => {
  it("shows Free, paid by Kora and the closing date, and no cost", () => {
    draw({
      deployPath: KORA,
      onPickPath: vi.fn(),
      history: [recordOf("kora")],
      closesOn: "11 Dec",
    });
    const card = screen.getByRole("status", { name: "Deploy result" });
    expect(card.textContent).toContain("Deployed to devnet");
    expect(card.textContent).toContain("Free, paid by Kora");
    expect(card.textContent).toContain(
      "Closes after 7 days with no transactions · 11 Dec"
    );
    expect(card.textContent).not.toContain("SOL");
  });

  it("shows the cost and no closing line for an own-SOL record", () => {
    const own: DeployRecord = {
      id: "d2",
      workspace: "counter",
      cluster: "devnet",
      programId: PROGRAM_ID,
      // eslint-disable-next-line unicorn/no-null -- a stored record writes an absent signature as null
      signature: null,
      at: Date.UTC(2026, 11, 4),
      cost: 2_000_000_000,
      path: "own_sol",
    };
    draw({ deployPath: KORA, history: [own] });
    const card = screen.getByRole("status", { name: "Deploy result" });
    expect(card.textContent).toContain("2.00 SOL");
    expect(card.textContent).not.toContain("Closes");
  });
});

describe("The closing callout", () => {
  it("shows the callout with the date", () => {
    draw({ deployPath: KORA, onPickPath: vi.fn(), closingWarning: "6 Dec" });
    expect(screen.getByRole("alert").textContent).toBe(
      "This program closes on 6 Dec. After that, deploying gets a new program id. Send it a transaction to keep it."
    );
  });

  it("shows no callout without a warning", () => {
    draw({ deployPath: KORA, onPickPath: vi.fn() });
    expect(screen.queryByText(/This program closes on/)).toBeNull();
  });
});
