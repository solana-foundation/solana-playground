import { beforeEach, describe, expect, it, vi } from "vitest";

const { explorer, buffers } = vi.hoisted(() => {
  const mounted = { read: vi.fn(), write: vi.fn(), discard: vi.fn() };
  return {
    buffers: mounted,
    explorer: {
      convertToFullPath: (path: string) => `/ws/${path}`,
      createItem: vi.fn(async () => {}),
      /** The mounted editor's buffers; none while no editor is mounted */
      editorBuffers: mounted as typeof mounted | undefined,
    },
  };
});

vi.mock("./explorer", () => ({ PgExplorer: explorer }));

import { applyFile } from "./apply-file";

describe("utils/explorer/apply-file", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("saves the file before it touches the editor", async () => {
    const order: string[] = [];
    explorer.createItem.mockImplementation(async () => {
      order.push("save");
    });
    buffers.write.mockImplementation(() => {
      order.push("editor");
    });

    await applyFile("src/lib.rs", "new");

    expect(explorer.createItem).toHaveBeenCalledWith("/ws/src/lib.rs", "new", {
      override: true,
      openOptions: { dontOpen: true },
    });
    expect(order).toEqual(["save", "editor"]);
  });

  // Through the buffers' edits, never a `setValue` on the model: Monaco 0.37
  // throws inside `setValue` when the new text ends above the top of the
  // editor's viewport, before the view hears of it, and the view then runs
  // past its model (HOO-3223)
  it("puts the content in the editor through its buffers", async () => {
    await applyFile("src/lib.rs", "new");

    expect(buffers.write).toHaveBeenCalledExactlyOnceWith(
      "/ws/src/lib.rs",
      "new"
    );
  });

  it("saves the file when no editor is mounted", async () => {
    explorer.editorBuffers = undefined;
    try {
      await applyFile("src/lib.rs", "new");
    } finally {
      explorer.editorBuffers = buffers;
    }

    expect(explorer.createItem).toHaveBeenCalledOnce();
  });
});
