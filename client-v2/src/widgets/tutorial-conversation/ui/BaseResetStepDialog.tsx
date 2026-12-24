import { Button } from "@solana/ui/button";
import { Dialog } from "@solana/ui/dialog";

import { ignoreSwipe } from "@/shared/ds/ignore-swipe";

interface BaseResetStepDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The file the card names, in the question */
  file: string;
  /** Restarts the step; only a confirmed Reset reaches it */
  onConfirm: () => void;
}

/**
 * Reset throws away the learner's own lines, so it asks first, as Start over
 * does in the frame's head (`StartOverDialog`, another widget's)
 */
const BaseResetStepDialog = ({
  open,
  onOpenChange,
  file,
  onConfirm,
}: BaseResetStepDialogProps) => (
  <Dialog.Root open={open} onOpenChange={ignoreSwipe(onOpenChange)}>
    <Dialog.Portal>
      <Dialog.Backdrop />
      <Dialog.Popup size="sm">
        <Dialog.Header close={false}>
          <Dialog.Title>Reset {file} to this step&apos;s start?</Dialog.Title>
          <Dialog.Description>
            The lines you added go, and this step plays again from its start.
          </Dialog.Description>
        </Dialog.Header>
        <Dialog.Footer layout="end">
          <Dialog.Close render={<Button variant="secondary" />}>
            Cancel
          </Dialog.Close>
          <Button
            variant="danger"
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
          >
            Reset
          </Button>
        </Dialog.Footer>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
);

export default BaseResetStepDialog;
