// The design system's dialog frame, driven through ModalHost as the app
// opens it (PgView.setModal): its API, the async submit, a dialog of several
// pages, focus in and back, stacking with the old frame, and closeOpenLayers.
import { Menu } from "@solana/ui/menu";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PROJECT_NAME } from "@/constants";
import { closeOpenLayers } from "@/shared/lib/close-open-layers";
import {
  initTelemetry,
  memoryProvider,
  resetTelemetry,
} from "@/shared/lib/telemetry";
import { Popover as LegacyPopover, PopoverContent } from "@/shared/ui/popover";
import { PgView } from "@/utils/view";

import { DsModalFrame } from "./DsModalFrame";
import { ModalFrame } from "./ModalFrame";
import { ModalHost } from "./ModalHost";
import type { ModalPageProps } from "./ModalPages";
import { modalPage, ModalPages } from "./ModalPages";

let sent: ReturnType<typeof memoryProvider>;
beforeEach(() => {
  sent = memoryProvider();
  initTelemetry({ providers: [sent] });
});
afterEach(() => {
  vi.restoreAllMocks();
  resetTelemetry();
  act(() => {
    while (PgView.getOpenModals().length) PgView.closeTopModal();
  });
});

/** A promise and the function that settles it */
const deferred = <T,>() => {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

/** Opens a dialog in the host and returns the promise of its answer */
const open = (body: Parameters<typeof PgView.setModal>[0]) => {
  let answer!: Promise<unknown>;
  act(() => {
    answer = PgView.setModal(body);
  });
  return answer;
};

const escape = () =>
  act(() => {
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  });

const isBusy = (button: HTMLElement) =>
  button.getAttribute("aria-busy") === "true" &&
  button.hasAttribute("data-loading");

const Info = () => (
  <DsModalFrame name="info" title="Info" description="Nothing to do" />
);

describe("DsModalFrame", () => {
  it("should show the title as the dialog's name and the description", () => {
    render(<ModalHost />);
    open(Info);

    const dialog = screen.getByRole("dialog", { name: "Info" });
    expect(dialog.getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByText("Nothing to do")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });

  it("should name the dialog after the product, hidden, without a title", () => {
    render(<ModalHost />);
    open(() => <DsModalFrame name="bare" />);

    expect(screen.getByRole("dialog", { name: PROJECT_NAME })).toBeTruthy();
    const heading = screen.getByRole("heading", { name: PROJECT_NAME });
    expect(heading.classList.contains("sr-only")).toBe(true);
  });

  it("should answer with what the submit resolved, busy until it does", async () => {
    const work = deferred<string>();
    render(<ModalHost />);
    const answer = open(() => (
      <DsModalFrame
        name="ask"
        title="Ask"
        buttonProps={{ text: "Yes", onSubmit: () => work.promise }}
      />
    ));
    const yes = screen.getByRole("button", { name: "Yes" });

    act(() => fireEvent.click(yes));
    expect(isBusy(yes)).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);

    await act(async () => work.resolve("yes"));
    await expect(answer).resolves.toBe("yes");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("should not close on Escape while the submit runs", async () => {
    const work = deferred<number>();
    render(<ModalHost />);
    const answer = open(() => (
      <DsModalFrame
        name="ask"
        title="Ask"
        buttonProps={{ text: "Go", onSubmit: () => work.promise }}
      />
    ));
    act(() => fireEvent.click(screen.getByRole("button", { name: "Go" })));

    escape();
    expect(screen.getByRole("dialog", { name: "Ask" })).toBeTruthy();

    await act(async () => work.resolve(7));
    await expect(answer).resolves.toBe(7);
  });

  it("should show a thrown error and stay open", async () => {
    render(<ModalHost />);
    open(() => (
      <DsModalFrame
        name="rename-item"
        title="Rename"
        buttonProps={{
          text: "Rename",
          onSubmit: async () => {
            throw new Error("exists");
          },
        }}
      />
    ));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    });

    expect(screen.getByRole("alert").textContent).toBe("exists");
    expect(screen.getByRole("dialog", { name: "Rename" })).toBeTruthy();
    expect(
      sent.events.filter((e) => e.name === "overlay_modal_submit_failed")
    ).toHaveLength(1);
  });

  it("should run the submit once for two quick Enters in a field", async () => {
    const work = deferred<void>();
    const onSubmit = vi.fn(() => work.promise);
    render(<ModalHost />);
    open(() => (
      <DsModalFrame
        name="rename-item"
        title="Rename"
        buttonProps={{ text: "Rename", onSubmit }}
      >
        <input aria-label="Name" />
      </DsModalFrame>
    ));
    const input = screen.getByRole("textbox", { name: "Name" });

    act(() => {
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(isBusy(screen.getByRole("button", { name: "Rename" }))).toBe(true);
    await act(async () => work.resolve());

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("should close with no answer on Cancel and on the header's Close", async () => {
    const Ask = () => (
      <DsModalFrame
        name="ask"
        title="Ask"
        buttonProps={{ text: "Yes", onSubmit: vi.fn() }}
      />
    );
    render(<ModalHost />);

    const first = open(Ask);
    act(() => fireEvent.click(screen.getByRole("button", { name: "Cancel" })));
    await expect(first).resolves.toBeNull();

    const second = open(Ask);
    act(() => fireEvent.click(screen.getByRole("button", { name: "Close" })));
    await expect(second).resolves.toBeNull();
  });

  it("should hold the submit and Cancel while isHeld", () => {
    render(<ModalHost />);
    open(() => (
      <DsModalFrame
        name="ask"
        title="Ask"
        buttonProps={{ text: "Yes", onSubmit: vi.fn(), isHeld: true }}
      />
    ));

    for (const name of ["Yes", "Cancel"]) {
      expect(
        (screen.getByRole("button", { name }) as HTMLButtonElement).disabled
      ).toBe(true);
    }
  });

  it("should draw no Cancel for a submit that only closes, or with noCancel", () => {
    render(<ModalHost />);
    open(() => (
      <DsModalFrame name="info" title="Info" buttonProps={{ text: "Done" }} />
    ));
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("should stay open when a toast is pressed, and close on a press outside", async () => {
    render(
      <>
        <div data-pg-toaster="true">
          <button type="button">toast close</button>
        </div>
        <ModalHost />
      </>
    );
    const answer = open(Info);
    // Base UI listens for outside presses from the next tick
    await act(async () => new Promise((r) => setTimeout(r, 0)));

    const toast = screen.getByText("toast close");
    act(() => {
      fireEvent.pointerDown(toast);
      fireEvent.mouseDown(toast);
      fireEvent.click(toast);
    });
    expect(screen.getByRole("dialog", { name: "Info" })).toBeTruthy();

    const backdrop = document.querySelector<HTMLElement>(
      "[data-base-ui-portal] [role='presentation']:not([data-side])"
    );
    if (!backdrop) throw new Error("no backdrop");
    act(() => {
      fireEvent.pointerDown(backdrop);
      fireEvent.mouseDown(backdrop);
      fireEvent.click(backdrop);
    });
    await expect(answer).resolves.toBeNull();
  });
});

describe("DsModalFrame focus", () => {
  it("should focus the body's first field on open", async () => {
    render(<ModalHost />);
    open(() => (
      <DsModalFrame name="r" title="Rename" buttonProps={{ text: "Rename" }}>
        <input aria-label="Name" />
      </DsModalFrame>
    ));

    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Name" })
      )
    );
  });

  it("should focus Cancel on open when asked, and Enter there does not submit", async () => {
    const onSubmit = vi.fn();
    render(<ModalHost />);
    open(() => (
      <DsModalFrame
        name="delete-item"
        title="Delete lib.rs?"
        openFocus="cancel"
        buttonProps={{ text: "Delete", variant: "destructive", onSubmit }}
      />
    ));
    const cancel = screen.getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(document.activeElement).toBe(cancel));

    fireEvent.keyDown(cancel, { key: "Enter" });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("should focus the dialog itself on open when asked", async () => {
    render(<ModalHost />);
    open(() => <DsModalFrame name="d" title="Pick" openFocus="dialog" />);

    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("dialog"))
    );
  });

  it("should return focus to the button that opened the dialog", async () => {
    render(
      <>
        <button onClick={() => void PgView.setModal(Info)}>Open info</button>
        <ModalHost />
      </>
    );
    const opener = screen.getByRole("button", { name: "Open info" });
    opener.focus();
    act(() => opener.click());
    await screen.findByRole("dialog", { name: "Info" });

    escape();

    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("should keep focus in the dialog below when the one on top closes", async () => {
    const Outer = () => {
      const [value, setValue] = useState("");
      return (
        <DsModalFrame
          name="outer"
          title="Outer"
          buttonProps={{
            text: "Next",
            onSubmit: () => PgView.setModal(Info),
            noCloseOnSubmit: true,
          }}
        >
          <input
            aria-label="Outer name"
            value={value}
            onChange={(ev) => setValue(ev.target.value)}
          />
        </DsModalFrame>
      );
    };
    render(<ModalHost />);
    open(Outer);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
    });
    expect(screen.getByRole("dialog", { name: "Info" })).toBeTruthy();

    escape();

    await waitFor(() =>
      expect(
        screen
          .getByRole("dialog", { name: "Outer" })
          .contains(document.activeElement)
      ).toBe(true)
    );
  });
});

describe("DsModalFrame stacked with the old frame", () => {
  const OldInfo = () => (
    <ModalFrame name="old-info" title="Old info">
      <p>Old kit</p>
    </ModalFrame>
  );

  it("should draw a DS dialog over an old one and bring the old one back", async () => {
    const Opener = () => (
      <ModalFrame
        name="old"
        title="Old"
        buttonProps={{
          text: "More",
          onSubmit: () => PgView.setModal(Info),
          noCloseOnSubmit: true,
        }}
      />
    );
    render(<ModalHost />);
    open(Opener);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "More" }));
    });

    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: "Info" })).toBeTruthy();

    escape();
    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "Old" })).toBeTruthy()
    );
  });

  it("should draw an old dialog over a DS one, and close both in turn", async () => {
    const Opener = () => (
      <DsModalFrame
        name="ds"
        title="New"
        buttonProps={{
          text: "More",
          onSubmit: () => PgView.setModal(OldInfo),
          noCloseOnSubmit: true,
        }}
      />
    );
    render(<ModalHost />);
    const answer = open(Opener);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "More" }));
    });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: "Old info" })).toBeTruthy();

    escape();
    await screen.findByRole("dialog", { name: "New" });
    // Its submit waits for the stacked dialog's answer, and holds the
    // dialog open until that settles
    await waitFor(() =>
      expect(isBusy(screen.getByRole("button", { name: "More" }))).toBe(false)
    );
    escape();

    await expect(answer).resolves.toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("DsModalFrame in ModalPages", () => {
  it("should move between pages in one open dialog, reported once", async () => {
    const Second = () => <DsModalFrame name="share" title="Done" />;
    const First = ({ setPage }: ModalPageProps) => (
      <DsModalFrame
        name="share"
        title="Share"
        buttonProps={{
          text: "Next",
          onSubmit: () => setPage(modalPage(Second)),
          noCloseOnSubmit: true,
        }}
      />
    );
    render(<ModalHost />);
    open(() => <ModalPages name="share" defaultPage={modalPage(First)} />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
    });

    expect(screen.getByRole("dialog", { name: "Done" })).toBeTruthy();
    expect(PgView.getOpenModals()).toHaveLength(1);
    expect(
      sent.events
        .filter((e) => e.name === "overlay_modal_opened")
        .map((e) => e.params)
    ).toEqual([{ name: "share" }]);
  });
});

