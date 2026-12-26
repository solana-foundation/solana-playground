import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import type { SetupStep, StepView, TodoStep } from "../model/steps";
import BaseSetupList from "./BaseSetupList";

const todo = (step: TodoStep): StepView => ({ step, done: false });
const done = (step: SetupStep, value: string): StepView => ({
  step,
  done: true,
  value,
});

const ONE_DONE: StepView[] = [
  todo("assistant"),
  done("github", "octocat"),
  todo("wallet"),
];

/** The steps that count as done */
const countedSteps = () =>
  document.querySelectorAll('[data-slot="setup-list-item"][data-status="done"]')
    .length;

const renderList = (steps: StepView[], folded = false) => {
  const onPick = vi.fn();
  const onDismiss = vi.fn();
  const onFold = vi.fn();
  render(
    <BaseSetupList
      steps={steps}
      onPick={onPick}
      onDismiss={onDismiss}
      folded={folded}
      onFold={onFold}
    />
  );
  return { onPick, onDismiss, onFold };
};

it("ticks the done steps under its title", () => {
  renderList(ONE_DONE);
  expect(countedSteps()).toBe(1);
});

it("shows a done step's value with no button, and a step to do as a button", () => {
  renderList(ONE_DONE);
  expect(screen.getByText("octocat")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: /Sign in with GitHub/ })
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Connect a wallet" })).toBeTruthy();
});

it("runs a step's action when it is clicked", async () => {
  const { onPick } = renderList(ONE_DONE);
  await userEvent.click(
    screen.getByRole("button", { name: "Connect the assistant" })
  );
  expect(onPick).toHaveBeenCalledWith("assistant");
});

it("dismisses itself from Dismiss in its menu", async () => {
  const { onDismiss } = renderList(ONE_DONE);
  await userEvent.click(
    screen.getByRole("button", { name: "More for Get set up" })
  );
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "Dismiss" })
  );
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

it("asks to fold from its title", async () => {
  const { onFold } = renderList(ONE_DONE);
  await userEvent.click(screen.getByRole("button", { name: /^Get set up/ }));
  expect(onFold).toHaveBeenCalledExactlyOnceWith(true);
});

it("shows only its title while folded, and asks to unfold from it", async () => {
  const { onFold } = renderList(ONE_DONE, true);
  const title = screen.getByRole("button", { name: /^Get set up/ });
  expect(title.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("button", { name: "Connect a wallet" })).toBeNull();
  await userEvent.click(title);
  expect(onFold).toHaveBeenCalledExactlyOnceWith(false);
});

it("says a step is done in words, not only with the tick", () => {
  renderList(ONE_DONE);
  const items = screen.getAllByRole("listitem");
  expect(items.map((item) => item.textContent)).toEqual([
    "Connect the assistant",
    "Sign in with GitHub, doneoctocat",
    "Connect a wallet",
  ]);
});

it("shows a wallet that could not be read as a warning with Try again", async () => {
  const { onPick } = renderList([
    todo("assistant"),
    done("github", "octocat"),
    { step: "wallet", done: false, problem: "unavailable" },
  ]);
  const wallet = screen.getAllByRole("listitem")[2];
  expect(wallet.getAttribute("data-status")).toBe("warn");
  expect(screen.queryByRole("button", { name: "Connect a wallet" })).toBeNull();

  await userEvent.click(
    screen.getByRole("button", { name: "Wallet unavailable, try again" })
  );
  expect(onPick).toHaveBeenCalledExactlyOnceWith("wallet");
});
