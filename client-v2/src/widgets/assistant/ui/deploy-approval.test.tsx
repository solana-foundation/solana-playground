// The deploy tool's approval as the panel draws it: the tool's question on the thread's card
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PlaygroundBridge } from "../../../views/sidebar/assistant/bridge/playground-bridge";
import { createTools } from "../../../views/sidebar/assistant/model/tools";
import { PgAssistant } from "../../../views/sidebar/assistant/store";
import type { Turn } from "../model/use-turn";
import { Thread } from "./Thread";

// `utils/settings.ts` reads this boot-time global as the `utils` barrel loads
vi.hoisted(() => {
  vi.stubGlobal("GLOBAL_SETTINGS", { default: {} });
});
// The wasm packages are built separately and absent from a plain checkout
vi.mock("@/utils/package", () => ({ PgPackage: {} }));
// The real bridge drags in the whole playground; the test passes its own
vi.mock("../../../views/sidebar/assistant/bridge/playground-bridge", () => ({
  realBridge: {},
}));

// The design system's thinking mark watches its own visibility; jsdom has no
// IntersectionObserver (setupTests leaves it out on purpose)
beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});

afterEach(() => {
  act(() => PgAssistant.clear());
});

describe("client-v2-deploy: Kora approval", () => {
  it("asks whether to deploy for free, with Allow and Deny", async () => {
    const deploy = vi.fn();
    const bridge = {
      getProjectContext: () => ({
        workspaceName: "counter",
        cluster: "devnet",
        // eslint-disable-next-line unicorn/no-null -- `ProjectContext.buildError` is `string | null`
        buildError: null,
      }),
      watchConnection: () => () => false,
      quoteDeploy: async () => ({
        network: "devnet",
        cost: 1_420_000_000,
        playground: true,
        path: "kora",
      }),
      deploy,
    } as unknown as PlaygroundBridge;
    const tool = createTools(bridge).find((t) => t.name === "deploy");
    if (!tool) throw new Error("createTools has no deploy tool");
    render(
      <Thread
        turn={{ busy: true, send: vi.fn() } as unknown as Turn}
        project="counter"
      />
    );

    let run: Promise<unknown> | undefined;
    await act(async () => {
      run = Promise.resolve(tool.run({}));
    });

    expect(
      await screen.findByText(
        "Deploy counter to devnet? It's free, paid by Kora."
      )
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Allow" })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Deny" }));
      await run;
    });
    expect(deploy).not.toHaveBeenCalled();
  });
});
