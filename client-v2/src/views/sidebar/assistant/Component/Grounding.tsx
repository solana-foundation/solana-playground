import { Button } from "@solana/ui/button";
import { Checkbox } from "@solana/ui/checkbox";
import { Collapsible } from "@solana/ui/collapsible";
import { Fieldset } from "@solana/ui/fieldset";
import { Link } from "@solana/ui/link";
import { Textarea } from "@solana/ui/textarea";
import type { ReactNode } from "react";
import { Fragment, useEffect, useId, useRef, useState } from "react";

import type { McpServerEntry } from "@/features/mcp";
import {
  LOCAL_MCP_SERVERS,
  parseServers,
  serializeServers,
} from "@/features/mcp";
import { HelpTip } from "@/shared/ds/help-tip";
import { SETTINGS_CARD, SETTINGS_CARD_TITLE } from "@/shared/ds/settings-card";

import { useRenderOnChange } from "../../../../hooks";
import type { SkillEntry } from "../grounding";
import { isAlwaysOn, isCommunity } from "../grounding";
import { MODEL_PROVIDER_PROFILES } from "../model/model-providers";
import type { CredentialField } from "../model/tool-config";
import { PROVIDERS } from "../model/types";
import { PgAssistant } from "../store";
import ServerConsole from "./ServerConsole";

const ENTRY_FORMAT_DOC_URL =
  "https://github.com/solana-foundation/solana-playground/blob/master/client-v2/docs/agent-sources-and-tools.md";

/** Each kind of entry's section in the doc, by the anchor GitHub gives its heading */
const ENTRY_FORMAT_DOC = {
  mcpServer: `${ENTRY_FORMAT_DOC_URL}#mcp-server-entries`,
  skill: `${ENTRY_FORMAT_DOC_URL}#skill-entries`,
};

/** A line of state under a list: no server, a shadowed entry, a credential to enter again */
const MUTED = "type-body-xs text-subtle";

/** A section's line of explanation, under its legend */
const DESCRIPTION = "type-body-sm text-subtle";

/** A link inside a line of explanation, to the docs */
const DocLink = ({ href, children }: { href: string; children: string }) => (
  <Link href={href} target="_blank" rel="noreferrer">
    {children}
  </Link>
);

/** A row of checkboxes: one source each */
const ROWS = "flex flex-col gap-md";

/** A row of the Settings card, as the setting rows are */
const ROW = "px-lg py-5";

/** A fold's title on the Settings page: 13px Regular, as the row titles */
const FOLD_LABEL = "type-label-sm-strong [--type-label-sm-strong-weight:400]";

/** The chevron at the end of the row: for a fold that is a row of its own */
const FOLD_TITLE = `w-full justify-between ${FOLD_LABEL}`;

const EMPTY_LIST = "[]";

// Starts short and grows with the draft; past the cap the box scrolls, and its resize handle stays
const EDITOR_MIN_ROWS = 3;
const EDITOR_MAX_ROWS = 16;
const editorRows = (draft: string) =>
  Math.min(
    Math.max(draft.split("\n").length, EDITOR_MIN_ROWS),
    EDITOR_MAX_ROWS
  );

/**
 * A source's name and note as one label, so a click anywhere on either toggles its checkbox.
 *
 * The checkbox names itself by the name alone and takes the note as its description: give it
 * `aria-labelledby={`${htmlFor}-name`}` and `aria-describedby={`${htmlFor}-note`}`.
 */
const SourceLabel = ({
  htmlFor,
  name,
  note,
  compact,
}: {
  htmlFor: string;
  name: string;
  note: string;
  /** On the Settings page: 13px, as the setting rows' titles */
  compact: boolean;
}) => (
  <label
    htmlFor={htmlFor}
    className="flex cursor-pointer flex-col items-start gap-0.5"
  >
    <span
      id={`${htmlFor}-name`}
      className={`text-strong ${compact ? "type-label-sm" : "type-label-md"}`}
    >
      {name}
    </span>
    {/* A description's look on a span: a <p> is not allowed inside a <label> */}
    <span id={`${htmlFor}-note`} className="type-body-xs text-subtle">
      {note}
    </span>
  </label>
);

