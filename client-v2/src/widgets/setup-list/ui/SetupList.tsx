import { useEffect } from "react";

import { connectWallet } from "@/commands/connect/connect-wallet";
import { isSetupRejected } from "@/commands/connect/setup-rejected";
import { isSignInFailure, PgSession } from "@/features/auth";
import { useRenderOnChange, useWallet } from "@/hooks";
import { createLogger } from "@/shared/lib/logger";
import { shortAddress } from "@/shared/lib/short-address";
import { PgView, PgWallet, PgWeb3 } from "@/utils";
import { PgAssistant } from "@/views/sidebar/assistant/store";

import type { StepView, TodoStep } from "../model/steps";
import { counts, SETUP_STEPS } from "../model/steps";
import { setupMarks, useSetupMarks } from "../model/storage";
import { setupTelemetry } from "../model/telemetry";
import type { AssistantMark } from "./BaseSetupList";
import BaseSetupList from "./BaseSetupList";

const log = createLogger("setup-list:actions");

/** The connected provider, when its mark is one the list draws */
const assistantMarkOf = (
  provider: string | undefined
): AssistantMark | undefined =>
  provider === "anthropic" || provider === "openai" || provider === "gemini"
    ? provider
    : undefined;

const warnWallet = () =>
  PgView.setToast(
    () => (
      <span>
        <strong>Couldn't connect the wallet.</strong> The console has the
        details.
      </span>
    ),
    { options: { name: "wallet-failed" } }
  );

export interface SetupListProps {
  /** Opens Connect a model; the assistant widget owns it */
  onConnectAssistant: () => void;
  /**
   * The fold while the user has kept none on this device: folded to its title
   * on the phone's menu page, which is the whole screen, so the prototype keeps
   * the list to one line there. Once the user folds or unfolds it anywhere,
   * that fold is the device's.
   */
  defaultFolded?: boolean;
}

/**
 * "Get set up": the three steps' live state, and their actions. Folded as the
 * user last left it on this device; gone for good on it once dismissed, or
 * once all three were done together.
 */
const SetupList = ({
  onConnectAssistant,
  defaultFolded = false,
}: SetupListProps) => {
  const marks = useSetupMarks();
  useRenderOnChange(PgSession.onDidChange);
  useRenderOnChange(PgAssistant.onDidChange);
  const wallet = useWallet();
  useRenderOnChange(PgWallet.onDidChangeState);
  const isWalletUnavailable = PgWallet.state === "unavailable";
  const walletAddress = (
    wallet?.publicKey as PgWeb3.PublicKey | null | undefined
  )?.toBase58();
  const user = PgSession.get();

  // Keyed by step, so a new step without a state does not compile
  const states: Record<TodoStep, { done: boolean; value?: string }> = {
    assistant: { done: PgAssistant.isConnected },
    github: { done: !!user, value: user?.login ?? undefined },
    // A standard wallet being disconnected has dropped its key before the
    // current wallet changes, and this list re-renders on the state change in
    // between, so the key is read as possibly absent whatever the type says
    wallet: {
      done: !!wallet?.publicKey,
      value: walletAddress ? shortAddress(walletAddress) : undefined,
    },
  };
  const steps: StepView[] = SETUP_STEPS.map((step): StepView => {
    if (step === "wallet" && isWalletUnavailable) {
      return { step, done: false, problem: "unavailable" };
    }
    const { done, value } = states[step];
    return done ? { step, done, value } : { step, done };
  });
  // Completing hides the list for good
  const allDone = steps.every((view) => view.done);

  useEffect(() => {
    if (!allDone || setupMarks.get().completed) return;
    setupMarks.mark("completed");
    setupTelemetry.track("setup_completed", {});
  }, [allDone]);

  // Keyed by step, so a new step without an action does not compile
  const actions: Record<TodoStep, () => void> = {
    assistant: onConnectAssistant,
    github: () => {
      PgSession.signIn().catch((error: unknown) => {
        // `PgSession.signInState` holds every failure (a known step, or
        // `request-failed`) and the account row shows it; `auth` telemetry has
        // its reason
        if (isSignInFailure(error)) {
          log.info("sign-in failed", { context: { error: String(error) } });
          return;
        }
        log.error(error, { report: true, context: { step: "github" } });
      });
    },
    wallet: () => {
      // Rejects when the user closes the setup, which is their choice. Home
      // mounts no terminal, so this must work without one
      connectWallet().catch((error: unknown) => {
        if (isSetupRejected(error)) {
          log.info("wallet setup dismissed");
          return;
        }
        log.error(error, { report: true, context: { step: "wallet" } });
        warnWallet();
      });
    },
  };

  /** Read the wallet again, as the page load did, and count what came of it */
  const retryWallet = () => {
    // `refresh` may answer synchronously; this way a throw is caught too
    Promise.resolve()
      .then(() => PgWallet.refresh())
      .catch((error: unknown) => {
        log.error(error, { report: true, context: { step: "wallet" } });
      })
      .finally(() => {
        setupTelemetry.track("setup_wallet_retried", {
          outcome: PgWallet.state === "unavailable" ? "unavailable" : "loaded",
        });
      });
  };

  const pick = (step: TodoStep) => {
    if (step === "wallet" && isWalletUnavailable) return retryWallet();
    setupTelemetry.track("setup_item_picked", { item: step });
    actions[step]();
  };

  const dismiss = () => {
    setupTelemetry.track("setup_dismissed", {
      done: steps.filter(counts).length,
    });
    setupMarks.mark("dismissed");
  };

  // `allDone` too: the effect marks completion after this render, and the
  // list must not flash in between
  if (marks.dismissed || marks.completed || allDone) return null;

  return (
    <BaseSetupList
      steps={steps}
      onPick={pick}
      onDismiss={dismiss}
      folded={marks.folded ?? defaultFolded}
      onFold={setupMarks.fold}
      assistantMark={assistantMarkOf(PgAssistant.connection?.id)}
    />
  );
};

export default SetupList;
