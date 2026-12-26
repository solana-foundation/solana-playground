import { RiAlertFill, RiUploadLine } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { Button } from "@solana/ui/button";
import { Collapsible } from "@solana/ui/collapsible";
import { Dialog } from "@solana/ui/dialog";
import { FileUpload } from "@solana/ui/file-upload";
import { Input } from "@solana/ui/input";
import { useEffect, useState } from "react";

import { CopyButton } from "@/shared/ds/copy-button";
import { ignoreSwipe } from "@/shared/ds/ignore-swipe";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

/** The line under the field or the drop zone after an action */
export type KeypairNote =
  | "changed"
  | "invalid"
  | "removed"
  | "refused"
  | undefined;

export interface BaseProgramKeypairProps {
  /** The id a deploy goes to: the custom id, else the keypair's; undefined with neither */
  programId: string | undefined;
  hasKeypair: boolean;
  /** A custom program id overrides the keypair's */
  customId: boolean;
  /** The custom id differs from the keypair's, so a first deploy refuses */
  mismatch: boolean;
  note: KeypairNote;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The dialog that asks before the keypair is replaced is open */
  confirming: boolean;
  /** What the dialog asks about: a new keypair, or an imported file's */
  replacing: "new" | "import";
  /** A deploy is running and reads the keypair again for its last transaction */
  held: boolean;
  onNew: () => void;
  onConfirmNew: () => void;
  onCancelNew: () => void;
  /** "Save keypair" in the dialog: downloads the keypair about to be replaced */
  onSaveOld: () => void;
  onImport: (file: File) => void;
  onExport: () => void;
  /** The field's text changed: a note about the last press is stale */
  onEdit: () => void;
  /** "Change program id" with the field's text, trimmed */
  onChangeId: (text: string) => void;
  onRemoveCustomId: () => void;
}

const FIELD_NOTES = {
  changed: { text: "Program id changed", error: false },
  invalid: { text: "Not a valid public key", error: true },
  removed: { text: "Custom id removed", error: false },
} as const;

const REFUSED =
  "That file is not a program keypair: expected the 64-number JSON the Solana CLI writes.";

const SYNC_NOTE =
  "When you are signed in, your account stores this keypair, so the program id is the same on every device.";

const MISMATCH =
  "This program id does not match the program keypair. A first deploy needs the keypair for this id: import it, remove the custom id, or create a new keypair.";

/**
 * The legacy sidebar's program id controls, folded as the last row of the
 * Deploy stage's facts: "Program id" and the id, a press away from its field
 * and keypair actions. Every control is quiet: Deploy is the stage's one
 * accent action.
 */
