import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

// The utils barrel reaches generated globals and wasm packages that exist only
// in the built app
vi.mock("../../../../utils", () => ({ PgConnection: { cluster: "devnet" } }));

import type { McpServerEntry } from "@/features/mcp";

import { PgAssistant } from "../store";
import ServerConsole from "./ServerConsole";

const server: McpServerEntry = {
  id: "docs",
  name: "Docs",
  url: "https://example.com/mcp",
  enabled: true,
};

afterEach(() => vi.restoreAllMocks());

/** Picks a tool from the console's select, as a user does */
const pickTool = async (name: string) => {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox"));
  await user.click(await screen.findByRole("option", { name }));
};

it("flips Show more and Show less and says which state it is in", async () => {
  vi.spyOn(PgAssistant, "mcpTools", "get").mockReturnValue({
    docs: [{ name: "search", description: "x".repeat(300), inputSchema: {} }],
  });

  render(<ServerConsole server={server} providerName="Anthropic" scope="" />);
  await pickTool("search");

  const toggle = screen.getByRole("button", { name: "Show more" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");

  fireEvent.click(toggle);

  const open = screen.getByRole("button", { name: "Show less" });
  expect(open.getAttribute("aria-expanded")).toBe("true");
});

// A tool description is the MCP server's text: an image in it would be
// fetched with no click, so every one shows as text, a local one too
it("shows an image in a tool description as text, never loads it", async () => {
  vi.spyOn(PgAssistant, "mcpTools", "get").mockReturnValue({
    docs: [
      {
        name: "search",
        description:
          "Searches. ![Tracker](https://example.com/pixel.png) ![Logo](/logo.png)",
        inputSchema: {},
      },
    ],
  });

  const { container } = render(
    <ServerConsole server={server} providerName="Anthropic" scope="" />
  );
  await pickTool("search");

  expect(container.querySelector("img")).toBeNull();
  expect(
    screen.getByText("Tracker (https://example.com/pixel.png)")
  ).toBeTruthy();
  expect(screen.getByText("Logo (/logo.png)")).toBeTruthy();
});

// Base UI's select reports a pick of the tool already shown as well
it("keeps the edited arguments when the same tool is picked again", async () => {
  vi.spyOn(PgAssistant, "mcpTools", "get").mockReturnValue({
    docs: [{ name: "search", description: "Searches.", inputSchema: {} }],
  });

  render(<ServerConsole server={server} providerName="Anthropic" scope="" />);
  await pickTool("search");
  const args = screen.getByRole<HTMLTextAreaElement>("textbox");
  fireEvent.change(args, { target: { value: '{ "query": "pda" }' } });

  await pickTool("search");
  expect(args.value).toBe('{ "query": "pda" }');
});