/** A credential by its key in the entry format */
const CredentialName = ({ field }: { field: CredentialField }) =>
  field === "url query" ? (
    <>
      the query in <code>url</code>
    </>
  ) : (
    <code>{field}</code>
  );

const skillNote = (skill: SkillEntry) => {
  // The description sits in the row's tip, so each row stays one short line
  if (isCommunity(skill)) return skill.community.repo;
  return isAlwaysOn(skill)
    ? "bundled — always available"
    : "fetched from GitHub when loaded";
};

const SkillRow = ({
  skill,
  checked,
  scope,
  embedded,
}: {
  skill: SkillEntry;
  checked: boolean;
  /** The view's own prefix, so two views on screen never share an id */
  scope: string;
  embedded: boolean;
}) => {
  const id = `${scope}skill-${skill.id}`;
  return (
    <div
      data-slot="source-row"
      className={`flex items-start gap-xs ${embedded ? ROW : ""}`}
    >
      <Checkbox.Root
        size={embedded ? "sm" : undefined}
        id={id}
        aria-labelledby={`${id}-name`}
        aria-describedby={
          isCommunity(skill) ? `${id}-note ${id}-about` : `${id}-note`
        }
        checked={isAlwaysOn(skill) || checked}
        // Checked and disabled shows it is on and cannot be switched off
        disabled={isAlwaysOn(skill)}
        onCheckedChange={(value) =>
          PgAssistant.setSkillEnabled(skill.id, value === true)
        }
        className="mt-0.5"
      >
        <Checkbox.Indicator />
      </Checkbox.Root>
      {/* Top aligned, so the box sits by the name, as in the server rows */}
      <div className="flex min-w-0 flex-1 flex-col">
        <SourceLabel
          htmlFor={id}
          name={skill.name}
          note={skillNote(skill)}
          compact={embedded}
        />
        {isCommunity(skill) && (
          // The tip's content exists only while open, so the checkbox reads this copy
          <span id={`${id}-about`} className="sr-only">
            {skill.description}
          </span>
        )}
      </div>
      {isCommunity(skill) && (
        <HelpTip label={`About ${skill.name}`} className="shrink-0">
          <p>{skill.description}</p>
        </HelpTip>
      )}
    </div>
  );
};

interface GroundingProps {
  /**
   * Inside a Settings card: no scroll or grow of its own, the page scrolls.
   * The panel's Sources and tools view leaves it off.
   */
  embedded?: boolean;
}