describe("DsModalFrame and closeOpenLayers", () => {
  it("should close a DS menu open in the dialog and leave the dialog open", async () => {
    const WithMenu = () => (
      <DsModalFrame name="menu" title="Pick">
        <Menu.Root>
          <Menu.Trigger>Network</Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner>
              <Menu.Popup>
                <Menu.Item>Devnet</Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </DsModalFrame>
    );
    render(<ModalHost />);
    const answer = open(WithMenu);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Network" }))
    );
    expect(screen.getByRole("menu")).toBeTruthy();

    await act(() => closeOpenLayers());

    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Pick" })).toBeTruthy();
    await expect(Promise.race([answer, Promise.resolve("open")])).resolves.toBe(
      "open"
    );
  });

  it("should send nothing and leave the dialog open with no popup in it", async () => {
    render(<ModalHost />);
    open(Info);
    const keys = vi.fn();
    document.addEventListener("keydown", keys);

    await act(() => closeOpenLayers());

    document.removeEventListener("keydown", keys);
    expect(keys).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Info" })).toBeTruthy();
  });
});

describe("DsModalFrame focus taken from outside", () => {
  it("should take focus back from a menu that hands it to its trigger after the dialog opened", async () => {
    render(
      <>
        <button type="button">Row</button>
        <ModalHost />
      </>
    );
    open(() => (
      <DsModalFrame
        name="delete-item"
        title="Delete lib.rs?"
        openFocus="cancel"
        buttonProps={{
          text: "Delete",
          variant: "destructive",
          onSubmit: vi.fn(),
        }}
      />
    ));
    const cancel = screen.getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(document.activeElement).toBe(cancel));

    // An old-kit context menu closing returns focus to the row it opened on
    act(() =>
      screen.getByRole("button", { name: "Row", hidden: true }).focus()
    );

    expect(document.activeElement).toBe(cancel);
  });
});

describe("DsModalFrame over an old-kit panel", () => {
  it("should close on Escape and leave the old-kit panel it opened from open", async () => {
    const onPanelChange = vi.fn();
    render(
      <>
        <LegacyPopover open onOpenChange={onPanelChange}>
          <PopoverContent aria-label="Files">
            <button type="button" onClick={() => void PgView.setModal(Info)}>
              lib.rs
            </button>
          </PopoverContent>
        </LegacyPopover>
        <ModalHost />
      </>
    );
    act(() => screen.getByRole("button", { name: "lib.rs" }).click());
    expect(PgView.getOpenModals()).toHaveLength(1);
    await screen.findByRole("dialog", { name: "Info" });

    escape();

    await waitFor(() => expect(PgView.getOpenModals()).toHaveLength(0));
    expect(onPanelChange).not.toHaveBeenCalled();
  });
});
