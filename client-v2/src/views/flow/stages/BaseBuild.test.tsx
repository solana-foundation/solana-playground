// The Build stage drawn from props: which surface says what, which action
// is the brand one, and that the action row closes every surface.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { requireFor } from "../../../test-utils/require-for";
import type { BaseBuildProps, BuildSurfaceView } from "./BaseBuild";
import BaseBuild from "./BaseBuild";
import type { DiagnosticView } from "./build-view";

/** A type error whose Explain and Fix send `explain <name>` and `fix <name>` */
const typeError = (name: string, label: string | null): DiagnosticView => ({
  code: "E0308",
  title: "Wrong type",
  explanation: "The value is a different type.",
  label,
  file: "src/lib.rs",
  lines: [
    { num: 4, text: "fn f() {", failing: false },
    { num: 5, text: '    let x: u32 = "no";', failing: true },
    { num: 6, text: "}", failing: false },
  ],
  excerpt: "",
  prompts: { explain: `explain ${name}`, fix: `fix ${name}` },
});

const RAW = "error[E0308]: mismatched types\nwarning: unused";

/** The failed surface with its errors, counted */
const failed = (diagnostics: DiagnosticView[]): BuildSurfaceView => ({
  kind: "failed",
  diagnostics,
  errorCount: diagnostics.length,
  raw: RAW,
});

/** Every prop, named; each test passes the surface it is about */
const props = (
  surface: BuildSurfaceView,
  building = false,
  slow = false,
  elapsedMs?: number,
  offline = false
): BaseBuildProps => ({
  surface,
  building,
  slow,
  elapsedMs,
  offline,
  host: "api.solpg.io",
  serverUrl: "https://api.solpg.io",
  ms: 2900,
  onBuild: vi.fn(() => Promise.resolve()),
  onContinue: vi.fn(),
  hasIdl: false,
  sourceChanged: false,
  onAsk: vi.fn(),
  onOpenFile: vi.fn(),
  onShowLog: vi.fn(),
  onSignIn: vi.fn(),
  onStop: vi.fn(),
  idlActions: null,
  idlGuide: <button aria-label={GUIDE}>{GUIDE}</button>,
});

const GUIDE = "Build the IDL locally";

const brandButtons = (container: HTMLElement) =>
  container.querySelectorAll('[data-slot="brand-button"]');

/** The action row is the stage's last element, so a phone can pin it */
const lastIsActions = (container: HTMLElement) =>
  container
    .querySelector('[data-slot="stage-empty"]')
    ?.lastElementChild?.getAttribute("data-slot");

/** The props with the build's downloads in their slot */
const withDownloads = (surface: BuildSurfaceView): BaseBuildProps => {
  const p = props(surface);
  p.idlActions = <button type="button">Download .so</button>;
  return p;
};