const BaseProgramKeypair = (p: BaseProgramKeypairProps) => {
  const [text, setText] = useState(p.programId ?? "");
  // The drop zone keeps no file. FileUpload empties its input when this
  // changes, so a new empty array after each accepted file lets the same one
  // be picked again; a file of the wrong type it lets go of itself
  const [noFiles, setNoFiles] = useState<File[]>([]);
  // A new id (a build's first keypair, an import, a change) replaces the
  // text, as the legacy field did; typing alone does not
  useEffect(() => setText(p.programId ?? ""), [p.programId]);
  const edited = text.trim() !== (p.programId ?? "");
  // A green "changed" beside the mismatch warning would contradict it
  const fieldNote =
    p.note && p.note !== "refused" && !(p.note === "changed" && p.mismatch)
      ? FIELD_NOTES[p.note]
      : undefined;

  return (
    <section aria-label="Program id" className="flex w-full flex-col">
      <Collapsible.Root
        open={p.open}
        onOpenChange={(open) => p.onOpenChange(open)}
      >
        {/* A row of the stage's summary: the name at the left, the id and
            the fold's mark (the trigger's own chevron) at the right; named
            "Program id" alone, so the id is read once, in the field */}
        <Collapsible.Trigger
          aria-label="Program id"
          className="min-h-10 w-full justify-between gap-lg rounded-none px-lg py-xs type-body-xs"
        >
          <span className="shrink-0 whitespace-nowrap">Program id</span>
          {p.programId && (
            <code
              className="min-w-0 flex-1 truncate text-end type-mono-sm text-strong"
              title={p.programId}
            >
              {p.programId}
            </code>
          )}
        </Collapsible.Trigger>
        <Collapsible.Panel>
          {/* The padding and the edge sit inside the panel, which animates
              its height: closed, the card ends at the row */}
          <div className="flex flex-col gap-md border-t border-separator px-lg py-md text-start">
            {p.mismatch && (
              <Alert.Root
                tone="warning"
                role="alert"
                data-slot="callout"
                aria-label="Program id mismatch"
              >
                <RiAlertFill aria-hidden />
                <Alert.Description className="type-body-sm">
                  {MISMATCH}
                </Alert.Description>
              </Alert.Root>
            )}
            <div className="flex flex-col gap-2xs">
              <div className="flex items-center gap-2xs">
                <Input
                  aria-label="Program id"
                  className="type-mono-sm"
                  placeholder="Your program's public key"
                  value={text}
                  onChange={(e) => {
                    setText(e.target.value);
                    p.onEdit();
                  }}
                  disabled={p.held}
                  spellCheck={false}
                  autoComplete="off"
                />
                <CopyButton
                  value={text}
                  label="Copy the program id"
                  onError={reportButtonFailure("copy the program id")}
                />
              </div>
              <p className="type-body-xs text-subtle">
                Only the upgrade authority can upgrade the program.
              </p>
              {/* HOO-2881: sync stores the keypair unencrypted on purpose, and
                  says so; it can claim the address only until the first deploy */}
              <p className="type-body-xs text-subtle">{SYNC_NOTE}</p>
              {fieldNote && (
                <p
                  role="status"
                  className={
                    fieldNote.error
                      ? "type-body-xs text-danger"
                      : "type-body-xs text-success"
                  }
                >
                  {fieldNote.text}
                </p>
              )}
              {edited && (
                <Button
                  size="sm"
                  variant="tertiary"
                  className="self-start"
                  disabled={p.held}
                  onClick={() => p.onChangeId(text.trim())}
                >
                  Change program id
                </Button>
              )}
            </div>
            {/* The actions on the id itself, one row, one quiet variant */}
            <div className="flex flex-wrap gap-2xs">
              {p.customId && (
                <Button
                  size="sm"
                  variant="tertiary"
                  disabled={p.held}
                  onClick={p.onRemoveCustomId}
                >
                  Remove custom id
                </Button>
              )}
              <Button
                size="sm"
                variant="tertiary"
                disabled={p.held}
                onClick={p.onNew}
              >
                New keypair
              </Button>
              {p.hasKeypair && !p.customId && (
                <Button size="sm" variant="tertiary" onClick={p.onExport}>
                  Export keypair
                </Button>
              )}
            </div>
            {/* Every file reaches `onImport`, as a drop always did: the
                import itself says when one is not a keypair */}
            <FileUpload.Root
              data-slot="drop-zone"
              aria-label="Import keypair"
              accept=".json,application/json"
              disabled={p.held}
              value={noFiles}
              onValueChange={(files) => {
                setNoFiles([]);
                if (files[0]) p.onImport(files[0]);
              }}
              onFileReject={(rejected) =>
                rejected[0]?.reasons.includes("type") &&
                p.onImport(rejected[0].file)
              }
            >
              <FileUpload.Dropzone className="py-xl">
                <RiUploadLine aria-hidden />
                <span className="type-body-sm-strong text-strong">
                  Drop a program keypair here
                </span>
                <span className="type-body-xs text-subtle">
                  or press to choose a .json file
                </span>
              </FileUpload.Dropzone>
            </FileUpload.Root>
            {p.note === "refused" && (
              <p role="alert" className="type-body-xs text-danger">
                {REFUSED}
              </p>
            )}
          </div>
        </Collapsible.Panel>
      </Collapsible.Root>
      <Dialog.Root
        open={p.confirming && !p.held}
        onOpenChange={ignoreSwipe((open) => !open && p.onCancelNew())}
      >
        <Dialog.Portal>
          <Dialog.Backdrop />
          <Dialog.Popup size="sm">
            <div>
              <Dialog.Header>
                <Dialog.Title>
                  {p.replacing === "import"
                    ? "Replace the program keypair?"
                    : "Create a new program keypair?"}
                </Dialog.Title>
                <Dialog.Description>
                  {p.replacing === "import"
                    ? "The keypair from the file takes this program's place."
                    : "This will create a brand new keypair for your program."}
                  {p.customId && " It also removes the custom program id."}
                </Dialog.Description>
              </Dialog.Header>
              <Alert.Root tone="warning" role="alert" data-slot="callout">
                <RiAlertFill aria-hidden />
                <Alert.Description className="type-body-sm">
                  The old keypair will be lost if you don&apos;t save it.
                </Alert.Description>
              </Alert.Root>
            </div>
            <Dialog.Footer>
              {p.hasKeypair && (
                <Button variant="secondary" onClick={p.onSaveOld}>
                  Save keypair
                </Button>
              )}
              <Button onClick={p.onConfirmNew}>
                {p.replacing === "import" ? "Replace" : "Generate"}
              </Button>
            </Dialog.Footer>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
};

export default BaseProgramKeypair;
