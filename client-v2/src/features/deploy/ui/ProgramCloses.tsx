import { useProgramInfo } from "@/hooks";

import { formatClosingDate, isClosingSoonWith } from "../model/closes";
import { useProgramCloses } from "../model/use-program-closes";
import BaseProgramCloses from "./BaseProgramCloses";

/**
 * The stage bar's "Closes {date}" for a Kora program, drawn only while the
 * date is known; amber inside the window `isClosingSoonWith` checks.
 */
const ProgramCloses = () => {
  const closesAt = useProgramCloses(useProgramInfo().pk?.toBase58());
  // eslint-disable-next-line unicorn/no-null -- a component that draws nothing returns `null`
  if (closesAt === undefined) return null;
  return (
    <BaseProgramCloses
      date={formatClosingDate(closesAt)}
      isWarning={isClosingSoonWith(Date.now())(closesAt)}
    />
  );
};

export default ProgramCloses;
