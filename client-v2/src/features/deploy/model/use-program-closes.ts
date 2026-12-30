import { useEffect, useReducer } from "react";

import { PgProgramCloses } from "./program-closes";

/** When `programId` closes, in epoch milliseconds; `undefined` for no Kora program */
export const useProgramCloses = (
  programId: string | undefined
): number | undefined => {
  const [, render] = useReducer((n: number) => n + 1, 0);
  useEffect(() => PgProgramCloses.onDidChange(render).dispose, []);
  return PgProgramCloses.get(programId);
};
