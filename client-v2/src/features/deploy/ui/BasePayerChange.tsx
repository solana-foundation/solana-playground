import type { DeployPath } from "@/entities/deploy-run";

import type { DeployPathView } from "../model/path-view";
import BaseDeployPathMenu from "./BaseDeployPathMenu";

interface BasePayerChangeProps {
  /** `undefined` where the Kora path is not offered: nothing shows */
  view: DeployPathView | undefined;
  /** What a deploy with the user's own SOL costs, once estimated */
  ownCost: string | undefined;
  /** `undefined` where a pick changes nothing: nothing shows */
  onPick: ((path: DeployPath, redeploy: boolean) => void) | undefined;
  onOpen: () => void;
}

/**
 * " · Change" at the end of the who-pays line while the Kora path is
 * offered: the menu of the two ways to pay
 */
const BasePayerChange = ({
  view,
  ownCost,
  onPick,
  onOpen,
}: BasePayerChangeProps) => {
  // eslint-disable-next-line unicorn/no-null -- a component that draws nothing returns `null`
  if (!view || !onPick) return null;
  return (
    <>
      {" · "}
      <BaseDeployPathMenu
        path={view.path}
        redeploy={view.redeploy}
        locked={view.locked}
        isSignedIn={view.isSignedIn}
        ownCost={ownCost}
        onPick={(path) => onPick(path, view.redeploy)}
        onOpen={onOpen}
      />
    </>
  );
};

export default BasePayerChange;
