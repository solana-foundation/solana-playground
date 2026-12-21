// The parts of the logo drawn alone: the send button's play shape, whose
// ring must not be drawn at all, since any crop of the ring's box still
// leaves slivers of the ring in its corners; and the folded navigation's mark,
// the lockup without its words. A file of its own: the installed component is
// never edited by hand.
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { requireFor } from "@/test-utils/require-for";

import { LogoLockup, LogoLockupMark, LogoMark, LogoPlay } from "./logo";

/** The subpaths of every path an svg draws, each from its `M` */
const subpaths = (svg: Element) =>
  Array.from(svg.querySelectorAll("path")).flatMap((p) =>
    (p.getAttribute("d") ?? "").split(/(?=M)/).map((s) => s.trim())
  );

describe("LogoPlay", () => {
  it("draws the mark's play shape without its ring", () => {
    const mark = subpaths(
      requireFor("the mark's svg")(
        render(<LogoMark />).container.firstElementChild
      )
    );
    const play = subpaths(
      requireFor("the play shape's svg")(
        render(<LogoPlay />).container.firstElementChild
      )
    );
    // The ring is the mark's first two subpaths: its outer edge and its hole
    const ring = mark.slice(0, 2);

    expect(play).toEqual(mark.slice(2));
    ring.forEach((edge) => expect(play).not.toContain(edge));
  });
});

describe("LogoLockupMark", () => {
  it("draws the lockup's mark and none of its words", () => {
    const paths = (svg: Element | null) =>
      Array.from(requireFor("an svg")(svg).querySelectorAll("path"), (p) =>
        p.getAttribute("d")
      );
    const lockup = paths(render(<LogoLockup />).container.firstElementChild);
    const mark = paths(render(<LogoLockupMark />).container.firstElementChild);

    expect(mark).toEqual(lockup.slice(0, 1));
  });
});
