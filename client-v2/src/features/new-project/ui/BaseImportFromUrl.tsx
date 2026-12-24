import { RiAttachmentLine, RiGithubFill } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Field } from "@solana/ui/field";
import { useId } from "react";

import { AsyncButton } from "@/shared/ds/async-button";
import { InputGroup, InputGroupInput } from "@/shared/ds/input-group";
import { useIsMobile } from "@/shared/lib/hooks/use-mobile";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

/**
 * The field at the button's height, as the name field above it: the input's
 * scale ends at `lg`, so the last step is set inline from the control
 * scale's `xl`
 */
const XL_FIELD = { height: "var(--size-control-xl)" } as const;

/** Where an import stands. `importing` locks the field and the button */
export type UrlImport =
  | { state: "idle" }
  | { state: "importing" }
  | { state: "failed"; error: string };

export interface BaseImportFromUrlProps {
  url: string;
  onUrl: (url: string) => void;
  status: UrlImport;
  onImport: () => void;
  /** Something else on the page runs: Import waits, the field stays */
  held?: boolean;
  autoFocus?: boolean;
  /** Opens the file import; it resolves once that dialog closes */
  onImportFiles: () => Promise<unknown>;
}

/**
 * Import from GitHub, as a section of its own under Start from scratch: a GitHub
 * repo or gist link and Import, with what went wrong under the field, then a
 * link to import files from this computer. Import is a secondary button, so
 * New project stays the one accent on the page.
 */
const BaseImportFromUrl = ({
  url,
  onUrl,
  status,
  onImport,
  held = false,
  autoFocus,
  onImportFiles,
}: BaseImportFromUrlProps) => {
  const isImporting = status.state === "importing";
  const error = status.state === "failed" ? status.error : undefined;
  const canImport = !isImporting && !held && url.trim() !== "";
  const urlId = useId();
  // A phone takes the next size down for the field and the button
  const isPhone = useIsMobile();

  return (
    // No container: it sits on the page under an "or" line, so nothing here
    // looks like a card that opens
    <section className="flex flex-col gap-lg">
      <h2 className="type-heading-md text-strong">
        <label htmlFor={urlId}>Import from GitHub</label>
      </h2>

      <div className="flex flex-col gap-md">
        <Field.Root invalid={error !== undefined} className="min-w-0">
          <InputGroup
            size={isPhone ? "md" : "lg"}
            style={isPhone ? undefined : XL_FIELD}
          >
            <RiGithubFill aria-hidden />
            <InputGroupInput
              id={urlId}
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              autoFocus={autoFocus}
              value={url}
              placeholder="Paste a GitHub repo or gist link"
              disabled={isImporting}
              onChange={(e) => onUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && canImport) onImport();
              }}
            />
          </InputGroup>
          <Field.Error match={error !== undefined} role="alert">
            {error}
          </Field.Error>
        </Field.Root>
        <Button
          type="button"
          variant="secondary"
          size={isPhone ? "md" : "xl"}
          className="w-full"
          disabled={!canImport}
          aria-busy={isImporting || undefined}
          loading={isImporting}
          onClick={onImport}
        >
          {isImporting ? "Importing…" : "Import"}
        </Button>
      </div>

      {/* The quietest of the three: Import above stays the section's button */}
      <AsyncButton
        type="button"
        variant="ghost"
        size={isPhone ? "lg" : "sm"}
        className="self-start"
        startIcon={<RiAttachmentLine aria-hidden />}
        disabled={isImporting || held}
        onClick={onImportFiles}
        onError={reportButtonFailure("open the file import")}
      >
        Import files
      </AsyncButton>
    </section>
  );
};

export default BaseImportFromUrl;
