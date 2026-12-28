import { RiErrorWarningFill } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import type { FC } from "react";

import { AsyncButton } from "@/shared/ds/async-button";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import { PgRouter } from "../../../../utils";

interface NotFoundProps {
  text?: string;
  navigate?: {
    name: string;
    path: RoutePath;
  };
}

/** The main view for a path nothing handles, on the Solana design system */
const NotFound: FC<React.PropsWithChildren<NotFoundProps>> = ({
  text,
  navigate,
}) => {
  return (
    <div
      data-ds
      className="flex h-full flex-col items-center justify-center gap-md p-lg"
    >
      <Alert.Root tone="danger" role="alert" className="w-fit max-w-full">
        <RiErrorWarningFill aria-hidden />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Alert.Description className="type-body-sm wrap-anywhere">
            {text ?? `URL path not found: ${PgRouter.location.pathname}`}
          </Alert.Description>
        </div>
      </Alert.Root>
      <AsyncButton
        variant="ghost"
        onClick={() => PgRouter.navigate(navigate?.path)}
        onError={reportButtonFailure("open the page")}
      >
        {navigate?.name ?? "Go home"}
      </AsyncButton>
    </div>
  );
};

export default NotFound;
