import { RiAlertFill } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { Button } from "@solana/ui/button";
import { Dialog } from "@solana/ui/dialog";
import type { FC } from "react";
import { useRef } from "react";

import { ignoreSwipe } from "@/shared/ds/ignore-swipe";
// TODO(B1): the design system's CodeBlock; the old kit's draws until it lands
import {
  CodeBlock,
  CodeBlockContent,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/shared/ui/code-block";

import { countHidden, linesOf, partsOf } from "../lib/hidden-chars";
import type { DocsLink } from "../lib/link";

export interface BaseRunConfirmProps {
  /** The link whose code is about to run for the first time, or none */
  link?: Pick<DocsLink, "name" | "code" | "from">;
  /** A phone draws the modal frame's foot: no Cancel, Run across it */
  isPhone?: boolean;
  onRun: () => void;
  /** Cancel, the close button, Escape and a click outside */
  onCancel: () => void;
}

const hostOf = (from: string) => new URL(from).hostname;

/**
 * Asked before the first Run of code a docs link opened. A link is anyone's
 * to write, so the dialog shows its code and says the source is only what the
 * link claims. Cancel takes the focus, so Enter runs nothing.
 */
const BaseRunConfirm: FC<BaseRunConfirmProps> = ({
  link,
  isPhone = false,
  onRun,
  onCancel,
}) => {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const hidden = link ? countHidden(link.code) : 0;
  return (
    <Dialog.Root
      open={!!link}
      onOpenChange={ignoreSwipe((isOpen) => !isOpen && onCancel())}
    >
      {link && (
        <Dialog.Portal>
          <Dialog.Backdrop />
          <Dialog.Popup
            id="client-run-confirm"
            size="lg"
            // Cancel takes the focus, so Enter runs nothing; a phone has none
            initialFocus={isPhone ? undefined : cancelRef}
          >
            <div>
              <Dialog.Header>
                <Dialog.Title>Run code from a link?</Dialog.Title>
                <Dialog.Description>
                  {link.from
                    ? `The link says this code comes from ${hostOf(
                        link.from
                      )}. Playground can't check that.`
                    : "Playground can't check where this code came from."}{" "}
                  It runs with your Playground wallet and can sign transactions
                  with it. Read it before you run it.
                </Dialog.Description>
              </Dialog.Header>
              {hidden > 0 && (
                <Alert.Root tone="warning" data-slot="callout" role="alert">
                  <RiAlertFill aria-hidden />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <Alert.Title data-slot="callout-title">
                      {hidden === 1
                        ? "1 hidden or direction-changing character"
                        : `${hidden} hidden or direction-changing characters`}
                    </Alert.Title>
                    <Alert.Description>
                      They can make code read differently from what runs, so
                      each is shown as its code, such as U+202E.
                    </Alert.Description>
                  </div>
                </Alert.Root>
              )}
              <CodeBlock>
                <CodeBlockHeader>
                  <CodeBlockTitle>{link.name}</CodeBlockTitle>
                </CodeBlockHeader>
                <CodeBlockContent className="max-h-[50dvh] overflow-y-auto">
                  {linesOf(link.code).map((line, index) => (
                    // Wrapped, so a crafted line cannot hide its end past the
                    // right edge: at spaces first, inside a word only when it
                    // cannot fit, continuing under the code, not the gutter
                    <CodeBlockLine
                      // eslint-disable-next-line react/no-array-index-key -- a line has no identity beyond its place in the file
                      key={index}
                      className="-indent-9 pl-9 whitespace-pre-wrap [overflow-wrap:anywhere]"
                    >
                      {partsOf(line).map((part, at) =>
                        "hidden" in part ? (
                          <mark
                            // eslint-disable-next-line react/no-array-index-key -- a part has no identity beyond its place in the line
                            key={at}
                            className="rounded-item bg-danger-muted px-0.5 text-danger"
                          >
                            {part.hidden}
                          </mark>
                        ) : (
                          part.text
                        )
                      )}
                    </CodeBlockLine>
                  ))}
                </CodeBlockContent>
              </CodeBlock>
            </div>
            <Dialog.Footer layout="end">
              {!isPhone && (
                <Button
                  ref={cancelRef}
                  type="button"
                  variant="secondary"
                  onClick={onCancel}
                >
                  Cancel
                </Button>
              )}
              <Button type="button" onClick={onRun}>
                Run
              </Button>
            </Dialog.Footer>
          </Dialog.Popup>
        </Dialog.Portal>
      )}
    </Dialog.Root>
  );
};

export default BaseRunConfirm;
