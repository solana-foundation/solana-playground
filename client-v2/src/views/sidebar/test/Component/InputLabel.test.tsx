// An input's label: its name in mono, its type quiet beside it, modifiers as tags.
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import InputLabel from "./InputLabel";

const tags = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('[data-slot="tag"]')).map(
    (t) => t.textContent
  );
const type = (container: HTMLElement) =>
  container.querySelector('[data-slot="input-type"]');

it("labels name the type, then mut and signer as tags", () => {
  const { container } = render(
    <InputLabel name="authority" type="publicKey" isMut isSigner />
  );
  expect(screen.getByText("authority").className).toContain("type-mono");
  expect(type(container)?.textContent).toBe("publicKey");
  expect(tags(container)).toEqual(["mut", "signer"]);
});

// A modifier is a fact about the account, not a warning
it("mut and signer take the neutral tag", () => {
  const { container } = render(
    <InputLabel name="authority" type="publicKey" isMut isSigner />
  );
  // The DS Badge's neutral tone draws its neutral fill
  const neutral = Array.from(
    container.querySelectorAll('[data-slot="tag"]')
  ).map((t) => t.className.includes("bg-neutral-subtle"));
  expect(neutral).toEqual([true, true]);
});

it("a plain input carries its type alone", () => {
  const { container } = render(<InputLabel name="amount" type="u64" />);
  expect(type(container)?.textContent).toBe("u64");
  expect(tags(container)).toEqual([]);
});

// A seed still being picked has no type yet (`FromSeed`)
it("an empty type draws nothing for it", () => {
  const { container } = render(<InputLabel name="seed(1)" type="" />);
  expect(type(container)).toBeNull();
});
