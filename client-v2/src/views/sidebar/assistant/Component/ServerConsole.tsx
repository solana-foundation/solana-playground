import { Button } from "@solana/ui/button";
import { Select } from "@solana/ui/select";
import { Textarea } from "@solana/ui/textarea";
import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import type { McpServerEntry, McpTool } from "@/features/mcp";
import { callTool } from "@/features/mcp";
import { ImageAddress } from "@/shared/lib/image-address";

import { PgConnection } from "../../../../utils";
import { PgAssistant } from "../store";
import { emphasiseLabels } from "./caps-label";

interface ServerConsoleProps {
  server: McpServerEntry;
  /** The connected backend's name, when one is connected */
  providerName?: string;
  /** The view's own id prefix, so two views on screen never share an id */
  scope: string;
}

const MUTED = "type-body-xs text-subtle";

/** A field's label over its control, in tracked caps as a group label */
const FIELD_LABEL = "block pt-xs pb-1 type-caption text-subtle";

/** Descriptions past this many characters start collapsed */
const LONG_DESCRIPTION = 220;

/** The Markdown a tool description renders to, spaced for the card's small type */
const DESCRIPTION_MARKDOWN =
  "[overflow-wrap:anywhere] [&_ol]:mb-xs [&_ol]:list-decimal [&_ol]:ps-lg [&_p]:mb-xs [&_ul]:mb-xs [&_ul]:list-disc [&_ul]:ps-lg [&_li+li]:mt-1 [&_li>p]:mt-1 [&_li>p]:mb-0 [&_li>ul]:mt-1 [&_li>ul]:mb-0 [&>:last-child]:mb-0 [&_strong]:font-(--type-body-xs-strong-weight) [&_strong]:text-strong [&_code]:rounded-xs [&_code]:bg-emphasized [&_code]:px-1 [&_code]:type-mono-inline";

/** Argument names that mean the Solana cluster, whatever the server calls it */
const CLUSTER_KEYS = ["cluster", "network"];

/**
 * A starting value for one argument.
 *
 * A cluster argument starts on the one the app is pointed at, but only when the
 * tool's own enum admits it — `localnet` is nobody's hosted cluster.
 */
const startingValue = (key: string, schema: unknown, cluster: string) => {
  const allowed = (schema as { enum?: unknown[] } | undefined)?.enum;

  return CLUSTER_KEYS.includes(key.toLowerCase()) &&
    Array.isArray(allowed) &&
    allowed.includes(cluster)
    ? cluster
    : "";
};

/** A starting point for the argument box, from the tool's own schema */
const skeletonFor = (tool: McpTool, cluster: string) => {
  const properties = tool.inputSchema?.properties;
  if (!properties || typeof properties !== "object") return "{}";

  const entries = Object.entries(properties as Record<string, unknown>);
  if (!entries.length) return "{}";

  return JSON.stringify(
    Object.fromEntries(
      entries.map(([key, schema]) => [key, startingValue(key, schema, cluster)])
    ),
    null,
    2
  );
};

