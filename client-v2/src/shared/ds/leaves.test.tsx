// The design system's small shared parts mount with their data-slot and do
// what callers rely on: StatusDot, Kbd, Empty, StageEmpty, InputGroup and
// BrandButtonIcon. Ported from the old kit's leaves
// (`app/shared-ui-leaves.test.tsx`), plus what each new part adds.
import { RiSearchLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Field } from "@solana/ui/field";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BrandButtonIcon } from "./brand-button-icon";
import { Empty, EmptyDescription, EmptyMedia, EmptyTitle } from "./empty";
import { InputGroup, InputGroupButton, InputGroupInput } from "./input-group";
import { Kbd, KbdGroup } from "./kbd";
import {
  StageEmpty,
  StageEmptyActions,
  StageEmptyProgress,
  StageEmptyTitle,
} from "./stage-empty";
import { StatusDot } from "./status-dot";

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // A React warning during render is a failure here, not noise
  consoleError = vi.spyOn(console, "error");
});

afterEach(() => {
  expect(consoleError).not.toHaveBeenCalled();
  consoleError.mockRestore();
});

const slot = (container: HTMLElement, name: string) =>
  container.querySelector(`[data-slot="${name}"]`);

describe("shared/ds leaves", () => {
  it("mounts each part with its data-slot", () => {
    const { container } = render(
      <div>
        <KbdGroup>
          <Kbd>⌘</Kbd>
          <Kbd>K</Kbd>
        </KbdGroup>
        <Empty>
          <EmptyMedia variant="icon">
            <RiSearchLine />
          </EmptyMedia>
          <EmptyTitle>Nothing</EmptyTitle>
          <EmptyDescription>Add one</EmptyDescription>
        </Empty>
        <StatusDot />
        <StageEmpty>
          <StageEmptyTitle>Build</StageEmptyTitle>
          <StageEmptyProgress />
          <StageEmptyActions>
            <Button>Build</Button>
          </StageEmptyActions>
        </StageEmpty>
        <InputGroup>
          <RiSearchLine aria-hidden />
          <InputGroupInput aria-label="Search" />
        </InputGroup>
        <BrandButtonIcon />
      </div>
    );

    for (const name of [
      "kbd",
      "kbd-group",
      "empty",
      "empty-icon",
      "empty-title",
      "empty-description",
      "status-dot",
      "stage-empty",
      "stage-empty-title",
      "stage-empty-progress",
      "stage-empty-actions",
      "input-group",
      "input-group-control",
      "brand-button-icon",
    ]) {
      expect(slot(container, name), name).not.toBeNull();
    }
  });

  it("hides a status dot from screen readers and names its state", () => {
    const { container } = render(<StatusDot variant="error" size="lg" />);
    const dot = slot(container, "status-dot");

    expect(dot?.getAttribute("aria-hidden")).toBe("true");
    expect(dot?.getAttribute("data-variant")).toBe("error");
    expect(dot?.getAttribute("data-size")).toBe("lg");
    expect(dot?.className).toContain("bg-content-danger");
  });

  it("lets a caller's colour replace a status dot's", () => {
    const { container } = render(<StatusDot className="bg-brand" />);

    const classes = slot(container, "status-dot")?.className.split(" ");
    expect(classes).toContain("bg-brand");
    expect(classes).not.toContain("bg-content-subtle");
  });

  it("titles a stage with a heading and hides its progress line", () => {
    const { container } = render(
      <StageEmpty>
        <StageEmptyTitle>Deploy your program</StageEmptyTitle>
        <StageEmptyProgress />
      </StageEmpty>
    );

    expect(
      screen.getByRole("heading", { name: "Deploy your program" })
    ).toBeTruthy();
    expect(
      slot(container, "stage-empty-progress")?.getAttribute("aria-hidden")
    ).toBe("true");
    expect(container.querySelector('[role="progressbar"]')).not.toBeNull();
  });

  it("types into the input of a group and presses its button", () => {
    const onChange = vi.fn();
    const onClick = vi.fn();
    render(
      <InputGroup variant="outlined" size="sm">
        <RiSearchLine aria-hidden />
        <InputGroupInput aria-label="Search" onChange={onChange} />
        <InputGroupButton
          aria-label="Clear"
          icon={<RiSearchLine />}
          onClick={onClick}
        />
      </InputGroup>
    );

    const group = screen.getByRole("group");
    expect(group.getAttribute("data-variant")).toBe("outlined");
    expect(group.getAttribute("data-control-size")).toBe("sm");
    fireEvent.change(screen.getByRole("textbox", { name: "Search" }), {
      target: { value: "token" },
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("takes the input of a group into the Field round it", () => {
    render(
      <Field.Root>
        <Field.Label>Search</Field.Label>
        <InputGroup>
          <InputGroupInput />
        </InputGroup>
      </Field.Root>
    );

    expect(screen.getByRole("textbox", { name: "Search" })).toBeTruthy();
  });

  it("hides the play ring from screen readers", () => {
    const { container } = render(
      <Button variant="primary" endIcon={<BrandButtonIcon />}>
        Build
      </Button>
    );

    expect(
      slot(container, "brand-button-icon")?.getAttribute("aria-hidden")
    ).toBe("true");
    expect(screen.getByRole("button", { name: "Build" })).toBeTruthy();
  });
});