describe("BaseBuild", () => {
  it.each<BuildSurfaceView>([
    failed([]),
    { kind: "restored", failed: false },
    // eslint-disable-next-line unicorn/no-null -- `BuildSurfaceView`'s `unreached.failure` is `BuildFailure | null`
    { kind: "unreached", failure: null },
    { kind: "empty" },
  ])("offers no downloads on the $kind surface", (surface) => {
    render(<BaseBuild {...withDownloads(surface)} />);

    expect(screen.queryByRole("button", { name: "Download .so" })).toBeNull();
  });

  it("offers the downloads and the IDL guide after a successful build", () => {
    render(<BaseBuild {...withDownloads({ kind: "succeeded" })} />);

    expect(screen.getByRole("button", { name: "Download .so" })).toBeTruthy();
    expect(screen.getByRole("button", { name: GUIDE })).toBeTruthy();
  });

  /** The prototype's empty stage: no icon tile, the brand pill to press */
  it("offers a first build as the brand pill", async () => {
    const p = props({ kind: "empty" });
    const { container } = render(<BaseBuild {...p} />);

    expect(
      screen.getByRole("heading", { name: "Nothing built yet" })
    ).toBeTruthy();
    // Spec 08 EMPTY-02
    expect(
      screen.getByText(
        "Build compiles your program on the server. Only the source leaves your browser."
      )
    ).toBeTruthy();
    // Async: Build is an AsyncButton, which settles once `onBuild` resolves
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Build" }));
    });
    expect(p.onBuild).toHaveBeenCalled();
    expect(brandButtons(container)).toHaveLength(1);
    expect(
      container.querySelector('[data-slot="stage-empty-media"]')
    ).toBeNull();
    expect(lastIsActions(container)).toBe("stage-empty-actions");
  });

  it("says a first build runs on the build server, with a bar in place of the button", () => {
    const { container } = render(
      <BaseBuild {...props({ kind: "empty" }, true)} />
    );

    expect(screen.getByRole("heading", { name: "Building…" })).toBeTruthy();
    expect(screen.getByText(/^Compiling on the build server\./)).toBeTruthy();
    expect(screen.queryByText(/api\.solpg\.io/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Building/ })).toBeNull();
    // HOO-2795: the first Build pill drops its play mark when busy, which is
    // safe only because it is not drawn at all while the build runs
    expect(brandButtons(container)).toHaveLength(0);
    expect(
      container.querySelector('[data-slot="stage-empty-progress"]')
    ).not.toBeNull();
  });

  // HOO-2648: a hung server must not leave an endless bar with no way out
  it("offers Stop and the full log while a first build runs", () => {
    const p = props({ kind: "empty" }, true);
    const { container } = render(<BaseBuild {...p} />);

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(p.onStop).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Show full log" }));
    expect(p.onShowLog).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /^Build/ })).toBeNull();
    expect(brandButtons(container)).toHaveLength(0);
    expect(lastIsActions(container)).toBe("stage-empty-actions");
  });

  // The region is in place before the run, so the change is announced
  it("announces a first build through a polite region already on screen", () => {
    const p = props({ kind: "empty" });
    const { rerender } = render(<BaseBuild {...p} />);
    const region = screen.getByRole("status");
    expect(region.textContent).toMatch(/^Build compiles your program/);

    rerender(<BaseBuild {...p} building />);

    expect(screen.getByRole("status")).toBe(region);
    expect(region.textContent).toMatch(/^Compiling on the build server\./);
  });

  describe("keeps focus in the stage", () => {
    it("moves it from Build to Stop when the run starts, to the title when it ends", () => {
      const p = props({ kind: "empty" });
      const { rerender } = render(<BaseBuild {...p} />);
      screen.getByRole("button", { name: /^Build/ }).focus();

      rerender(<BaseBuild {...p} building />);
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Stop" })
      );

      rerender(<BaseBuild {...p} surface={{ kind: "succeeded" }} />);
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Build succeeded" })
      );
    });

    it("puts it back on the title after a stop", () => {
      const p = props({ kind: "empty" }, true);
      const { rerender } = render(<BaseBuild {...p} />);
      screen.getByRole("button", { name: "Stop" }).focus();

      rerender(<BaseBuild {...p} building={false} />);

      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Nothing built yet" })
      );
    });

    // A press on the page, on nothing focusable, lets go of the stage too
    it("leaves focus alone after a press outside the stage", () => {
      const p = props({ kind: "empty" }, true);
      const { rerender } = render(<BaseBuild {...p} />);
      const stop = screen.getByRole("button", { name: "Stop" });
      stop.focus();
      fireEvent.pointerDown(document.body);
      stop.blur();

      rerender(
        <BaseBuild {...p} building={false} surface={{ kind: "succeeded" }} />
      );

      expect(document.activeElement).toBe(document.body);
    });

    it("lands on the title when a rebuild from a failed build succeeds", () => {
      const p = props(failed([typeError("a", "expected u32")]));
      const { rerender } = render(<BaseBuild {...p} />);
      screen.getByRole("button", { name: "Try again" }).focus();

      rerender(<BaseBuild {...p} surface={{ kind: "succeeded" }} />);

      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Build succeeded" })
      );
    });

    // A finished build never pulls anyone out of their typing
    it("leaves focus that is outside the stage alone", () => {
      const p = props({ kind: "empty" }, true);
      const { rerender } = render(
        <>
          <input aria-label="editor" />
          <BaseBuild {...p} />
        </>
      );
      screen.getByRole("button", { name: "Stop" }).focus();
      screen.getByRole("textbox", { name: "editor" }).focus();

      rerender(
        <>
          <input aria-label="editor" />
          <BaseBuild {...p} building={false} surface={{ kind: "succeeded" }} />
        </>
      );

      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "editor" })
      );
    });
  });

  it.each([
    [59_999, false],
    [60_000, true],
  ])("at %i ms the slow line shows: %s", (elapsedMs, shown) => {
    render(<BaseBuild {...props({ kind: "empty" }, true, false, elapsedMs)} />);

    expect(
      screen.queryByText(/First builds take longer\. This one is running\./) !==
        null
    ).toBe(shown);
  });

  it("counts the seconds of a first build, under a minute without the slow line", () => {
    render(<BaseBuild {...props({ kind: "empty" }, true, false, 12_400)} />);

    expect(screen.getByText("12 s")).toBeTruthy();
    expect(screen.getByText(/^Compiling on the build server\./)).toBeTruthy();
    expect(
      screen.queryByText(/First builds take longer\. This one is running\./)
    ).toBeNull();
  });

  it("adds that a first build past a minute is still running", () => {
    render(<BaseBuild {...props({ kind: "empty" }, true, false, 61_000)} />);

    expect(screen.getByRole("heading", { name: "Building…" })).toBeTruthy();
    expect(screen.getByText("61 s")).toBeTruthy();
    expect(screen.getByText(/^Compiling on the build server\./)).toBeTruthy();
    expect(
      screen.getByText(/First builds take longer\. This one is running\./)
    ).toBeTruthy();
  });

  it("gives a slow first build Spec 06's line only, never Spec 08's too", () => {
    render(<BaseBuild {...props({ kind: "empty" }, true, true, 61_000)} />);

    expect(
      screen.getByText(/First builds take longer\. This one is running\./)
    ).toBeTruthy();
    expect(screen.queryByText(/taking longer than usual/)).toBeNull();
  });

  it("offers Deploy as the one brand button after a build", () => {
    const p = props({ kind: "succeeded" });
    const { container } = render(<BaseBuild {...p} />);

    expect(
      screen.getByRole("heading", { name: "Build succeeded" })
    ).toBeTruthy();
    expect(screen.getByText("Built in 2.9 s")).toBeTruthy();
    // Only a build that never ran announces itself
    expect(screen.queryByRole("alert")).toBeNull();
    expect(brandButtons(container)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Continue to Deploy" }));
    expect(p.onContinue).toHaveBeenCalled();
    // A project action, in Settings and the explorer, not a build result
    expect(screen.queryByRole("button", { name: "Export project" })).toBeNull();
    expect(lastIsActions(container)).toBe("stage-empty-actions");
  });

  // A new build without the assistant or a command, while the code is unchanged
  it("offers Build again as the outlined pill beside Deploy", () => {
    const p = props({ kind: "succeeded" });
    render(<BaseBuild {...p} />);

    const again = screen.getByRole("button", { name: "Build again" });
    expect(again.getAttribute("data-variant")).toBe("outline");
    fireEvent.click(again);
    expect(p.onBuild).toHaveBeenCalled();
  });

  // The screen has one brand action, and it steers away from an old build
  describe("once the code changed after the build", () => {
    const changed = () => {
      const p = props({ kind: "succeeded" });
      p.sourceChanged = true;
      return p;
    };

    it("leads with Build again as the brand pill", () => {
      const p = changed();
      const { container } = render(<BaseBuild {...p} />);

      const again = screen.getByRole("button", { name: "Build again" });
      expect(again.getAttribute("data-slot")).toBe("brand-button");
      expect(
        container.querySelectorAll('[data-slot="brand-button"]').length
      ).toBe(1);
      fireEvent.click(again);
      return vi.waitFor(() => expect(p.onBuild).toHaveBeenCalled());
    });

    it("steps Continue to Deploy down, still working", () => {
      const p = changed();
      render(<BaseBuild {...p} />);

      const go = screen.getByRole("button", { name: "Continue to Deploy" });
      expect(go.getAttribute("data-variant")).toBe("outline");
      fireEvent.click(go);
      expect(p.onContinue).toHaveBeenCalled();
    });

    it("shows the rebuild running on the brand pill", () => {
      const p = changed();
      p.building = true;
      render(<BaseBuild {...p} />);

      const busy = screen.getByRole("button", { name: "Building…" });
      expect(busy.getAttribute("data-slot")).toBe("brand-button");
      expect((busy as HTMLButtonElement).disabled).toBe(true);
    });

    // HOO-2795: the pill swapped "Build again" for the wider "Building…", so
    // the centred row moved sideways while the rebuild ran
    it("keeps both of the pill's labels in one cell, busy or not", () => {
      const p = changed();
      const { rerender } = render(<BaseBuild {...p} />);
      const idle = screen.getByText("Build again", { exact: true });
      const busy = screen.getByText("Building…", { exact: true });
      expect(idle.parentElement).toBe(busy.parentElement);
      expect(idle.parentElement?.classList).toContain("inline-grid");
      expect(busy.getAttribute("aria-hidden")).toBe("true");
      expect(busy.classList).toContain("invisible");

      const running = changed();
      running.building = true;
      rerender(<BaseBuild {...running} />);
      expect(idle.getAttribute("aria-hidden")).toBe("true");
      expect(idle.classList).toContain("invisible");
      expect(busy.hasAttribute("aria-hidden")).toBe(false);
      expect(busy.classList).not.toContain("invisible");
    });

    it("waits offline, as every Build action does", () => {
      const p = changed();
      p.offline = true;
      render(<BaseBuild {...p} />);

      const again = screen.getByRole("button", { name: "Build again" });
      expect((again as HTMLButtonElement).disabled).toBe(true);
    });
  });

  // Scenario "A successful build" (client-v2-idl-build-guide), with and without an IDL held, and after an edit
  it.each([
    {
      when: "an IDL held",
      hasIdl: true,
      sourceChanged: false,
      line: "The program is ready to deploy. The Playground's stable build server produces no IDL, so Interact keeps the IDL it already holds.",
    },
    {
      when: "no IDL held",
      hasIdl: false,
      sourceChanged: false,
      line: "The program is ready to deploy. The Playground's stable build server produces no IDL: build it locally and upload it to call the program from Interact.",
    },
    {
      when: "the code changed",
      hasIdl: false,
      sourceChanged: true,
      line: "Your code changed after the last build. Build again before you deploy. The Playground's stable build server produces no IDL: build it locally and upload it to call the program from Interact.",
    },
  ])(
    "says the build produces no IDL ($when)",
    ({ hasIdl, sourceChanged, line }) => {
      const p = props({ kind: "succeeded" });
      p.hasIdl = hasIdl;
      p.sourceChanged = sourceChanged;
      render(<BaseBuild {...p} />);

      expect(screen.getByText(line)).toBeTruthy();
    }
  );

  // Scenario "Download without an IDL" (client-v2-idl-build-guide)
  // The guide keeps one place in the tree, so its dialog survives an IDL
  // loading from inside it; CSS order moves it
  it.each([
    [false, "order-first"],
    [true, "order-last"],
  ])(
    "puts the IDL guide first in the downloads row only without an IDL (%s)",
    (hasIdl, order) => {
      const p = withDownloads({ kind: "succeeded" });
      p.hasIdl = hasIdl;
      render(<BaseBuild {...p} />);

      const row = requireFor("the downloads row")(
        screen.getByRole("button", { name: "Download .so" }).parentElement
      );
      const guide = requireFor("the guide's slot")(
        Array.from(row.children).find((child) => child.textContent === GUIDE)
      );
      expect(guide.className).toBe(order);
    }
  );

  it("says a build that never reached the compiler did not start (BUILD-04)", async () => {
    const p = props({
      kind: "unreached",
      failure: { kind: "no-answer", message: "Failed to fetch" },
    });
    render(<BaseBuild {...p} />);

    expect(
      screen.getByRole("heading", { name: "Build did not start" })
    ).toBeTruthy();
    expect(
      screen.getByText(
        "The Playground server did not answer. Your code is unchanged."
      )
    ).toBeTruthy();
    // The server and the raw error wait behind Show details
    expect(screen.queryByText(/api\.solpg\.io/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(
      screen.getByText(/Build server: https:\/\/api\.solpg\.io/)
    ).toBeTruthy();
    expect(screen.getByText(/Failed to fetch/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(p.onBuild).toHaveBeenCalled();
  });

  // A server that replied with an error, or any other failure: not BUILD-04
  it("says it could not build when the server did answer (ANY-00)", () => {
    const p = props({
      kind: "unreached",
      failure: { kind: "other", message: "Server request failed: boom" },
    });
    const { container } = render(<BaseBuild {...p} />);

    expect(
      screen.getByRole("heading", { name: "Could not build" })
    ).toBeTruthy();
    // Spec 08 ANY-00: what happened, then where the details are
    expect(screen.getByText("The full log has the details.")).toBeTruthy();
    expect(screen.queryByText(/did not answer/)).toBeNull();
    // The whole output is in the terminal: Spec 08 ANY-00's secondary
    expect(screen.queryByRole("button", { name: "Show details" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show full log" }));
    expect(p.onShowLog).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(lastIsActions(container)).toBe("stage-empty-actions");
  });

  /** The red icon says it failed; the reason reads as any other description */
  it.each([
    ["ANY-00", { kind: "other", message: "boom" }],
    ["BUILD-04", { kind: "no-answer", message: "Failed to fetch" }],
  ] as const)(
    "gives a build that never ran (%s) its reason as the description, with no duration",
    (_, failure) => {
      const { container } = render(
        <BaseBuild {...props({ kind: "unreached", failure })} />
      );

      expect(container.querySelector('[data-slot="callout"]')).toBeNull();
      expect(
        container.querySelector('[data-slot="stage-empty-description"]')
      ).toBeTruthy();
      expect(
        container.querySelector('[data-slot="stage-empty-meta"]')
      ).toBeNull();
      expect(screen.queryByText(/2\.9 s/)).toBeNull();
    }
  );

  // Spec 08: the reason was an error callout's, announced as an alert; out
  // of the callout it is still announced, with the description's look
  it.each([
    ["ANY-00", { kind: "other", message: "boom" }],
    ["BUILD-04", { kind: "no-answer", message: "Failed to fetch" }],
  ] as const)(
    "announces the reason of a build that never ran (%s)",
    (_, failure) => {
      render(<BaseBuild {...props({ kind: "unreached", failure })} />);

      const alert = screen.getByRole("alert");
      expect(alert.getAttribute("data-slot")).toBe("stage-empty-description");
      expect(alert.textContent).toMatch(
        /did not answer|full log has the details/
      );
    }
  );

  /** Try again is the surface's main action, the same pill as Continue to Deploy */
  it("offers Try again as the brand pill, the full log a link under it", async () => {
    const p = props({
      kind: "unreached",
      failure: { kind: "other", message: "boom" },
    });
    const { container } = render(<BaseBuild {...p} />);

    const brand = brandButtons(container);
    expect(brand).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Try again" })).toBe(brand[0]);
    expect(brand[0].getAttribute("data-variant")).toBe("ring");
    expect(brand[0].getAttribute("data-size")).toBe("default");
    expect(
      screen
        .getByRole("button", { name: "Show full log" })
        .getAttribute("data-variant")
    ).toBe("link");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(p.onBuild).toHaveBeenCalled();
  });

  it("keeps BUILD-04 on its details, with no full log", () => {
    render(
      <BaseBuild
        {...props({
          kind: "unreached",
          failure: { kind: "no-answer", message: "Failed to fetch" },
        })}
      />
    );
    expect(
      screen.getByRole("heading", { name: "Build did not start" })
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show full log" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(
      screen.getByText(/Build server: https:\/\/api\.solpg\.io/)
    ).toBeTruthy();
  });

  // Spec 08 ERR-23: offline, Build waits; the line over the stage says why
  it.each([
    ["the first build", { kind: "empty" }, "Build"],
    [
      "a failed one",
      { kind: "unreached", failure: { kind: "other", message: "x" } },
      "Try again",
    ],
    ["a compiler failure", "failed", "Try again"],
    ["one from before the reload", { kind: "restored", failed: true }, "Build"],
  ] as const)("disables Build offline, on %s", (_, surface, label) => {
    const view =
      surface === "failed"
        ? failed([typeError("a", null)])
        : (surface as BuildSurfaceView);
    render(<BaseBuild {...props(view, false, false, undefined, true)} />);
    expect(
      (screen.getByRole("button", { name: label }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
  });

  it("says a failed build happened before the reload", () => {
    const { container } = render(
      <BaseBuild {...props({ kind: "restored", failed: true })} />
    );

    expect(
      screen.getByRole("heading", { name: "Last build failed" })
    ).toBeTruthy();
    expect(brandButtons(container)).toHaveLength(0);
  });

  it("offers Deploy over a build from before the reload", () => {
    render(<BaseBuild {...props({ kind: "restored", failed: false })} />);

    expect(screen.getByRole("heading", { name: "Built earlier" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Continue to Deploy" })
    ).toBeTruthy();
  });

  it("marks the faulty line of a failed build", async () => {
    const p = props(failed([typeError("it", "expected u32")]));
    const { container } = render(<BaseBuild {...p} />);

    expect(screen.getByRole("heading", { name: "Build failed" })).toBeTruthy();
    expect(screen.getByText("1 error · 2.9 s · api.solpg.io")).toBeTruthy();
    expect(container.querySelectorAll('[data-slot="diagnostic"]')).toHaveLength(
      1
    );
    expect(
      container.querySelector('[data-slot="diagnostic-code"]')?.textContent
    ).toBe("E0308");
    const fault = container.querySelector("[data-fault]");
    expect(fault?.textContent).toContain("let x");
    expect(fault?.textContent).toContain("expected u32");

    fireEvent.click(screen.getByRole("button", { name: "Explain" }));
    expect(p.onAsk).toHaveBeenCalledWith("explain it");
    fireEvent.click(screen.getByRole("button", { name: "Fix" }));
    expect(p.onAsk).toHaveBeenCalledWith("fix it");
    fireEvent.click(screen.getByRole("button", { name: "Open in editor" }));
    expect(p.onOpenFile).toHaveBeenCalledWith("src/lib.rs");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(p.onBuild).toHaveBeenCalled();
    expect(lastIsActions(container)).toBe("stage-empty-actions");
  });

  /** rustc prints no text after the carets for some errors */
  it("marks the faulty line when rustc gave it no label", () => {
    const { container } = render(
      <BaseBuild {...props(failed([typeError("it", null)]))} />
    );

    const fault = container.querySelector("[data-fault]");
    expect(fault?.textContent).toContain("let x");
    expect(fault?.textContent).toContain("Wrong type");
  });

  it("gives every error the same outline Explain and Fix", () => {
    const { container } = render(
      <BaseBuild
        {...props(failed([typeError("first", "a"), typeError("second", "b")]))}
      />
    );

    // Slava, 3 Nov: no card's Explain stands out; each reads the same
    const cards = container.querySelectorAll('[data-slot="diagnostic"]');
    expect(cards).toHaveLength(2);
    cards.forEach((card) => {
      expect(brandButtons(card as HTMLElement)).toHaveLength(0);
    });
    const explains = screen.getAllByRole("button", { name: "Explain" });
    const fixes = screen.getAllByRole("button", { name: "Fix" });
    expect(explains).toHaveLength(2);
    expect(fixes).toHaveLength(2);
    expect(explains[0].className).toBe(explains[1].className);
    expect(explains[0].className).toBe(fixes[0].className);
  });

  it("shows rustc's excerpt when the source cannot be read", () => {
    const view: DiagnosticView = {
      code: "E0308",
      title: "Wrong type",
      explanation: "",
      label: null,
      file: null,
      lines: null,
      excerpt: "5 | let x: u32 = 1;",
      prompts: { explain: "explain", fix: "fix" },
    };
    const { container } = render(<BaseBuild {...props(failed([view]))} />);

    expect(
      container.querySelector('[data-slot="diagnostic-source"]')?.textContent
    ).toBe("5 | let x: u32 = 1;");
    expect(screen.queryByRole("button", { name: "Open in editor" })).toBeNull();
  });

  it("draws no empty source block for a card without one", () => {
    const view: DiagnosticView = {
      code: null,
      title: "Unparsed compiler error",
      explanation: "See raw output.",
      label: null,
      file: null,
      lines: null,
      excerpt: "",
      prompts: { explain: "explain", fix: "fix" },
    };
    const { container } = render(<BaseBuild {...props(failed([view]))} />);

    expect(
      container.querySelector('[data-slot="diagnostic-source"]')
    ).toBeNull();
  });

  it("names no count when none is known", () => {
    const surface: BuildSurfaceView = {
      kind: "failed",
      diagnostics: [typeError("a", "a")],
      errorCount: null,
      raw: RAW,
    };
    render(<BaseBuild {...props(surface)} />);

    expect(screen.getByText("2.9 s · api.solpg.io")).toBeTruthy();
  });

  it("folds the compiler's output away until asked", () => {
    render(<BaseBuild {...props(failed([typeError("a", "a")]))} />);

    const toggle = screen.getByRole("button", {
      name: /Show compiler output/,
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("1 warning");
    expect(screen.queryByText(/warning: unused/)).toBeNull();

    fireEvent.click(toggle);
    expect(
      screen
        .getByRole("button", { name: /Hide compiler output/ })
        .getAttribute("aria-expanded")
    ).toBe("true");
    expect(screen.getByText(/warning: unused/)).toBeTruthy();
  });

  // Spec 04: focus stays on the card, and a polite line says where the
  // answer goes
  it("says where the answer goes once Explain or Fix is pressed", () => {
    render(<BaseBuild {...props(failed([typeError("it", "a")]))} />);

    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    const explain = screen.getByRole("button", { name: "Explain" });
    explain.focus();
    fireEvent.click(explain);
    expect(status.textContent).toBe(
      "The assistant is answering in the side panel."
    );
    expect(document.activeElement).toBe(explain);
  });

  // A polite region speaks only when its text changes
  it("says it again for a second ask, and forgets it once a rebuild starts", () => {
    const surface = failed([typeError("it", "a")]);
    const { rerender } = render(<BaseBuild {...props(surface)} />);

    const status = screen.getByRole("status");
    fireEvent.click(screen.getByRole("button", { name: "Explain" }));
    const first = status.textContent;
    fireEvent.click(screen.getByRole("button", { name: "Fix" }));
    expect(status.textContent).not.toBe(first);
    expect(status.textContent?.trim()).toBe(
      "The assistant is answering in the side panel."
    );

    rerender(<BaseBuild {...props(surface, true)} />);
    rerender(<BaseBuild {...props(surface)} />);
    expect(screen.queryByText(/The assistant is answering/)).toBeNull();
  });

  // Spec 08 BUILD-05: a slow build is not a broken one. A first build has
  // Spec 06's line instead (the test above)
  it.each([["a rebuild", { kind: "succeeded" } as BuildSurfaceView]])(
    "says %s is taking longer than usual once it is slow",
    (_, surface) => {
      const { rerender } = render(<BaseBuild {...props(surface, true)} />);
      expect(screen.queryByText(/taking longer than usual/)).toBeNull();

      rerender(<BaseBuild {...props(surface, true, true)} />);
      expect(
        screen.getByText(
          "This build is taking longer than usual. The server may be busy. It keeps running."
        )
      ).toBeTruthy();
    }
  );

  // HOO-2782: the stage is centred, so an in-flow line mounted by the click
  // took a gap and moved the action row down while the rebuild ran
  it("keeps the slow line out of the flow until it has words", () => {
    const surface: BuildSurfaceView = { kind: "succeeded" };
    const { container, rerender } = render(
      <BaseBuild {...props(surface, true)} />
    );
    const line = container.querySelector(
      '[data-slot="stage-empty"] > p[role="status"]'
    );
    if (!line) throw new Error("the slow line is not mounted");
    expect(line.matches(":empty")).toBe(true);
    expect(line.classList).toContain("empty:sr-only");

    rerender(<BaseBuild {...props(surface, true, true)} />);
    expect(line.matches(":empty")).toBe(false);
  });

  it("drops the slow line once the build is over", () => {
    render(<BaseBuild {...props({ kind: "succeeded" }, false, true)} />);

    expect(screen.queryByText(/taking longer than usual/)).toBeNull();
  });

  // Spec 09: an empty lib.rs is named, and nothing went to the server
  it("says lib.rs is empty instead of building it", () => {
    const p = props({
      kind: "unreached",
      failure: {
        kind: "empty-source",
        file: "src/lib.rs",
        message: "lib.rs is empty.",
      },
    });
    const { container } = render(<BaseBuild {...p} />);

    expect(
      screen.getByRole("heading", { name: "lib.rs is empty" })
    ).toBeTruthy();
    expect(
      screen.getByText("Write a program, or ask the assistant for one.")
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show details" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open lib.rs" }));
    expect(p.onOpenFile).toHaveBeenCalledWith("src/lib.rs");
    fireEvent.click(screen.getByRole("button", { name: "Build" }));
    expect(p.onBuild).toHaveBeenCalled();
    expect(brandButtons(container)).toHaveLength(1);
  });

  // HOO-3097: a deploy found the build unusable, so Build asks for a new one
  it("asks for a new build with the deploy's reason, as the one action", async () => {
    const p = props({
      kind: "stale",
      failure: {
        kind: "stale",
        reason: "not-built",
        message:
          "The build server no longer holds this program's build. Build it again, then deploy.",
      },
    });
    const { container } = render(<BaseBuild {...p} />);

    expect(
      screen.getByRole("heading", { name: "Build again to deploy" })
    ).toBeTruthy();
    expect(
      screen.getByText(
        "The build server no longer holds this program's build. Build it again, then deploy."
      )
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Continue to Deploy" })
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Build again" }));
    await vi.waitFor(() => expect(p.onBuild).toHaveBeenCalled());
    expect(brandButtons(container)).toHaveLength(1);
  });

  // HOO-2907: a user past a build limit is told to wait, not that the build failed
  it("says builds are busy and for how long, with Try again as the one action", async () => {
    const p = props({
      kind: "unreached",
      failure: {
        kind: "busy",
        message: "You already have a build running.",
        retryAfterSeconds: 15,
        refusedAt: Date.now(),
      },
    });
    const { container } = render(<BaseBuild {...p} />);

    expect(
      screen.getByRole("heading", { name: "Builds are busy, retry in 15 s" })
    ).toBeTruthy();
    expect(
      screen.getByText(
        "You already have a build running. Your code is unchanged."
      )
    ).toBeTruthy();
    expect(screen.queryByText("Could not build")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await vi.waitFor(() => expect(p.onBuild).toHaveBeenCalled());
    expect(brandButtons(container)).toHaveLength(1);
  });

  // HOO-2908: the seconds the server asked for count down to "try again now"
  it("counts the busy answer's seconds down to try again now", () => {
    vi.useFakeTimers();
    try {
      render(
        <BaseBuild
          {...props({
            kind: "unreached",
            failure: {
              kind: "busy",
              message: "The build server is busy.",
              retryAfterSeconds: 3,
              refusedAt: Date.now(),
            },
          })}
        />
      );
      expect(
        screen.getByRole("heading", { name: "Builds are busy, retry in 3 s" })
      ).toBeTruthy();

      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(
        screen.getByRole("heading", { name: "Builds are busy, retry in 1 s" })
      ).toBeTruthy();

      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(
        screen.getByRole("heading", { name: "Builds are busy, try again now" })
      ).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  // A Build stage mounted again (after Write, say) shows what is left of the
  // wait, not the whole wait over again
  it("counts a busy wait from when it was answered, not from the mount", () => {
    vi.useFakeTimers();
    try {
      const busyFor = (refusedAt: number) =>
        props({
          kind: "unreached",
          failure: {
            kind: "busy",
            message: "You have started too many builds this hour.",
            retryAfterSeconds: 15,
            refusedAt,
          },
        });
      const { unmount } = render(
        <BaseBuild {...busyFor(Date.now() - 10_000)} />
      );
      expect(
        screen.getByRole("heading", { name: "Builds are busy, retry in 5 s" })
      ).toBeTruthy();
      unmount();

      render(<BaseBuild {...busyFor(Date.now() - 60_000)} />);
      expect(
        screen.getByRole("heading", { name: "Builds are busy, try again now" })
      ).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  // HOO-2422: the Foundation's server builds only for a signed-in user
  it("asks a signed-out user to sign in, with that one action", async () => {
    const p = props({
      kind: "unreached",
      failure: {
        kind: "signed-out",
        message: "Sign in with GitHub to build.",
      },
    });
    const { container } = render(<BaseBuild {...p} />);

    expect(
      screen.getByRole("heading", { name: "Sign in with GitHub to build" })
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Builds run on Playground's build server, which needs a GitHub sign-in. Your code stays in this browser."
      )
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show details" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in with GitHub" })
    );
    await vi.waitFor(() => expect(p.onSignIn).toHaveBeenCalled());
    // One action: signing in builds again by itself
    expect(screen.queryByRole("button", { name: "Build" })).toBeNull();
    expect(brandButtons(container)).toHaveLength(1);
  });
});