/** One MCP server, with a console for calling its tools with no backend connected at all */
const ServerConsole = ({ server, providerName, scope }: ServerConsoleProps) => {
  const tools = PgAssistant.mcpTools[server.id] ?? [];

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [args, setArgs] = useState("{}");
  const [result, setResult] = useState<string | null>(null);
  const [descriptionOpen, setDescriptionOpen] = useState(false);

  const description =
    tools.find((t) => t.name === selected)?.description ?? "No description.";
  // Long enough to bury the argument box: some servers write a page here
  const descriptionIsLong = description.length > LONG_DESCRIPTION;

  const explain = (e: unknown) => (e instanceof Error ? e.message : String(e));

  const discover = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      await PgAssistant.discoverToolsOf(server);
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  };

  const pick = (name: string) => {
    setSelected(name);
    setResult(null);
    // Each tool gets its own first impression, however long the last one was
    setDescriptionOpen(false);
    const tool = tools.find((t) => t.name === name);
    // Null on a custom endpoint, which no server's enum can match anyway
    setArgs(tool ? skeletonFor(tool, PgConnection.cluster ?? "") : "{}");
  };

  /**
   * Hand the same call to the connected backend instead of running it here.
   *
   * Left in the composer rather than sent: the arguments are a skeleton the
   * user probably wants to fill in, and the model sees the prefixed tool name
   * `createMcpTools` gives it, not the server's own.
   */
  const askAssistant = () => {
    if (!selected) return;

    PgAssistant.requestPrompt(
      `Call the \`${server.id}__${selected}\` tool with these arguments:\n\n` +
        "```json\n" +
        args.trim() +
        "\n```\n\n" +
        "Then tell me what it returned.",
      { send: false }
    );
  };

  const call = async () => {
    if (!selected) return;

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(args) as Record<string, unknown>;
    } catch (e) {
      setError(`Arguments are not valid JSON: ${explain(e)}`);
      return;
    }

    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const outcome = await callTool(server, selected, parsed);
      setResult(outcome.text);
      if (outcome.isError) setError("The tool reported an error.");
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-md rounded-card border border-default p-sm">
      <div className="flex items-center justify-between gap-xs">
        <div className="type-body-xs-strong text-strong">
          {server.name || server.id}
        </div>
      </div>

      <div className={`${MUTED} pt-2xs`}>
        Callable straight from here — no backend, no key, no tokens.
      </div>

      <div className="flex gap-2xs pt-xs">
        <Button variant="tertiary" size="xs" onClick={discover} disabled={busy}>
          {busy ? "Working…" : tools.length ? "Refresh tools" : "Connect"}
        </Button>
      </div>

      {tools.length > 0 && (
        <>
          <label
            id={`${scope}mcp-tool-${server.id}-label`}
            htmlFor={`${scope}mcp-tool-${server.id}`}
            className={FIELD_LABEL}
          >
            TOOL
          </label>
          <Select.Root
            value={selected ?? ""}
            onValueChange={(value) => {
              // Base UI also reports the tool already picked; picking it again
              // would reset the arguments the user edited
              if (typeof value !== "string" || value === selected) return;
              if (value) pick(value);
            }}
          >
            <Select.Trigger
              id={`${scope}mcp-tool-${server.id}`}
              aria-labelledby={`${scope}mcp-tool-${server.id}-label`}
              size="sm"
              className="w-full"
            >
              <Select.Value placeholder="Pick a tool…" />
              <Select.Icon />
            </Select.Trigger>
            <Select.Portal>
              <Select.Positioner>
                <Select.Popup>
                  <Select.List>
                    {tools.map((tool) => (
                      <Select.Item key={tool.name} value={tool.name}>
                        <Select.ItemIndicator />
                        <Select.ItemText>{tool.name}</Select.ItemText>
                      </Select.Item>
                    ))}
                  </Select.List>
                </Select.Popup>
              </Select.Positioner>
            </Select.Portal>
          </Select.Root>

          {selected && (
            <>
              <div
                className={[
                  MUTED,
                  "pt-2xs",
                  DESCRIPTION_MARKDOWN,
                  // Cut by height rather than sliced, so the full text stays selectable; the fade marks the cut
                  !descriptionOpen && descriptionIsLong
                    ? "max-h-[4.75em] overflow-hidden [mask-image:linear-gradient(to_bottom,black_60%,transparent)]"
                    : "",
                ].join(" ")}
              >
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  // A description is the MCP server's text: an image in it,
                  // from any host, shows as text and is never fetched
                  components={{ img: ImageAddress }}
                >
                  {emphasiseLabels(description)}
                </ReactMarkdown>
              </div>
              {descriptionIsLong && (
                <button
                  type="button"
                  aria-expanded={descriptionOpen}
                  onClick={() => setDescriptionOpen((open) => !open)}
                  className="mt-1 cursor-pointer rounded-xs p-0 type-body-xs text-subtle underline transition-colors hover:text-strong focus-visible:focus-ring"
                >
                  {descriptionOpen ? "Show less" : "Show more"}
                </button>
              )}

              <label
                htmlFor={`${scope}mcp-args-${server.id}`}
                className={FIELD_LABEL}
              >
                ARGUMENTS
              </label>
              <Textarea
                id={`${scope}mcp-args-${server.id}`}
                value={args}
                onChange={(ev) => setArgs(ev.target.value)}
                spellCheck={false}
                rows={5}
                variant="outlined"
                size="sm"
                className="resize-y type-mono-sm"
              />

              <div className="flex gap-2xs pt-xs">
                {/* Asking the model is the usual next step after the arguments, so it comes first in tab order; Call ends the form */}
                {PgAssistant.isConnected && (
                  <Button
                    variant="tertiary"
                    size="xs"
                    onClick={askAssistant}
                    disabled={busy}
                  >
                    Ask {providerName ?? "the assistant"}
                  </Button>
                )}
                <Button
                  variant="tertiary"
                  size="xs"
                  onClick={call}
                  disabled={busy}
                >
                  {busy ? "Calling…" : "Call"}
                </Button>
              </div>
            </>
          )}
        </>
      )}

      {error && (
        <div role="alert" className="pt-xs type-body-xs text-danger">
          {error}
        </div>
      )}
      {result !== null && (
        <pre className="mt-xs max-h-56 overflow-auto rounded-control border border-default bg-sunken p-xs type-mono-xs [word-break:break-word] whitespace-pre-wrap text-strong">
          {result}
        </pre>
      )}
    </div>
  );
};

export default ServerConsole;
