import { Link } from "@solana/ui/link";
import { Menu } from "@solana/ui/menu";

import type { DeployPath } from "@/entities/deploy-run";
import { isDeployPath } from "@/entities/deploy-run";

import { CLOSES_RULE } from "../model/closes";
import type { AuthorityHolder } from "../model/path";
import type { LockedPath } from "../model/path-view";

const KORA_DESCRIPTION = `Solana's devnet paymaster pays the rent. ${CLOSES_RULE}.`;

const SIGN_IN_NOTE = "Asks you to sign in with GitHub.";

export interface BaseDeployPathMenuProps {
  /** The path the next deploy takes: the checked item */
  path: DeployPath;
  /** The program is on the cluster: the items say "Upgrade" */
  redeploy: boolean;
  /** The path an existing program's authority rules out: disabled, with its reason */
  locked: LockedPath | undefined;
  isSignedIn: boolean;
  /** What own SOL costs, in SOL as shown ("0.9"); `undefined` while unknown */
  ownCost: string | undefined;
  onPick: (path: DeployPath) => void;
  /** The menu opened, so the connected part can read what the items quote */
  onOpen: () => void;
}

/** Why a path is locked, by who holds the program's upgrade authority */
const lockedReasons: Record<AuthorityHolder, string> = {
  paymaster:
    "The Kora paymaster holds this program's upgrade authority. To use your own wallet, deploy it as a new program.",
  wallet:
    "Your wallet holds this program's upgrade authority, so upgrades use your own SOL.",
  other:
    "Neither the Kora paymaster nor your wallet holds this program's upgrade authority.",
  none: "This program has no upgrade authority, so nobody can upgrade it.",
};

const koraDescription = (p: BaseDeployPathMenuProps) =>
  p.isSignedIn ? KORA_DESCRIPTION : `${KORA_DESCRIPTION} ${SIGN_IN_NOTE}`;

const ownDescription = (p: BaseDeployPathMenuProps) => {
  const cost = p.ownCost === undefined ? "" : ` about ${p.ownCost} SOL in`;
  return `Your wallet pays${cost} rent and keeps the upgrade authority.`;
};

const descriptionOf = (p: BaseDeployPathMenuProps, path: DeployPath) => {
  if (p.locked?.path === path) return lockedReasons[p.locked.holder];
  return path === "kora" ? koraDescription(p) : ownDescription(p);
};

const labelOf = (redeploy: boolean, path: DeployPath) => {
  const verb = redeploy ? "Upgrade" : "Deploy";
  return path === "kora"
    ? `${verb} free with Kora`
    : `${verb} with your own wallet`;
};

const PATHS: readonly DeployPath[] = ["kora", "own_sol"];

/**
 * "Change" under the deploy action: a menu of the two ways to pay, the
 * current one checked. Picking one sets the path of the next deploy and does
 * not deploy. For an existing program the way its upgrade authority rules
 * out is disabled and says why.
 */
const BaseDeployPathMenu = (p: BaseDeployPathMenuProps) => (
  <Menu.Root onOpenChange={(open) => open && p.onOpen()}>
    <Menu.Trigger
      render={
        <Link render={<button type="button" />} aria-label="Change who pays">
          Change
        </Link>
      }
    />
    <Menu.Portal>
      <Menu.Positioner align="start">
        <Menu.Popup className="w-80 max-w-[calc(100vw-2rem)]">
          <Menu.RadioGroup
            value={p.path}
            onValueChange={(value) => {
              if (isDeployPath(value)) p.onPick(value);
            }}
          >
            {PATHS.map((path) => (
              <Menu.RadioItem
                key={path}
                value={path}
                disabled={p.locked?.path === path}
                closeOnClick
              >
                <Menu.RadioItemIndicator />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span>{labelOf(p.redeploy, path)}</span>
                  <span className="type-body-xs text-subtle">
                    {descriptionOf(p, path)}
                  </span>
                </span>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
);

export default BaseDeployPathMenu;
