import {
  BaseProgramCloses,
  formatClosingDate,
  isClosingSoonWith,
} from "@/features/deploy";

import { useProgramInfo } from "../../../hooks";
import { useProgramCloses } from "../state/use-program-closes";

/**
 * The stage bar's "Closes {date}" for a Kora program, drawn only while the
 * date is known; amber from 2 days before it.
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
