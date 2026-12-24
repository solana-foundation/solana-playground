import { RiAddLine, RiCloseLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Menu } from "@solana/ui/menu";
import { MessageComposer } from "@solana/ui/message-composer";
import { Tooltip } from "@solana/ui/tooltip";
import type { ReactNode } from "react";
import { useEffect, useId, useRef } from "react";

import { usePickedMenu } from "./use-picked-menu";

/** One thing the assistant reads each turn, named in the composer */
export interface ComposerContextChip {
  label: string;
  /** What exactly is sent, for the tooltip */
  title: string;
  /** The chip's name for a screen reader: what goes with the message, in full */
  spoken: string;
  /** Takes this file out of the context until it is added back; files only */
  remove?: { label: string; run(): void };
}

/** A project file outside the context, offered under + › Add a file */
export interface ComposerAddableFile {
  /** Relative to the project root, as the menu shows it */
  path: string;
  add(): void;
}

/**
 * A chip: what the assistant reads, the quietest text in the box. A phone's
 * 44 px target around a chip drawn 22 px high, and around its remove button,
 * without changing how either is drawn
 */
const CHIP =
  "relative inline-flex h-[22px] items-center gap-1 rounded-full border border-default px-xs type-body-xs text-subtle focus-visible:focus-ring before:absolute before:inset-x-0 before:-inset-y-[11px] before:content-[''] md:before:hidden";
const REMOVE =
  "relative grid place-items-center rounded-full text-subtle transition-colors hover:text-strong focus-visible:focus-ring before:absolute before:-inset-x-1 before:-inset-y-3.5 before:content-[''] md:before:-inset-1.5 [&_svg]:size-icon-xs";

