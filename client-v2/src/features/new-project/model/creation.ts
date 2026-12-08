/**
 * Where Create stands. `creating` and `invalid` hold Create; `failed` keeps
 * it usable, so a press after a failure is a retry
 */
export type Creation =
  | { state: "idle" }
  | { state: "creating" }
  | { state: "invalid"; error: string }
  | { state: "failed"; error: string };

/** A press makes a project: after a failure it is a retry */
export const canCreate = (creation: Creation) =>
  creation.state === "idle" || creation.state === "failed";
