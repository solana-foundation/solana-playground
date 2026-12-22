import { Button } from "@solana/ui/button";
import { Dialog } from "@solana/ui/dialog";

import { AsyncButton } from "@/shared/ds/async-button";
import { ignoreSwipe } from "@/shared/ds/ignore-swipe";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

interface StartOverDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The tutorial's name, in the question */
  name: string;
  /** Steps passed so far, which the question names */
  passed?: number;
  /** Starts over; the dialog stays open, its button busy, until it settles */
  onConfirm: () => Promise<void>;
}

/** What starting over clears, in the prototype's words */
const startOverText = (passed: number) => {
  if (passed === 0) {
    return "Your progress and the code written so far will be cleared.";
  }
  const steps =
    passed === 1 ? "Your passed step" : `Your ${passed} passed steps`;
  return `${steps} and the code you applied will be cleared.`;
};

/** Starting over clears progress, so it asks first, as the prototype does */
const StartOverDialog = ({
  open,
  onOpenChange,
  name,
  passed = 0,
  onConfirm,
}: StartOverDialogProps) => (
  <Dialog.Root open={open} onOpenChange={ignoreSwipe(onOpenChange)}>
    <Dialog.Portal>
      <Dialog.Backdrop />
      <Dialog.Popup size="sm">
        <Dialog.Header close={false}>
          <Dialog.Title>Start {name} over?</Dialog.Title>
          <Dialog.Description>{startOverText(passed)}</Dialog.Description>
        </Dialog.Header>
        <Dialog.Footer layout="end">
          <Dialog.Close render={<Button variant="secondary" />}>
            Cancel
          </Dialog.Close>
          <AsyncButton
            variant="danger"
            onClick={async () => {
              await onConfirm();
              onOpenChange(false);
            }}
            onError={reportButtonFailure("start over")}
          >
            Start over
          </AsyncButton>
        </Dialog.Footer>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
);

export default StartOverDialog;

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("widgets/tutorial-frame/ui/StartOverDialog", () => {
    it("names what starting over clears, by the steps passed", () => {
      expect(startOverText(0)).toBe(
        "Your progress and the code written so far will be cleared."
      );
      expect(startOverText(1)).toBe(
        "Your passed step and the code you applied will be cleared."
      );
      expect(startOverText(3)).toBe(
        "Your 3 passed steps and the code you applied will be cleared."
      );
    });
  });
}
