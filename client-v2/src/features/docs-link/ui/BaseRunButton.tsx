import { RiPlayFill } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Spinner } from "@solana/ui/spinner";
import type { FC } from "react";

export interface BaseRunButtonProps {
  /** A run is in progress */
  running: boolean;
  /** The last run ended, whatever its outcome */
  ran: boolean;
  onRun: () => void;
}

/**
 * The stage row's one action for a project with no program: the design
 * system's primary button, beside the row's Add program and Test. It stays
 * `disabled` while a run goes, as the old kit's button was
 */
const BaseRunButton: FC<BaseRunButtonProps> = ({ running, ran, onRun }) => {
  let label = "Run";
  if (running) label = "Running…";
  else if (ran) label = "Run again";

  return (
    <Button
      id="flow-run"
      variant="primary"
      size="sm"
      disabled={running}
      startIcon={running ? <Spinner aria-hidden /> : <RiPlayFill aria-hidden />}
      onClick={onRun}
    >
      {label}
    </Button>
  );
};

export default BaseRunButton;
