import { beforeEach, describe, expect, it, vi } from "vitest";

const { explorer, buffers } = vi.hoisted(() => {
  const mounted = { read: vi.fn(), write: vi.fn(), discard: vi.fn() };
  return {
    buffers: mounted,
    explorer: {
      convertToFullPath: (path: string) => `/ws/${path}`,
      createItem: vi.fn(async () => {}),
      /** The mounted editor's buffers; none while no editor is mounted */
      editorBuffers: mounted as typeof mounted | null,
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

  // Edits, not `setValue` (HOO-3223, see `shrink-under-viewport.test.ts`)
  it("puts the content in the editor through its buffers", async () => {
    await applyFile("src/lib.rs", "new");

    expect(buffers.write).toHaveBeenCalledExactlyOnceWith(
      "/ws/src/lib.rs",
      "new"
    );
  });

  it("saves the file when no editor is mounted", async () => {
    // eslint-disable-next-line unicorn/no-null -- `PgExplorer.editorBuffers` is null with no editor
    explorer.editorBuffers = null;
    try {
      await applyFile("src/lib.rs", "new");
    } finally {
      explorer.editorBuffers = buffers;
    }

    expect(explorer.createItem).toHaveBeenCalledOnce();
  });
});
