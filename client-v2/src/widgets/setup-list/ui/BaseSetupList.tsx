import { RiWallet3Fill, RiWallet3Line } from "@remixicon/react";
import { icon } from "@solana/ui/icon";
import type { ReactNode } from "react";

import { ChatGptMark, ClaudeMark, GeminiMark } from "@/shared/ds/ai-marks";
import { IconCycle } from "@/shared/ds/icon-cycle";
import {
  SetupList,
  SetupListContent,
  SetupListEnd,
  SetupListHeader,
  SetupListIcon,
  SetupListIndicator,
  SetupListItem,
  SetupListLabel,
  SetupListMenu,
  SetupListTitle,
  SetupListValue,
} from "@/shared/ds/setup-list";
import { GithubMark } from "@/shared/lib/github-mark";

import type { SetupStep, StepView, TodoStep } from "../model/steps";
import { counts } from "../model/steps";

const STEP_LABELS: Record<SetupStep, string> = {
  assistant: "Connect the assistant",
  github: "Sign in with GitHub",
  wallet: "Connect a wallet",
};

/**
 * The assistant's providers by the products people know them as, in the order
 * they take turns: Claude, ChatGPT (OpenAI's mark) and Gemini.
 * The brands' own marks, in their own colours (`ai-marks`)
 */
const PROVIDER_ICONS = {
  anthropic: ClaudeMark,
  openai: ChatGptMark,
  gemini: GeminiMark,
} as const;
export type AssistantMark = keyof typeof PROVIDER_ICONS;

const WalletIcon = icon(RiWallet3Line, RiWallet3Fill);

/**
 * Each step's own icon: the assistant's providers taking turns until one is
 * connected, then that one's mark (the cycle again for a provider with none)
 */
const stepIconWith =
  (assistant: AssistantMark | undefined) =>
  (step: SetupStep): ReactNode => {
    if (step === "assistant") {
      if (assistant) {
        const Mark = PROVIDER_ICONS[assistant];
        return <Mark />;
      }
      return (
        <IconCycle
          icons={Object.values(PROVIDER_ICONS).map((Mark, index) => (
            // eslint-disable-next-line react/no-array-index-key -- a fixed set in a fixed order
            <Mark key={index} />
          ))}
        />
      );
    }
    // GitHub's own mark, as the account menu draws it, not an icon set's
    if (step === "github") return <GithubMark />;
    return <WalletIcon />;
  };

export interface BaseSetupListProps {
  steps: readonly StepView[];
  /** A step to do, or one with a problem, was clicked; its action runs */
  onPick: (step: TodoStep) => void;
  onDismiss: () => void;
  /** Folded to its title */
  folded: boolean;
  /** The title was clicked to fold or unfold the list */
  onFold: (folded: boolean) => void;
  /** The connected assistant's provider, when it has a mark: its icon stops taking turns */
  assistantMark?: AssistantMark;
}

/** The "Get set up" card: a done step shows its value and a check, a step to do runs its action */
const BaseSetupList = ({
  steps,
  onPick,
  onDismiss,
  folded,
  onFold,
  assistantMark,
}: BaseSetupListProps) => {
  const iconOf = stepIconWith(assistantMark);
  return (
    <SetupList
      data-ds
      open={!folded}
      onOpenChange={(open) => onFold(!open)}
      // Almost edge to edge in the column, 4px from its sides (the design
      // lead's, 2 Dec, back from the nav items' 8px)
      className="mx-1"
    >
      <SetupListHeader>
        <SetupListTitle done={steps.filter(counts).length} total={steps.length}>
          Get set up
        </SetupListTitle>
        <SetupListMenu onDismiss={onDismiss} />
      </SetupListHeader>
      <SetupListContent>
        {steps.map((view) => {
          if ("problem" in view) {
            return (
              <SetupListItem key={view.step} status="warn">
                <SetupListIcon>{iconOf(view.step)}</SetupListIcon>
                <SetupListLabel
                  onClick={() => onPick(view.step)}
                  aria-label="Wallet unavailable, try again"
                >
                  Wallet unavailable
                </SetupListLabel>
                <SetupListEnd>
                  <SetupListValue>Try again</SetupListValue>
                  <SetupListIndicator />
                </SetupListEnd>
              </SetupListItem>
            );
          }
          return view.done ? (
            <SetupListItem key={view.step} status="done">
              <SetupListIcon>{iconOf(view.step)}</SetupListIcon>
              <SetupListLabel>
                {STEP_LABELS[view.step]}
                {/* The tick is drawn, and hidden from screen readers */}
                <span className="sr-only">, done</span>
              </SetupListLabel>
              <SetupListEnd>
                {view.value && <SetupListValue>{view.value}</SetupListValue>}
                <SetupListIndicator />
              </SetupListEnd>
            </SetupListItem>
          ) : (
            <SetupListItem key={view.step}>
              <SetupListIcon>{iconOf(view.step)}</SetupListIcon>
              <SetupListLabel onClick={() => onPick(view.step)}>
                {STEP_LABELS[view.step]}
              </SetupListLabel>
            </SetupListItem>
          );
        })}
      </SetupListContent>
    </SetupList>
  );
};

export default BaseSetupList;
