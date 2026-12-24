import { RiArrowLeftLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { useEffect, useReducer, useRef, useState } from "react";

import { useTutorialBeforeStart } from "@/entities/tutorial";
import { useSignedIn } from "@/features/auth";

import { PgExplorer } from "../../../utils/explorer/explorer";
import Grounding from "../../../views/sidebar/assistant/Component/Grounding";
import { assistantKeyTelemetry } from "../../../views/sidebar/assistant/model/telemetry";
import { useMcpSources } from "../../../views/sidebar/assistant/model/use-mcp-sources";
import { PgAssistant } from "../../../views/sidebar/assistant/store";
import { aiOff } from "../model/ai-off";
import { useChatLimit } from "../model/chat-limit";
import { modelShown } from "../model/choice";
import { connectLabel } from "../model/connection";
import { useDefaultBackend } from "../model/default-backend";
import { headLabel } from "../model/head-label";
import type { ConnectOpener } from "../model/use-turn";
import { useTurn } from "../model/use-turn";
import { AssistantComposer } from "./AssistantComposer";
import { BaseAssistantHead } from "./BaseAssistantHead";
import { BaseChatLimitRow } from "./BaseChatLimitRow";
import { Thread } from "./Thread";

/** What the panel shows under its head */
type View = "chat" | "sources";

/**
 * The open project's name, or `null` before one is open, kept live through a
 * switch or a rename
 */
const useProjectName = () => {
  const read = () => PgExplorer.currentWorkspaceName ?? null;
  const [name, setName] = useState(read);
  useEffect(() => {
    const update = () => setName(read());
    // A rename switches to the new name, and also says so on its own; the
    // explorer initialises after the panel on a cold start
    const subs = [
      PgExplorer.onDidInit(update),
      PgExplorer.onDidSwitchWorkspace(update),
      PgExplorer.onDidRenameWorkspace(update),
    ];
    update();
    return () => subs.forEach((sub) => sub.dispose());
  }, []);
  return name;
};

/**
 * Widen, as the layout shell hands it (its `AssistantWide`): whether the
 * panel is widened to its maximum, and whether it can be now, which it
 * cannot in the Sheet or folded
 */
export interface AssistantWiden {
  wide: boolean;
  setWide(wide: boolean): void;
  canWiden: boolean;
  /** Shown as the right Sheet, so Collapse points right */
  inSheet: boolean;
}

export interface AssistantProps {
  widen: AssistantWiden;
  /** Folds the panel, or closes the Sheet */
  onHide(): void;
  /**
   * Opens Connect a model. The dialog's frame belongs to `widgets/overlays`,
   * which a widget may not import, so the app hands the opener in.
   */
  openConnect: ConnectOpener;
}

/**
 * The assistant, connected: its head, then the conversation over the composer,
 * or Sources and tools in their place.
 */
export function Assistant({ widen, onHide, openConnect }: AssistantProps) {
  const { wide, setWide, canWiden, inSheet } = widen;
  const [view, setView] = useState<View>("chat");
  // Here, above both views, so a turn and a prompt waiting in the composer
  // outlive a visit to Sources; the thread and the composer share this one
  const turn = useTurn({ open: openConnect });
  // With no project open, a tutorial before its Start names the panel. An
  // open project keeps its name: the thread and the tools still act on it.
  const tutorial = useTutorialBeforeStart();
  const project = useProjectName() ?? tutorial;
  const defaultBackend = useDefaultBackend();
  const signedIn = useSignedIn();
  // A push refused for an account cap (HOO-2882): the thread goes on here
  const chatLimit = useChatLimit();
  // The head names the connected model, so a change of connection redraws it
  const [, render] = useReducer((n: number) => n + 1, 0);
  useEffect(() => PgAssistant.onDidChange(render).dispose, []);

  // What a pick from More opened takes focus once the menu has closed
  // (`BaseAssistantHead`'s `focusPicked`): Back in Sources; Connect a model
  // is a dialog, which takes it as it opens. Focus the user already put
  // somewhere in the meantime, such as on a select they clicked, is left
  // where it is.
  const sourcesPicked = useRef(false);
  const back = useRef<HTMLButtonElement>(null);
  const openSources = () => {
    setView("sources");
    sourcesPicked.current = true;
  };
  const focusPicked = () => {
    const toSources = sourcesPicked.current;
    sourcesPicked.current = false;
    const active = document.activeElement;
    if (active && active !== document.body) return true;
    if (!toSources || !back.current) return false;
    back.current.focus();
    return true;
  };

  // Ask the gateway what it serves and what those servers offer. Has to happen
  // here rather than only in Sources: `createTools` reads the result, so a
  // model connected before this ran would be offered no MCP tool at all, with
  // nothing on screen to say why.
  useMcpSources();

  // A prompt raised while Sources is open (a tool call there, say) lands in
  // the composer, which is no use while Sources still covers it
  useEffect(() => {
    return PgAssistant.onDidRequestPrompt(() => setView("chat")).dispose;
  }, []);

  return (
    // On the design system (`docs/design-system.md`): the head, the thread,
    // the composer and Sources and tools
    <div data-ds className="flex h-full max-h-full min-h-0 flex-1 flex-col">
      <BaseAssistantHead
        // The project it acts on: the work's one bar carries no name, and the
        // composer already shows the model. With nothing open, the model,
        // from the connection and the deployment's answer
        label={
          project
            ? { kind: "plain", text: project }
            : headLabel(modelShown(PgAssistant.connection, defaultBackend))
        }
        // `aiOff` over the composer's own inputs, so head and off row never disagree
        off={aiOff({
          connected: PgAssistant.connection?.id,
          backend: defaultBackend,
          signedIn,
        })}
        onSources={openSources}
        onConnect={() => turn.openConnect("menu")}
        connectLabel={connectLabel(PgAssistant.connection)}
        focusPicked={focusPicked}
        wide={wide}
        onWiden={() => setWide(!wide)}
        onHide={onHide}
        canWiden={canWiden}
        side={inSheet ? "right" : "left"}
        // Read on every render `useTurn` makes for a change in the store
        deleteKey={PgAssistant.keyHold}
        onDeleteKey={() => {
          assistantKeyTelemetry.track("assistant_key_deleted", {
            via: "assistant",
          });
          PgAssistant.disconnect();
        }}
      />
      {view === "chat" && (
        <>
          <Thread turn={turn} project={project} />
          {signedIn && chatLimit && <BaseChatLimitRow limit={chatLimit} />}
          <AssistantComposer
            turn={turn}
            onSources={openSources}
            focusPicked={focusPicked}
          />
        </>
      )}
      {view === "sources" && (
        <>
          <div className="shrink-0 px-xs pt-xs">
            <Button
              ref={back}
              variant="ghost"
              size="sm"
              startIcon={<RiArrowLeftLine aria-hidden="true" />}
              onClick={() => setView("chat")}
            >
              Back
            </Button>
          </div>
          <Grounding />
        </>
      )}
    </div>
  );
}
