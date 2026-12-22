import { RiKey2Fill, RiKey2Line } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import type { ReactNode } from "react";

import { networkInSentence, UNKNOWN_NETWORK } from "@/constants";

const KeyIcon = icon(RiKey2Line, RiKey2Fill);

export interface BaseBackupLineProps {
  cluster: string | null;
  /**
   * The Save keypair button, a small raised `Button`: one that saves the key the
   * page holds, or under the key origin the key page's own, which saves on
   * its own click
   */
  save: ReactNode;
  onDismiss: () => void;
}

/** Under a deploy result: the program is tied to this browser's Playground wallet */
const BaseBackupLine = ({ cluster, save, onDismiss }: BaseBackupLineProps) => (
  <Alert.Root
    tone="info"
    role="note"
    data-slot="callout"
    aria-label="Keypair backup"
  >
    <KeyIcon aria-hidden />
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <Alert.Description className="type-body-sm">
        Your program on {networkInSentence(cluster) ?? UNKNOWN_NETWORK} is tied
        to this browser's Playground wallet. Save the keypair so you can update
        it from another browser.
      </Alert.Description>
      <div className="mt-xs flex flex-wrap gap-2xs">
        {save}
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          Not now
        </Button>
      </div>
    </div>
  </Alert.Root>
);

export default BaseBackupLine;