/** A tooltip's popup, as every tooltip of the composer draws it */
const TooltipBody = ({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) => (
  <Tooltip.Portal>
    <Tooltip.Positioner>
      <Tooltip.Popup className={className}>{children}</Tooltip.Popup>
    </Tooltip.Positioner>
  </Tooltip.Portal>
);

/**
 * Where the user writes to the assistant: what it will read, the words, the
 * model and effort, and Send, which turns to Stop while a turn runs and is
 * disabled while nothing can take the message (`sendBlocked`).
 *
 * The input stays editable during a turn; the design system's
 * `MessageComposer` refuses to send while `sending`, so typing ahead cannot
 * start a second turn. The + adds to what the assistant reads: a file to the
 * context (`addable`), or Sources and tools, the head's More entry with the
 * same key. Connect a model is the head's More's and the model button's, not
 * the +'s (Spec 04, "Send is disabled with no model").
 */
export function BaseAssistantComposer({
  chips,
  value,
  onValueChange,
  onSend,
  onStop,
  busy,
  placeholder,
  model,
  effort,
  focusRequest = 0,
  sendBlocked = null,
  onSources,
  addable,
  focusPicked,
}: {
  chips: ComposerContextChip[];
  value: string;
  onValueChange(value: string): void;
  onSend(text: string): void;
  onStop(): void;
  busy: boolean;
  placeholder: string;
  /** The model menu, or the button that opens Connect a model */
  model: ReactNode;
  /** The effort menu, or nothing for a backend without one */
  effort: ReactNode;
  /** Focuses the input whenever it changes; `0` never does, so mounting does not steal focus */
  focusRequest?: number;
  /**
   * Why nothing can take a message now: Send's tooltip and the input's
   * description. Send is `aria-disabled` and Enter does nothing while it is
   * set, except during a turn, when Send is Stop. `null` leaves Send to the
   * design system, which disables it only while the input is empty.
   */
  sendBlocked?: string | null;
  /** Opens Sources and tools in place of the conversation */
  onSources(): void;
  /** The project files outside the context, for + › Add a file */
  addable: ComposerAddableFile[];
  /** Gives focus to what a pick from + opened; `false` when nothing took it */
  focusPicked(): boolean;
}) {
  // The textarea, found from the box: the DS's `Input` keeps its own ref
  const box = useRef<HTMLDivElement>(null);
  const reasonId = useId();
  // During a turn Send is Stop, which nothing blocks
  const blocked = busy ? null : sendBlocked;
  const add = usePickedMenu(focusPicked);
  const focusInput = () => box.current?.querySelector("textarea")?.focus();
  useEffect(() => {
    if (focusRequest === 0) return;
    box.current?.querySelector("textarea")?.focus();
  }, [focusRequest]);

  return (
    // The note under the box is set off from it (10 px) and as quiet as the
    // chips, so it reads as a footnote and not as part of the box
    <div ref={box} className="flex flex-col gap-sm">
      <MessageComposer.Root
        variant="elevated"
        layout="stacked"
        // Effort's word hides when the box is narrow
        className="@container/composer"
        value={value}
        onValueChange={onValueChange}
        sending={busy}
        onStop={onStop}
        // The text as typed: the parent trims what it sends
        onSend={() => {
          if (blocked === null) onSend(value);
        }}
      >
        {chips.length > 0 && (
          <div className="mb-xs flex flex-wrap gap-2xs px-xs pt-1 [grid-area:files]">
            {chips.map((chip) => (
              <Tooltip.Root key={`${chip.label}\n${chip.title}`}>
                {/* Focusable, so the explanation reaches keyboard users too */}
                <Tooltip.Trigger
                  render={
                    <span
                      data-slot="composer-chip"
                      tabIndex={0}
                      className={CHIP}
                    />
                  }
                >
                  {/* The short label is for the eye; a screen reader
                      reads what is sent, in full */}
                  <span aria-hidden="true" className="cap-trim">
                    {chip.label}
                  </span>
                  <span className="sr-only">{chip.spoken}</span>
                  {chip.remove && (
                    <button
                      type="button"
                      aria-label={chip.remove.label}
                      className={REMOVE}
                      onClick={() => {
                        chip.remove?.run();
                        // The button goes with its chip; the input next to
                        // it keeps the keyboard where the user was
                        focusInput();
                      }}
                    >
                      <RiCloseLine aria-hidden="true" />
                    </button>
                  )}
                </Tooltip.Trigger>
                <TooltipBody className="max-w-80 break-all whitespace-pre-wrap">
                  {chip.title}
                </TooltipBody>
              </Tooltip.Root>
            ))}
          </div>
        )}
        <MessageComposer.Input
          aria-label="Message the assistant"
          // Where the user is typing, a screen reader hears why Enter does nothing
          aria-describedby={blocked === null ? undefined : reasonId}
          placeholder={placeholder}
          onKeyDown={(e) => {
            // Escape stops a running turn, as Stop does; the draft stays
            // An Escape that ends an IME composition is the input method's
            if (e.key !== "Escape" || !busy || e.nativeEvent.isComposing) {
              return;
            }
            e.preventDefault();
            onStop();
          }}
        />
        <MessageComposer.Start>
          <Menu.Root open={add.open} onOpenChange={(open) => add.setOpen(open)}>
            <Menu.Trigger
              ref={add.trigger}
              render={
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<RiAddLine aria-hidden="true" />}
                  aria-label="Add context"
                  className="max-md:size-12"
                />
              }
            />
            <Menu.Portal>
              <Menu.Positioner side="top">
                <Menu.Popup className="min-w-48" finalFocus={add.finalFocus}>
                  <Menu.SubmenuRoot>
                    <Menu.SubmenuTrigger>Add a file</Menu.SubmenuTrigger>
                    <Menu.Portal>
                      <Menu.Positioner>
                        <Menu.Popup
                          className="max-h-80 overflow-y-auto"
                          // A letter typed here is the list's typeahead; it
                          // must not reach the + menu's own through the portal
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          {addable.length === 0 ? (
                            <p className="px-sm py-2xs type-body-xs text-subtle">
                              Every file is in the context
                            </p>
                          ) : (
                            addable.map((file) => (
                              <Menu.Item
                                key={file.path}
                                onClick={() => file.add()}
                              >
                                {file.path}
                              </Menu.Item>
                            ))
                          )}
                        </Menu.Popup>
                      </Menu.Positioner>
                    </Menu.Portal>
                  </Menu.SubmenuRoot>
                  <Menu.Item onClick={() => add.pick(onSources)}>
                    Sources and tools
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
          {model}
          {effort}
        </MessageComposer.Start>
        <MessageComposer.End>
          {blocked === null ? (
            <MessageComposer.Send className="max-md:size-12" />
          ) : (
            <Tooltip.Root>
              {/* Disabled but focusable: a disabled button takes no focus
                  and fires no pointer events, so its tooltip would never
                  open. The send is refused above */}
              <Tooltip.Trigger
                render={
                  <MessageComposer.Send
                    disabled
                    focusableWhenDisabled
                    className="max-md:size-12"
                  />
                }
              />
              <TooltipBody>{blocked}</TooltipBody>
            </Tooltip.Root>
          )}
        </MessageComposer.End>
        {blocked !== null && (
          <span id={reasonId} className="sr-only">
            {blocked}
          </span>
        )}
      </MessageComposer.Root>
      <p className="px-1 text-center type-body-xs text-subtle">
        Nothing is written to your project without your click
      </p>
    </div>
  );
}
