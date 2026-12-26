import { RiAddLine, RiFlaskFill, RiFlaskLine } from "@remixicon/react";
import { Badge } from "@solana/ui/badge";
import { icon } from "@solana/ui/icon";
import type { FC, ReactNode } from "react";

import { AsyncButton } from "@/shared/ds/async-button";

const FlaskIcon = icon(RiFlaskLine, RiFlaskFill);

export interface BaseClientProjectBarProps {
  /** The cluster the project runs on; none while the endpoint is unread */
  cluster?: string;
  /** Scaffolds a program, which brings the stages back */
  onAddProgram: () => Promise<unknown>;
  onAddProgramError: (error: unknown) => void;
  onTest: () => Promise<unknown>;
  onTestError: (error: unknown) => void;
  /** The connected Run button */
  run: ReactNode;
}

/**
 * A client project's row at the top of the work, in place of a stepper that
 * would hold one lone Write tab: the "Client project" label with its
 * cluster, then Add program, Test and Run. 44 px like the assistant's head,
 * so their lines meet.
 */
const BaseClientProjectBar: FC<BaseClientProjectBarProps> = ({
  cluster,
  onAddProgram,
  onAddProgramError,
  onTest,
  onTestError,
  run,
}) => (
  <div
    data-ds
    className="flex h-11 min-w-0 shrink-0 items-center gap-xs border-b border-separator px-md"
  >
    <Badge tone="neutral" id="flow-client-project">
      Client project
    </Badge>
    {cluster && (
      <span
        id="flow-client-cluster"
        className="truncate type-body-sm text-subtle"
      >
        {cluster}
      </span>
    )}
    <div className="ms-auto flex shrink-0 items-center gap-2xs">
      <AsyncButton
        id="flow-add-program"
        variant="ghost"
        size="sm"
        startIcon={<RiAddLine aria-hidden />}
        onClick={onAddProgram}
        onError={onAddProgramError}
      >
        Add program
      </AsyncButton>
      <AsyncButton
        id="flow-test"
        variant="tertiary"
        size="sm"
        startIcon={<FlaskIcon aria-hidden />}
        onClick={onTest}
        onError={onTestError}
      >
        Test
      </AsyncButton>
      {run}
    </div>
  </div>
);

export default BaseClientProjectBar;
