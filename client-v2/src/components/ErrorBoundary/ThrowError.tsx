import { Spinner } from "@solana/ui/spinner";
import type { FC } from "react";

import { useAsyncEffect } from "../../hooks";
import type { Fn } from "../../utils";

interface ThrowErrorProps {
  /** Refresh the element */
  refresh: () => Promise<Fn | void>;
}

const ThrowError: FC<React.PropsWithChildren<ThrowErrorProps>> = ({
  refresh,
}) => {
  useAsyncEffect(refresh, [refresh]);
  return (
    <div data-ds className="grid size-full place-items-center">
      <Spinner className="size-8" />
    </div>
  );
};

export default ThrowError;
