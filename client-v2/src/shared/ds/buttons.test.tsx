// The design system's AsyncButton and CopyButton: how each waits for its
// work, what it says meanwhile, and that a failure goes to onError instead of
// being lost. Ported from the old kit's (`app/shared-ui-buttons.test.tsx`):
// the DS button stays focusable while busy, so "busy" is aria-disabled and
// data-loading here, not the disabled attribute.
import { Tooltip } from "@solana/ui/tooltip";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AsyncButton } from "./async-button";
import { CopyButton } from "./copy-button";

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  consoleError = vi.spyOn(console, "error");
});

afterEach(() => {
  try {
    expect(consoleError).not.toHaveBeenCalled();
  } finally {
    consoleError.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

/** A promise and the function that settles it */
const deferred = () => {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

const isBusy = (button: HTMLElement) =>
  button.getAttribute("aria-busy") === "true" &&
  button.hasAttribute("data-loading") &&
  button.getAttribute("aria-disabled") === "true";

describe("shared/ds AsyncButton", () => {
  it("is busy until its promise settles, and stays focusable", async () => {
    const work = deferred();
    render(<AsyncButton onClick={() => work.promise}>Build</AsyncButton>);
    const button = screen.getByRole("button", { name: /build/i });

    fireEvent.click(button);
    expect(isBusy(button)).toBe(true);
    expect((button as HTMLButtonElement).disabled).toBe(false);

    await act(async () => work.resolve());
    expect(button.hasAttribute("aria-busy")).toBe(false);
    expect(button.hasAttribute("data-loading")).toBe(false);
    expect(button.hasAttribute("aria-disabled")).toBe(false);
  });

  it("ignores a second press while it waits", async () => {
    const work = deferred();
    const onClick = vi.fn(() => work.promise);
    render(<AsyncButton onClick={onClick}>Build</AsyncButton>);
    const button = screen.getByRole("button", { name: /build/i });

    fireEvent.click(button);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);

    await act(async () => work.resolve());
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(2);
    await act(async () => {});
  });

  it("says its loadingText while it waits", async () => {
    const work = deferred();
    render(
      <AsyncButton onClick={() => work.promise} loadingText="Sending...">
        Send
      </AsyncButton>
    );

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(isBusy(screen.getByRole("button"))).toBe(true);
    // Exactly the label it shows: the spinner adds nothing to the name
    expect(screen.getByRole("button", { name: "Sending..." })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Send$/ })).toBeNull();

    await act(async () => work.resolve());
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
  });

  // HOO-2795: swapping the label resized the button, so the row beside it
  // moved while it waited
  it("keeps both labels in one cell and hides the one not shown", async () => {
    const work = deferred();
    render(
      <AsyncButton onClick={() => work.promise} loadingText="Sending...">
        Send
      </AsyncButton>
    );
    const layerOf = (text: string) => {
      const layer = screen.getByText(text, { exact: true }).parentElement;
      const cell = layer?.parentElement;
      if (!layer || !cell) throw new Error(`"${text}" has no cell around it`);
      return { layer, cell };
    };

    const idle = layerOf("Send");
    const busy = layerOf("Sending...");
    expect(idle.cell).toBe(busy.cell);
    expect(idle.cell.getAttribute("data-slot")).toBe("async-button-label");
    expect(idle.cell.classList).toContain("inline-grid");
    for (const { layer } of [idle, busy]) {
      expect(layer.classList).toContain("col-start-1");
      expect(layer.classList).toContain("row-start-1");
    }
    expect(idle.layer.hasAttribute("aria-hidden")).toBe(false);
    expect(busy.layer.getAttribute("aria-hidden")).toBe("true");
    expect(busy.layer.classList).toContain("invisible");
    // Hidden, the spinner stands still
    const stillSpinner = busy.layer.querySelector("svg");
    expect(stillSpinner?.getAttribute("class") ?? "").not.toMatch(/animate/);

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(idle.layer.getAttribute("aria-hidden")).toBe("true");
    expect(idle.layer.classList).toContain("invisible");
    expect(busy.layer.hasAttribute("aria-hidden")).toBe(false);
    expect(busy.layer.classList).not.toContain("invisible");
    expect(busy.layer.querySelector("svg")?.getAttribute("class")).toMatch(
      /animate-\[ds-spin/
    );
    // One spinner only: the DS button adds none of its own beside the cell
    expect(screen.getByRole("button").querySelectorAll("svg")).toHaveLength(1);

    await act(async () => work.resolve());
    expect(idle.layer.hasAttribute("aria-hidden")).toBe(false);
    expect(busy.layer.getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps its own wait when loading is false", async () => {
    const work = deferred();
    render(
      <AsyncButton loading={false} onClick={() => work.promise}>
        Build
      </AsyncButton>
    );
    const button = screen.getByRole("button", { name: /build/i });

    fireEvent.click(button);
    expect(isBusy(button)).toBe(true);

    await act(async () => work.resolve());
    expect(button.hasAttribute("aria-busy")).toBe(false);
  });

  it("is busy while loading, before any click", () => {
    render(<AsyncButton loading>Build</AsyncButton>);

    expect(isBusy(screen.getByRole("button", { name: /build/i }))).toBe(true);
  });

  it("lets disabled win over its wait, as the DS button does", () => {
    render(
      <AsyncButton loading disabled>
        Build
      </AsyncButton>
    );
    const button = screen.getByRole("button", { name: /build/i });

    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.hasAttribute("data-loading")).toBe(false);
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("cannot have its busy state overridden by a caller", async () => {
    const work = deferred();
    render(
      <AsyncButton
        aria-busy={false}
        data-loading={false}
        onClick={() => work.promise}
      >
        Build
      </AsyncButton>
    );
    const button = screen.getByRole("button", { name: /build/i });

    fireEvent.click(button);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.hasAttribute("data-loading")).toBe(true);

    await act(async () => work.resolve());
  });

  it("hands a rejection to onError and is ready again", async () => {
    const failure = new Error("build server down");
    const onError = vi.fn();
    render(
      <AsyncButton onClick={() => Promise.reject(failure)} onError={onError}>
        Build
      </AsyncButton>
    );
    const button = screen.getByRole("button", { name: /build/i });

    await act(async () => fireEvent.click(button));
    expect(onError).toHaveBeenCalledWith(failure);
    expect(button.hasAttribute("aria-busy")).toBe(false);
  });

  it("hands a synchronous throw to onError", async () => {
    const failure = new Error("no workspace");
    const onError = vi.fn();
    render(
      <AsyncButton
        onClick={() => {
          throw failure;
        }}
        onError={onError}
      >
        Build
      </AsyncButton>
    );

    await act(async () => fireEvent.click(screen.getByRole("button")));
    expect(onError).toHaveBeenCalledWith(failure);
    expect(screen.getByRole("button").hasAttribute("aria-busy")).toBe(false);
  });

  it("waits for a thenable that is not a native Promise", async () => {
    let resolve: () => void = () => {};
    const thenable = {
      then: (done: () => void) => {
        resolve = done;
      },
    };
    render(<AsyncButton onClick={() => thenable}>Build</AsyncButton>);
    const button = screen.getByRole("button", { name: /build/i });

    await act(async () => fireEvent.click(button));
    expect(isBusy(button)).toBe(true);

    await act(async () => resolve());
    expect(button.hasAttribute("aria-busy")).toBe(false);
  });
});

describe("shared/ds CopyButton", () => {
  const renderCopy = () => {
    const onError = vi.fn();
    const onCopied = vi.fn();
    render(
      <Tooltip.Provider>
        <CopyButton
          value="https://beta.solpg.io/abc"
          onError={onError}
          onCopied={onCopied}
        />
      </Tooltip.Provider>
    );
    return {
      onError,
      onCopied,
      button: screen.getByRole("button", { name: "Copy" }),
    };
  };

  /** What the live region says to a screen reader */
  const announced = () =>
    document.querySelector('[aria-live="polite"]')?.textContent ?? "";

  it("writes its value, shows the check, says Copied, and tells onCopied", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { button, onCopied } = renderCopy();

    expect(announced()).toBe("");
    await act(async () => fireEvent.click(button));
    expect(writeText).toHaveBeenCalledWith("https://beta.solpg.io/abc");
    expect(announced()).toBe("Copied");
    // The name stays the label; the live region says it worked
    expect(button.getAttribute("aria-label")).toBe("Copy");
    expect(button.querySelector("svg")?.getAttribute("class")).toContain(
      "text-success"
    );
    expect(onCopied).toHaveBeenCalledTimes(1);
  });

  it("does not say Copied when the clipboard refuses, and reports it", async () => {
    const refusal = new DOMException("denied", "NotAllowedError");
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn().mockRejectedValue(refusal) },
    });
    const { button, onError, onCopied } = renderCopy();

    await act(async () => fireEvent.click(button));
    expect(onError).toHaveBeenCalledWith(refusal);
    expect(announced()).toBe("");
    expect(onCopied).not.toHaveBeenCalled();
  });

  it("reports a browser with no clipboard", async () => {
    vi.stubGlobal("navigator", {});
    const { button, onError } = renderCopy();

    await act(async () => fireEvent.click(button));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(announced()).toBe("");
  });

  it("keeps Copied for the full window after a second press", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    const { button } = renderCopy();

    await act(async () => fireEvent.click(button));
    await act(async () => vi.advanceTimersByTime(1000));
    await act(async () => fireEvent.click(button));
    await act(async () => vi.advanceTimersByTime(1000));
    expect(announced()).toBe("Copied");
    await act(async () => vi.advanceTimersByTime(600));
    expect(announced()).toBe("");
  });
});
