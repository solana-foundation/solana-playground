import { RiAddLine } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";

import { AsyncButton } from "@/shared/ds/async-button";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import { PgView } from "../../../../utils";
import { CreateWorkspace } from "./Modals";

const NoWorkspace = () => {
  const createWorkspace = () => PgView.setModal(CreateWorkspace);

  return (
    <div data-ds className="flex flex-col justify-center gap-md px-lg py-2xl">
      <Alert.Root tone="neutral">
        <Alert.Description className="type-body-sm">
          Start by creating a new project.
        </Alert.Description>
      </Alert.Root>
      <AsyncButton
        variant="tertiary"
        onClick={createWorkspace}
        onError={reportButtonFailure("create a project")}
        startIcon={<RiAddLine aria-hidden />}
        className="w-full"
      >
        Create a new project
      </AsyncButton>
    </div>
  );
};

export default NoWorkspace;
