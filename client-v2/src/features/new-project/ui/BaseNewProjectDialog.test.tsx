import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { BaseNewProjectDialogProps } from "./BaseNewProjectDialog";
import BaseNewProjectDialog from "./BaseNewProjectDialog";

// Radix Select calls these while opening; jsdom implements none of them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

const STARTS: BaseNewProjectDialogProps["starts"] = [
  { name: "Anchor", description: "a", icon: undefined },
  { name: "Native", description: "n", icon: undefined },
  { name: "TypeScript client", description: "t", icon: undefined },
];

const draw = (
  over: Pick<Partial<BaseNewProjectDialogProps>, "start" | "versions">
) => {
  const on = {
    onStart: vi.fn(),
    onVersion: vi.fn(),
    onCreate: vi.fn(),
    onFollowTutorial: vi.fn(),
  };
  const versions = over.versions ?? [];
  render(
    <BaseNewProjectDialog
      open
      onOpenChange={() => {}}
      starts={STARTS}
      start={over.start ?? "Anchor"}
      onStart={on.onStart}
      versions={versions}
      version={versions[0]}
      onVersion={on.onVersion}
      name=""
      onName={() => {}}
      placeholder="anchor-project"
      creation={{ state: "idle" }}
      onCreate={on.onCreate}
      onFollowTutorial={on.onFollowTutorial}
    />
  );
  return on;
};

const versionSelect = () => screen.queryByRole("combobox", { name: "Version" });

describe("client-v2-layout: The three starts", () => {
  it("lists the starts in order, the first checked, and names Create after it", () => {
    draw({ versions: ["1.1.2"] });

    const group = screen.getByRole("radiogroup", { name: "Start" });
    const starts = ["Anchor", "Native", "TypeScript client"];
    expect(within(group).getAllByRole("radio")).toEqual(
      starts.map((name) => within(group).getByRole("radio", { name }))
    );
    expect(
      screen.getByRole("radio", { name: "Anchor" }).getAttribute("aria-checked")
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: "Create Anchor project" })
    ).toBeTruthy();
  });
});

describe("client-v2-layout: Anchor's one version", () => {
  it("says the one version as text, with no select", () => {
    draw({ versions: ["1.1.2"] });

    expect(screen.getByText("Anchor 1.1.2")).toBeTruthy();
    expect(versionSelect()).toBeNull();
  });
});

describe("client-v2-layout: A start with no version", () => {
  it("shows no version", () => {
    draw({ start: "TypeScript client" });

    expect(screen.queryByText(/\d+\.\d+\.\d+/)).toBeNull();
    expect(versionSelect()).toBeNull();
    expect(
      screen.getByRole("button", { name: "Create TypeScript client project" })
    ).toBeTruthy();
  });
});

it("offers two versions in a select and reports the one picked", async () => {
  const user = userEvent.setup();
  const on = draw({ start: "Native", versions: ["1.1.2", "1.0.0"] });

  await user.click(screen.getByRole("combobox", { name: "Version" }));
  const options = await screen.findAllByRole("option");
  expect(options.map((o) => o.textContent)).toEqual(["1.1.2", "1.0.0"]);
  await user.click(options[1]);
  expect(on.onVersion).toHaveBeenCalledWith("1.0.0");
});

it("offers Follow a tutorial outside the list, beside the name and Create", () => {
  const on = draw({});

  const tutorial = screen.getByRole("button", { name: /^Follow a tutorial/ });
  expect(
    screen.getByRole("radiogroup", { name: "Start" }).contains(tutorial)
  ).toBe(false);
  fireEvent.click(tutorial);
  expect(on.onFollowTutorial).toHaveBeenCalledTimes(1);
  expect(on.onCreate).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Project name")).toBeTruthy();
});
