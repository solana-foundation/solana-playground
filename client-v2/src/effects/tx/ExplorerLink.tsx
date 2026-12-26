import { RiExternalLinkLine } from "@remixicon/react";
import { Link } from "@solana/ui/link";
import type { FC } from "react";

import { shortKey } from "@/shared/lib/short-key";

import { useBlockExplorer } from "../../hooks";

interface ExplorerLinkProps {
  txHash: string;
}

export const ExplorerLink: FC<React.PropsWithChildren<ExplorerLinkProps>> = ({
  txHash,
}) => {
  const blockExplorer = useBlockExplorer();

  return (
    <div className="flex items-center gap-xs">
      <span className="text-subtle">Transaction sent</span>
      {/* The signature and its arrow stay on one line: the toast is narrow,
        and a shrinking flex item would wrap the arrow under the text */}
      <Link
        href={blockExplorer.getTxUrl(txHash)}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Open ${shortKey(txHash)} on ${blockExplorer.name}`}
        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap"
      >
        {shortKey(txHash)}
        <RiExternalLinkLine aria-hidden="true" className="size-icon-sm" />
      </Link>
    </div>
  );
};
