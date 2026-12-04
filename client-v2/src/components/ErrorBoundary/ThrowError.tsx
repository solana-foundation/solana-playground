import type { FC } from "react";

import { useAsyncEffect } from "../../hooks";
import type { Fn } from "../../utils";
import { SpinnerWithBg } from "../Loading";

interface ThrowErrorProps {
  /** Refresh the element */
  refresh: () => Promise<Fn | void>;
}

const ThrowError: FC<React.PropsWithChildren<ThrowErrorProps>> = ({
  refresh,
}) => {
  useAsyncEffect(refresh, [refresh]);
  return <SpinnerWithBg loading size="2rem" />;
};

export default ThrowError;
