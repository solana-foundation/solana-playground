/** The checklist's steps, in the order it shows them */
export const SETUP_STEPS = ["assistant", "github", "wallet"] as const;

export type SetupStep = typeof SETUP_STEPS[number];

/**
 * The steps that can be left to do: every one. The network is not a step:
 * Devnet is chosen from the start, and the status row picks another
 */
export type TodoStep = SetupStep;

/**
 * One step as drawn: a done step may show a value (login, address); a step
 * to do is one with an action
 */
export type StepView =
  | { step: SetupStep; done: true; value?: string }
  | { step: TodoStep; done: false }
  /** The wallet may be stored but could not be read: not a step to do over */
  | { step: "wallet"; done: false; problem: "unavailable" };

/** Whether a step counts towards "n of total": a done one */
export const counts = (view: StepView) => view.done;
