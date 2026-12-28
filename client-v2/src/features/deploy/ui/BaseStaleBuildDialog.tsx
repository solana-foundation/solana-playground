import { Button } from "@solana/ui/button";
import { Dialog } from "@solana/ui/dialog";

import { ignoreSwipe } from "@/shared/ds/ignore-swipe";

export interface BaseStaleBuildDialogProps {
  open: boolean;
  /** `true` deploys the last good build; closing the dialog is `false` */
  onAnswer: (deploy: boolean) => void;
}

/** Asked before a deploy whose last build failed */
const BaseStaleBuildDialog = ({
  open,
  onAnswer,
}: BaseStaleBuildDialogProps) => (
  <Dialog.Root
    open={open}
    onOpenChange={ignoreSwipe((next) => !next && onAnswer(false))}
  >
    <Dialog.Portal>
      <Dialog.Backdrop />
      <Dialog.Popup size="sm">
        <div>
          <Dialog.Header>
            <Dialog.Title>The last build failed</Dialog.Title>
            <Dialog.Description>
              Deploy the last good build? It does not include your latest
              changes.
            </Dialog.Description>
          </Dialog.Header>
        </div>
        <Dialog.Footer>
          <Button variant="secondary" onClick={() => onAnswer(false)}>
            Cancel
          </Button>
          <Button onClick={() => onAnswer(true)}>Deploy last build</Button>
        </Dialog.Footer>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
);

export default BaseStaleBuildDialog;
