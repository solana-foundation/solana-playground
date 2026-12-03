import { RiAlertFill } from "@remixicon/react";
import { MessageComposer } from "@solana/ui/message-composer";
import type { ReactNode } from "react";

interface HomeComposerProps {
  /** The question typed, handed to the assistant panel */
  onAsk: (text: string) => void;
  /** A line inside the box, over the input: the phone's library count and Browse */
  banner?: ReactNode;
  /**
   * What a send will need while no model can answer this user, such as a
   * sign-in, said beside Send before anything is typed
   */
  sendHint?: string;
}

/**
 * The ask box on Home: a real input, as it looks. Send hands the question to
 * the assistant panel, which asks for a sign-in or a key there if it needs
 * one and keeps the question in its composer meanwhile. It was a button drawn
 * as an input, which read as broken to a user who could not type in it
 * (user feedback, 25 Nov). The DS composer clears itself after a send, and
 * holds Send off while the box is empty.
 *
 * `lg` and stacked: it leads the page, the text over its row of controls.
 */
const HomeComposer = ({ onAsk, banner, sendHint }: HomeComposerProps) => (
  <MessageComposer.Root
    size="lg"
    layout="stacked"
    onSend={({ text }) => onAsk(text)}
  >
    {banner ? (
      <div className="flex items-center gap-md pb-xs [grid-area:files]">
        {banner}
      </div>
    ) : undefined}
    <MessageComposer.Input
      aria-label="Ask the assistant"
      placeholder="Ask anything…"
    />
    {sendHint !== undefined && (
      <MessageComposer.Start>
        {/* `sendHint` is the signal; one line fits both reasons (signed out,
            no key), and it says what the user must do */}
        <span className="flex items-center gap-2xs ps-xs type-body-xs text-subtle">
          <RiAlertFill
            aria-hidden
            className="size-icon-sm shrink-0 text-warning"
          />
          Add an API key to ask an AI model
        </span>
      </MessageComposer.Start>
    )}
    <MessageComposer.Send />
  </MessageComposer.Root>
);

export default HomeComposer;
