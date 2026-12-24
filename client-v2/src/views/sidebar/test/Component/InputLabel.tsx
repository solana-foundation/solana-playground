import { Badge } from "@solana/ui/badge";
import type { FC } from "react";

interface InputLabelProps {
  name: string;
  type: string;
  isMut?: boolean;
  isSigner?: boolean;
}

/**
 * An input's name in mono, its type quiet beside it, then what the account
 * may do as neutral tags: `mut` and `signer` are facts about the account,
 * not warnings, so they take no colour.
 */
const InputLabel: FC<React.PropsWithChildren<InputLabelProps>> = ({
  name,
  type,
  isMut,
  isSigner,
}) => (
  <div className="mb-2xs flex flex-wrap items-baseline gap-x-xs gap-y-1">
    <span className="type-mono-xs text-strong">{name}</span>
    {type && (
      <span data-slot="input-type" className="type-mono-xs text-subtle">
        {type}
      </span>
    )}
    {isMut && (
      <Badge data-slot="tag" tone="neutral">
        mut
      </Badge>
    )}
    {isSigner && (
      <Badge data-slot="tag" tone="neutral">
        signer
      </Badge>
    )}
  </div>
);

export default InputLabel;
