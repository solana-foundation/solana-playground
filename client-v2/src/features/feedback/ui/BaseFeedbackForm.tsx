import { RiExternalLinkLine } from "@remixicon/react";
import { Dialog } from "@solana/ui/dialog";
import { Field } from "@solana/ui/field";
import { Input } from "@solana/ui/input";
import { Link } from "@solana/ui/link";
import { Textarea } from "@solana/ui/textarea";
import type { FormEvent, RefObject } from "react";
import { useRef } from "react";

import { AsyncButton } from "@/shared/ds/async-button";
import { ignoreSwipe } from "@/shared/ds/ignore-swipe";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import type { GithubLink } from "../lib/github-links";
import { GITHUB_LINKS } from "../lib/github-links";
import type { FeedbackDraft, SendStatus } from "../model/use-feedback-form";
import { BaseStarRating } from "./BaseStarRating";

/** Sentry drops an oversized event, and breadcrumbs add to its size */
export const MESSAGE_MAX_LENGTH = 4096;
/** An X handle is at most 15 characters, plus an optional @ */
export const CONTACT_MAX_LENGTH = 16;

export interface BaseFeedbackFormProps {
  open: boolean;
  /** `failed` shows its alert inside the modal, where the user is reading, not in a toast that times out */
  send: SendStatus;
  /** Held outside, so a closed form gets it back */
  draft: FeedbackDraft;
  onDraftChange: (draft: FeedbackDraft) => void;
  onOpenChange: (open: boolean) => void;
  onSubmit: () => void;
  onGithub: (link: GithubLink) => void;
  /** The modal opens from a menu item, not a trigger of its own, so focus goes here on close */
  returnFocusTo?: RefObject<HTMLElement | null>;
}

/**
 * The feedback modal, the design system's `Dialog`: a dialog on a wide
 * screen, a bottom sheet on a phone. Its own Base UI portal makes it a
 * design-system area.
 */
export const BaseFeedbackForm = ({
  open,
  send,
  draft,
  onDraftChange,
  onOpenChange,
  onSubmit,
  onGithub,
  returnFocusTo,
}: BaseFeedbackFormProps) => {
  const sending = send === "sending";
  const message = useRef<HTMLTextAreaElement>(null);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // The busy Submit stays focusable, so Enter in a field still submits the
    // form; the old kit's disabled Submit held a second send off
    if (sending) return;
    // `required` accepts a message of only spaces; refuse it as the browser refuses an empty one
    if (!draft.message.trim()) {
      message.current?.setCustomValidity("Write your feedback first");
      message.current?.reportValidity();
      return;
    }
    onSubmit();
  };

  return (
    <Dialog.Root open={open} onOpenChange={ignoreSwipe(onOpenChange)}>
      <Dialog.Portal>
        <Dialog.Backdrop />
        <Dialog.Popup
          size="md"
          // The dialog would focus its first button, the close cross; the message is what the user came to write
          initialFocus={message}
          finalFocus={() => returnFocusTo?.current ?? true}
        >
          <Dialog.Header close>
            <Dialog.Title>Give feedback</Dialog.Title>
            <Dialog.Description>
              Something missing, or an idea to share? Tell us below.
            </Dialog.Description>
          </Dialog.Header>
          <form onSubmit={submit} className="contents">
            <div className="flex flex-col gap-lg">
              <BaseStarRating
                value={draft.rating}
                onChange={(rating) => onDraftChange({ ...draft, rating })}
                disabled={sending}
              />
              <Field.Root>
                <Field.Label>Feedback</Field.Label>
                <Textarea
                  // The design system types its Textarea's ref as an input's
                  ref={message as unknown as RefObject<HTMLInputElement>}
                  id="feedback-message"
                  name="message"
                  required
                  maxLength={MESSAGE_MAX_LENGTH}
                  rows={5}
                  value={draft.message}
                  onChange={(event) => {
                    event.target.setCustomValidity("");
                    onDraftChange({ ...draft, message: event.target.value });
                  }}
                  // A send clears the draft when it succeeds, so text typed meanwhile would be lost
                  readOnly={sending}
                  className="resize-none"
                />
              </Field.Root>
              <Field.Root>
                <Field.Label>
                  X handle <span className="text-subtle">(optional)</span>
                </Field.Label>
                <Input
                  id="feedback-contact"
                  name="contact"
                  maxLength={CONTACT_MAX_LENGTH}
                  value={draft.contact}
                  onChange={(event) =>
                    onDraftChange({ ...draft, contact: event.target.value })
                  }
                  readOnly={sending}
                />
                <Field.Description>
                  So we can reach you if we have a question
                </Field.Description>
              </Field.Root>
              {send === "failed" && (
                <p role="alert" className="type-body-sm text-danger">
                  Could not send feedback. Try again, or use the GitHub links
                  below.
                </p>
              )}
            </div>
            <Dialog.Footer layout="split">
              <p className="type-body-xs text-subtle">
                Prefer GitHub?{" "}
                <GithubAnchor link="idea" onGithub={onGithub}>
                  Suggest an idea
                </GithubAnchor>{" "}
                or{" "}
                <GithubAnchor link="bug" onGithub={onGithub}>
                  report a bug
                </GithubAnchor>
              </p>
              <AsyncButton
                type="submit"
                variant="primary"
                loading={sending}
                onError={reportButtonFailure("send your feedback")}
              >
                Submit
              </AsyncButton>
            </Dialog.Footer>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

const GithubAnchor = ({
  link,
  onGithub,
  children,
}: {
  link: GithubLink;
  onGithub: (link: GithubLink) => void;
  children: string;
}) => (
  <Link
    href={GITHUB_LINKS[link]}
    target="_blank"
    rel="noopener noreferrer"
    color="brand"
    onClick={() => onGithub(link)}
  >
    {children}
    <RiExternalLinkLine
      aria-hidden="true"
      className="ms-0.5 inline size-icon-xs"
    />
  </Link>
);
