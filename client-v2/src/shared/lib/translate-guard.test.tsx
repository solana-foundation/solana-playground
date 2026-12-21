import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { initLogger, memoryProvider, resetLogger } from "@/shared/lib/logger";

import { installTranslateGuard } from "./translate-guard";

/**
 * What Chrome's page translation does to the DOM: each text node is swapped
 * for `<font><font>translated</font></font>`, and the text node React holds
 * is left detached.
 */
const translate = (container: HTMLElement) => {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    const outer = document.createElement("font");
    const inner = document.createElement("font");
    inner.textContent = `[${text.data}]`;
    outer.append(inner);
    text.replaceWith(outer);
  }
};

const Label = ({ on }: { on: boolean }) => (
  <div>
    {on && <b>new</b>}
    {on ? undefined : "Hello"}
    {"world"}
  </div>
);

describe("shared/lib/translate-guard", () => {
  let container: HTMLElement;
  let root: Root;
  let uninstall: (() => void) | undefined;
  let memory: ReturnType<typeof memoryProvider>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    memory = memoryProvider();
    initLogger({ providers: [memory] });
  });

  afterEach(() => {
    uninstall?.();
    uninstall = undefined;
    act(() => root.unmount());
    container.remove();
    resetLogger();
  });

  const renderTranslatedThenChange = () => {
    act(() => root.render(<Label on={false} />));
    translate(container);
    // React removes the detached "Hello" (removeChild) and inserts <b>
    // before the detached "world" (insertBefore)
    act(() => root.render(<Label on />));
  };

  it("reproduces the NotFoundError production sees, without the guard", () => {
    let thrown: unknown;
    try {
      renderTranslatedThenChange();
    } catch (error) {
      thrown = error;
    }
    // `act` rethrows one error as is, several wrapped in an AggregateError
    const errors = thrown instanceof AggregateError ? thrown.errors : [thrown];
    expect(errors.map((error) => (error as Error).name)).toContain(
      "NotFoundError"
    );
  });

  it("keeps React running over a translated page", () => {
    uninstall = installTranslateGuard();

    expect(renderTranslatedThenChange).not.toThrow();
    expect(container.querySelector("b")?.textContent).toBe("new");
    expect(container.textContent).toContain("[world]");
    // The accepted cost: the skipped removal leaves its translated copy
    expect(container.textContent).toContain("[Hello]");
  });

  it("reports each kind of mismatch on an untranslated page once, with the nodes involved", () => {
    uninstall = installTranslateGuard();

    renderTranslatedThenChange();
    // inserts "Hello" before the detached "world" again
    act(() => root.render(<Label on={false} />));

    const entries = memory.entries.filter(
      (entry) => entry.ns === "dom:translate-guard"
    );
    expect(entries.map((entry) => entry.message)).toEqual([
      "removeChild skipped a node React no longer owns",
      "insertBefore skipped a node React no longer owns",
    ]);
    expect(entries[0]).toMatchObject({
      level: "warn",
      report: true,
      context: {
        translated: false,
        parent: "DIV",
        node: "#text",
        detached: true,
      },
    });
  });

  it("logs a translated page apart from an untranslated one", () => {
    uninstall = installTranslateGuard();
    const parent = document.createElement("div");
    const text = document.createTextNode("x");

    parent.removeChild(text);
    document.documentElement.classList.add("translated-ltr");
    parent.removeChild(text);
    document.documentElement.classList.remove("translated-ltr");

    expect(
      memory.entries.map((entry) => [entry.context?.translated, entry.report])
    ).toEqual([
      [false, true],
      [true, false],
    ]);
  });

  it("reports a page whose classes only mention translation", () => {
    uninstall = installTranslateGuard();
    const parent = document.createElement("div");
    document.documentElement.classList.add("untranslated");

    parent.removeChild(document.createTextNode("x"));
    document.documentElement.classList.remove("untranslated");

    expect(memory.entries[0]).toMatchObject({
      report: true,
      context: { translated: false },
    });
  });

  describe.each(["translated-ltr", "translated-rtl"])(
    "on a page the browser translated (%s)",
    (marker) => {
      beforeEach(() => {
        document.documentElement.classList.add(marker);
      });

      afterEach(() => {
        document.documentElement.classList.remove(marker);
      });

      it("leaves a breadcrumb and reports nothing to Sentry", () => {
        uninstall = installTranslateGuard();

        renderTranslatedThenChange();

        const entries = memory.entries.filter(
          (entry) => entry.ns === "dom:translate-guard"
        );
        expect(entries.map((entry) => entry.message)).toEqual([
          "removeChild skipped a node React no longer owns",
          "insertBefore skipped a node React no longer owns",
        ]);
        for (const entry of entries) {
          expect(entry).toMatchObject({
            level: "warn",
            report: false,
            context: { translated: true },
          });
        }
      });

      it("logs each kind once per page", () => {
        uninstall = installTranslateGuard();
        const parent = document.createElement("div");
        const stale = document.createTextNode("x");

        for (let i = 0; i < 3; i++) {
          parent.removeChild(stale);
          parent.insertBefore(document.createElement("i"), stale);
        }

        expect(memory.entries.map((entry) => entry.message)).toEqual([
          "removeChild skipped a node React no longer owns",
          "insertBefore skipped a node React no longer owns",
        ]);
      });
    }
  );

  it("throws for an element that moved to another parent", () => {
    uninstall = installTranslateGuard();
    const a = document.createElement("div");
    const b = document.createElement("div");
    const child = document.createElement("span");
    b.append(child);

    expect(() => a.removeChild(child)).toThrow();
    expect(() => a.insertBefore(document.createElement("i"), child)).toThrow();
    expect(child.parentNode).toBe(b);
    expect(memory.entries).toHaveLength(0);
  });

  it("leaves a call on a real child alone", () => {
    uninstall = installTranslateGuard();
    const parent = document.createElement("div");
    const child = document.createElement("span");
    const before = document.createElement("i");
    parent.append(before);

    parent.insertBefore(child, before);
    expect(parent.firstChild).toBe(child);
    expect(parent.removeChild(child)).toBe(child);
    expect(child.parentNode).toBeNull();
    expect(memory.entries).toHaveLength(0);
  });

  it("restores the browser's methods when uninstalled", () => {
    const { removeChild, insertBefore } = Node.prototype;
    installTranslateGuard()();

    expect(Node.prototype.removeChild).toBe(removeChild);
    expect(Node.prototype.insertBefore).toBe(insertBefore);
  });

  it("changes nothing on a second install", () => {
    uninstall = installTranslateGuard();
    const { removeChild } = Node.prototype;

    expect(installTranslateGuard()).toBe(uninstall);
    expect(Node.prototype.removeChild).toBe(removeChild);
  });
});
