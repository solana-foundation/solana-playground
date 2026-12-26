import type { ReactNode } from "react";
import { useId } from "react";

import { NETWORKS as OFFERED } from "@/constants";
import type { CustomRpc } from "@/entities/cluster";
import { SEGMENTED_ITEM, SEGMENTED_TRACK } from "@/shared/ds/segmented-look";
import { StatusDot } from "@/shared/ds/status-dot";
import { Segmented, SegmentedItem } from "@/shared/ui/segmented";

import { freeSolOn } from "../model/sections";

const NO_DEPLOYS = "Not available for deploys";

/**
 * A chip. An offered network says how a deploy works there: free SOL from
 * its faucet (`freeSolOn`), none at all on mainnet in the beta, with an amber
 * dot where SOL is real. Spec 03 promises devnet SOL; Testnet names its own
 * since HOO-2829. A saved custom RPC says neither, since its cluster is
 * unknown.
 */
interface Chip {
  label: string;
  endpoint: string;
  foot?: { line: string; isRealSol: boolean };
}

const NETWORKS: ReadonlyArray<Chip> = OFFERED.map(
  ({ name, value, cluster }) => ({
    label: name,
    endpoint: value,
    foot:
      cluster === "mainnet"
        ? { line: NO_DEPLOYS, isRealSol: true }
        : { line: `Deploys with free ${freeSolOn(cluster)}`, isRealSol: false },
  })
);

/** A chip's value in the group: its name and its URL, unique among the chips */
export const chipKey = (name: string, url: string) => `${name}\n${url}`;

const keyOf = (chip: Chip) => chipKey(chip.label, chip.endpoint);

const chipsOf = (custom: ReadonlyArray<CustomRpc>): Chip[] => [
  ...NETWORKS,
  ...custom.map((rpc) => ({ label: rpc.name, endpoint: rpc.url })),
];

/** Which chip to check: the endpoint, and the chip picked last (`chipKey`) */
interface Pick {
  endpoint: string;
  chosen?: string;
}

/** The chip checked: `chosen` while `endpoint` is its URL, else the first on it */
const pickedOf = (chips: ReadonlyArray<Chip>, { endpoint, chosen }: Pick) =>
  chips.find((n) => keyOf(n) === chosen && n.endpoint === endpoint) ??
  chips.find((n) => n.endpoint === endpoint);

/**
 * The key (`chipKey`) of the chip `BaseNetworkChoice` checks for these
 * props, or `undefined` when none lists the endpoint
 */
export const checkedChipKey = (
  custom: ReadonlyArray<CustomRpc>,
  pick: Pick
): string | undefined => {
  const picked = pickedOf(chipsOf(custom), pick);
  return picked && keyOf(picked);
};

/**
 * The network card's rows: the chips, the offered networks, then each saved
 * custom RPC under its name; then `children` (the saved RPCs' list); then
 * the card's foot, how a deploy works on the checked network. An endpoint no
 * chip lists (a URL not saved yet) leaves none checked and no
 * foot. Render it directly inside BaseSettingsCard: the rows are a fragment,
 * so they sit in the card's own column.
 *
 * Chips may share a URL (HOO-2690). One is checked: `chosen` while the
 * endpoint is still its URL, else the first listing the endpoint.
 */
const BaseNetworkChoice = ({
  endpoint,
  custom = [],
  chosen,
  onPick,
  children,
}: {
  endpoint: string;
  /** The saved custom RPCs, in the order they were saved */
  custom?: ReadonlyArray<CustomRpc>;
  /** The chip picked last (`chipKey`), checked over another on its URL */
  chosen?: string;
  /** A chip was picked: its URL, and its key for `chosen` */
  onPick: (endpoint: string, key: string) => void;
  /** A row between the chips and the foot */
  children?: ReactNode;
}) => {
  const chips = chipsOf(custom);
  const picked = pickedOf(chips, { endpoint, chosen });
  const handleChange = (key: string) => {
    const chip = chips.find((n) => keyOf(n) === key);
    if (chip) onPick(chip.endpoint, key);
  };
  const footId = useId();
  return (
    <>
      <div className="flex items-center justify-between gap-2xl px-lg py-5">
        {/* The group names itself by aria-label; this is the same word, seen */}
        <span aria-hidden className="type-label-sm text-strong">
          Network
        </span>
        <Segmented
          variant="boxed"
          className={SEGMENTED_TRACK}
          aria-label="Network"
          aria-describedby={picked?.foot ? footId : undefined}
          value={picked ? keyOf(picked) : ""}
          // Segmented picks on arrow-key focus, as a radio group does
          onValueChange={handleChange}
        >
          {chips.map((n) => (
            <SegmentedItem
              key={keyOf(n)}
              value={keyOf(n)}
              className={SEGMENTED_ITEM}
            >
              {n.label}
            </SegmentedItem>
          ))}
        </Segmented>
      </div>
      {children}
      {picked?.foot && (
        // The card's foot: how a deploy works here, amber where SOL is real
        <p
          id={footId}
          className="flex items-center gap-xs px-lg py-5 type-body-xs text-subtle"
        >
          <StatusDot variant={picked.foot.isRealSol ? "warning" : "success"} />
          {picked.foot.line}
        </p>
      )}
    </>
  );
};

export default BaseNetworkChoice;