const Grounding = ({ embedded = false }: GroundingProps) => {
  useRenderOnChange(PgAssistant.onDidChange);
  // Settings and the panel can both be on screen, each with these controls
  const scope = useId();

  const enabledSkills = PgAssistant.enabledSkillIds;
  const foundationSkills = PgAssistant.skills.filter(
    (skill) => !isCommunity(skill)
  );
  const communitySkills = PgAssistant.skills.filter(isCommunity);
  const communityOn = communitySkills.filter((skill) =>
    enabledSkills.includes(skill.id)
  ).length;
  const servers = PgAssistant.mcpServers;
  const providerId = PgAssistant.connection?.id;
  const providerName = PROVIDERS.find((p) => p.id === providerId)?.name;
  const takesTools = providerId
    ? MODEL_PROVIDER_PROFILES[providerId].supportsTools
    : true;

  // The editor edits local additions only; the gateway owns the rest
  const local = PgAssistant.localMcpServers;
  const [draft, setDraft] = useState(() => serializeServers(local));
  const [error, setError] = useState<string | null>(null);

  const applied = serializeServers(local);
  const dirty = draft !== applied;

  // The stored list can land after this mounted; a draft being edited keeps its own
  const lastApplied = useRef(applied);
  useEffect(() => {
    const previous = lastApplied.current;
    lastApplied.current = applied;
    setDraft((current) => (current === previous ? applied : current));
  }, [applied]);

  const [additionalOpen, setAdditionalOpen] = useState(false);
  // Applied entries, or a draft that is more than an empty array
  const hasAdditional =
    local.length > 0 || draft.replace(/\s/g, "") !== EMPTY_LIST;

  const toggle = (server: McpServerEntry, enabled: boolean) => {
    PgAssistant.setMcpServerEnabled(server.id, enabled);
    // A local entry's `enabled` is in the editor too; a draft being edited keeps its own
    if (!dirty && local.some((entry) => entry.id === server.id)) {
      setDraft(serializeServers(PgAssistant.localMcpServers));
    }
    if (enabled) void PgAssistant.discoverMcpTools();
  };

  const apply = () => {
    try {
      const parsed = parseServers(
        draft,
        PgAssistant.gatewayMcpServers.map((server) => server.id)
      );
      PgAssistant.setMcpServers(parsed);
      // Show the normalised result, so defaults the parser filled in are visible
      setDraft(serializeServers(parsed));
      setError(null);
      // The config changed, so re-read even servers already cached
      PgAssistant.discoverMcpTools(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const reset = () => {
    setDraft(serializeServers(LOCAL_MCP_SERVERS));
    setError(null);
  };

  // One line high, so the tip beside "Skills" does not push its line down
  const legendClass = embedded ? `${SETTINGS_CARD_TITLE} h-[18px]` : "";
  const rowClass = embedded ? ROW : "";
  const introClass = embedded
    ? "px-1 pb-xs type-body-xs text-subtle"
    : DESCRIPTION;
  // The panel stacks a source's rows plainly; the page puts them on a card
  // Rows sit straight in the card so each gets its hairline; the panel
  // keeps its group
  const group = (children: ReactNode) =>
    embedded ? (
      children
    ) : (
      <div data-slot="checkbox-group" className={ROWS}>
        {children}
      </div>
    );
  const foldTitle = embedded ? FOLD_TITLE : "";
  // A server's own fold keeps its chevron beside the title
  const toolTitle = embedded ? FOLD_LABEL : "";
  const inCard = (children: ReactNode) =>
    embedded ? <div className={SETTINGS_CARD}>{children}</div> : children;
  return (
    // On the design system (`docs/design-system.md`), in the panel and on
    // the Settings page alike
    <div
      data-ds
      className={`flex flex-col gap-2xl ${
        embedded ? "" : "min-h-0 grow overflow-y-auto px-lg py-xl"
      }`}
    >
      {!takesTools && (
        <Fieldset.Root className="gap-xs">
          <Fieldset.Legend className={legendClass}>
            Skills and MCP servers
          </Fieldset.Legend>
          <p className={introClass}>
            The connected model, {providerName ?? providerId}, takes no tools,
            so no skill or MCP server is offered to it.
          </p>
        </Fieldset.Root>
      )}

      {takesTools && (
        <Fieldset.Root className={embedded ? "gap-xs" : "gap-md"}>
          <Fieldset.Legend className={`flex items-center gap-1 ${legendClass}`}>
            <span className="cap-trim">Skills</span>
            <HelpTip label="About the skill entry format">
              <p>
                A skill is a SKILL.md document and the reference files it names.
                Each entry needs an id, a name, a one-line description, and
                where its files come from. Entry format lists every field.
              </p>
            </HelpTip>
          </Fieldset.Legend>
          <p className={introClass}>
            Reference documents the assistant loads when it decides it needs
            them. Only the names and descriptions of checked skills sit in the
            prompt.{" "}
            <DocLink href={ENTRY_FORMAT_DOC.skill}>Entry format ↗</DocLink>
          </p>

          {PgAssistant.skills.length === 0 && (
            <div role="status" className={MUTED}>
              The server reported no skills, so the assistant has none to load.
            </div>
          )}

          {inCard(
            <>
              {group(
                <>
                  {foundationSkills.map((skill) => (
                    <SkillRow
                      key={skill.id}
                      skill={skill}
                      checked={enabledSkills.includes(skill.id)}
                      scope={scope}
                      embedded={embedded}
                    />
                  ))}
                </>
              )}

              {communitySkills.length > 0 && (
                <Collapsible.Root>
                  <div className={rowClass}>
                    <Collapsible.Trigger className={foldTitle}>
                      <span>
                        Community skills{" "}
                        <span
                          className={`${
                            embedded ? "type-label-sm" : "type-label-md"
                          } text-subtle`}
                        >
                          · {communityOn} of {communitySkills.length} on
                        </span>
                      </span>
                    </Collapsible.Trigger>
                  </div>
                  <Collapsible.Panel>
                    <p
                      className={`${introClass} ${
                        embedded ? "px-lg pb-md" : "pt-md pb-md"
                      }`}
                    >
                      Written by third parties and listed on{" "}
                      <DocLink href="https://solana.com/skills">
                        solana.com/skills ↗
                      </DocLink>
                      . Each one is read from a fixed commit of its repository,
                      and reaches the assistant only once checked.
                    </p>
                    <div data-slot="checkbox-group" className={ROWS}>
                      {communitySkills.map((skill) => (
                        <SkillRow
                          key={skill.id}
                          skill={skill}
                          checked={enabledSkills.includes(skill.id)}
                          scope={scope}
                          embedded={embedded}
                        />
                      ))}
                    </div>
                  </Collapsible.Panel>
                </Collapsible.Root>
              )}
            </>
          )}
        </Fieldset.Root>
      )}

      {takesTools && (
        <Fieldset.Root className={embedded ? "gap-xs" : "gap-md"}>
          <Fieldset.Legend className={legendClass}>MCP servers</Fieldset.Legend>
          <p className={introClass}>
            Tools from remote servers, available to whichever backend is
            connected. This page calls each one itself, directly or through the
            gateway at <code className="type-mono-inline">/api/mcp</code> for a
            host that refuses the browser.
          </p>

          {inCard(
            <>
              {group(
                servers.map((server) => {
                  // A server and its tool console are one entry: the card's
                  // hairline falls after the pair, not between them
                  const Wrap = embedded ? "div" : Fragment;
                  const id = `${scope}mcp-server-${server.id}`;
                  const tool = server.enabled && (
                    <Collapsible.Root
                      className={
                        embedded ? "px-lg pb-5 ps-[2.625rem]" : "pt-xs"
                      }
                    >
                      <Collapsible.Trigger className={toolTitle}>
                        Call a tool
                      </Collapsible.Trigger>
                      <Collapsible.Panel>
                        <div className="pt-xs">
                          <ServerConsole
                            server={server}
                            providerName={providerName}
                            scope={scope}
                          />
                        </div>
                      </Collapsible.Panel>
                    </Collapsible.Root>
                  );
                  return (
                    <Wrap key={server.id}>
                      <div
                        data-slot="source-row"
                        className={`flex items-start gap-xs ${
                          embedded && server.enabled
                            ? "px-lg pt-5 pb-xs"
                            : rowClass
                        }`}
                      >
                        <Checkbox.Root
                          size={embedded ? "sm" : undefined}
                          id={id}
                          aria-labelledby={`${id}-name`}
                          aria-describedby={`${id}-note`}
                          checked={server.enabled}
                          onCheckedChange={(checked) =>
                            toggle(server, checked === true)
                          }
                          className="mt-0.5"
                        >
                          <Checkbox.Indicator />
                        </Checkbox.Root>
                        <div className="flex min-w-0 flex-1 flex-col">
                          <SourceLabel
                            htmlFor={id}
                            name={server.name || server.id}
                            note={
                              PgAssistant.gatewayMcpServers.some(
                                (s) => s.id === server.id
                              )
                                ? "served by the gateway"
                                : "added below"
                            }
                            compact={embedded}
                          />
                          {!embedded && tool}
                        </div>
                      </div>
                      {embedded && tool}
                    </Wrap>
                  );
                })
              )}

              {servers.length === 0 && (
                <div className={`${MUTED} ${rowClass}`}>
                  No servers. The gateway reports which ones it serves, so an
                  empty list means it is not running (use{" "}
                  <code className="type-mono-inline">yarn dev</code>) or has
                  none configured.
                </div>
              )}

              <Collapsible.Root
                open={additionalOpen || hasAdditional}
                onOpenChange={(open) => setAdditionalOpen(open)}
                className={embedded ? "" : "pt-xs"}
              >
                <div
                  className={`flex items-center gap-1 ${
                    embedded ? ROW : "pb-xs"
                  }`}
                >
                  {/* Disabled while it holds entries: an entry the user added is never hidden from them */}
                  <Collapsible.Trigger
                    disabled={hasAdditional}
                    className={`data-disabled:cursor-default data-disabled:text-strong ${foldTitle}`}
                  >
                    Additional servers
                  </Collapsible.Trigger>
                  <HelpTip label="About the server entry format">
                    <p>
                      A JSON array of servers. Each needs an id and a url; the
                      other fields are optional. Entry format lists every field
                      with examples.
                    </p>
                  </HelpTip>
                </div>
                <Collapsible.Panel>
                  <div className={embedded ? "px-lg pb-5" : ""}>
                    <p className={`${introClass} pb-xs`}>
                      Servers you add here, called from this browser. The
                      deployment&apos;s servers are not edited here.{" "}
                      <DocLink href={ENTRY_FORMAT_DOC.mcpServer}>
                        Entry format ↗
                      </DocLink>
                    </p>

                    {PgAssistant.shadowedMcpServers.map((server) => (
                      <div
                        key={server.id}
                        role="status"
                        className={`${MUTED} pb-xs`}
                      >
                        Not used: the gateway serves a server with the id{" "}
                        <code className="type-mono-inline">{server.id}</code>,
                        which replaces this entry. Rename the entry to use both.
                      </div>
                    ))}

                    {local.map((server) => {
                      const fields = PgAssistant.missingMcpCredentials.get(
                        server.id
                      );
                      return (
                        fields && (
                          <div
                            key={server.id}
                            role="status"
                            className={`${MUTED} pb-xs`}
                          >
                            Enter again for{" "}
                            <code className="type-mono-inline">
                              {server.id}
                            </code>
                            :{" "}
                            {fields.map((field, index) => (
                              <Fragment key={field}>
                                {index > 0 && ", "}
                                <CredentialName field={field} />
                              </Fragment>
                            ))}
                            . Credentials aren&apos;t saved, so a reload clears
                            them.
                          </div>
                        )
                      );
                    })}

                    <Textarea
                      variant="outlined"
                      size="sm"
                      className="resize-y type-mono-sm [tab-size:2]"
                      value={draft}
                      onChange={(ev) => setDraft(ev.target.value)}
                      spellCheck={false}
                      rows={editorRows(draft)}
                      aria-label="MCP server configuration"
                    />

                    {error && (
                      <div
                        role="alert"
                        className="pt-xs type-body-xs text-danger"
                      >
                        {error}
                      </div>
                    )}

                    <div className="flex gap-2xs pt-sm">
                      <Button
                        variant="tertiary"
                        size="xs"
                        onClick={apply}
                        disabled={!dirty}
                      >
                        {dirty ? "Apply" : "Applied"}
                      </Button>
                      <Button variant="tertiary" size="xs" onClick={reset}>
                        Reset to defaults
                      </Button>
                    </div>
                  </div>
                </Collapsible.Panel>
              </Collapsible.Root>
            </>
          )}
        </Fieldset.Root>
      )}
    </div>
  );
};

export default Grounding;
