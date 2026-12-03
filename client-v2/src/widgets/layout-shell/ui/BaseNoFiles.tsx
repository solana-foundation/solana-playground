import { RiFileAddFill, RiFileAddLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";

import { AsyncButton } from "@/shared/ds/async-button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/shared/ds/empty";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

const FileAddIcon = icon(RiFileAddLine, RiFileAddFill);

export interface BaseNoFilesProps {
  /** Shows Files and starts a new file there */
  onAddFile: () => Promise<void>;
  /** Opens New project's templates */
  onStartProject: () => void;
}

/**
 * What the editor shows when the project has no file at all (Spec 08's
 * EMPTY-13), in No file open's place and look: Show files would open an
 * empty column, so the way on is to add a file or start from a template.
 */
const BaseNoFiles = ({ onAddFile, onStartProject }: BaseNoFilesProps) => (
  // Spaced by group: the icon over the title, the title and its line a
  // tight pair (4 px), the actions set off from them
  // Below 768 px the actions pin to the foot, full width, the primary
  // nearest the thumb, as StageEmpty's do (Spec 08, EMPTY-13)
  <Empty data-ds className="relative h-full gap-2xl">
    <EmptyHeader className="gap-1">
      <EmptyMedia variant="icon">
        <FileAddIcon aria-hidden />
      </EmptyMedia>
      {/* A clear step above the line, as the catalog's no-match title */}
      <EmptyTitle role="heading" aria-level={2} className="type-heading-lg">
        This project has no files
      </EmptyTitle>
      <EmptyDescription>
        Add a file to start, or start from a template.
      </EmptyDescription>
    </EmptyHeader>
    <EmptyContent className="flex-row flex-wrap justify-center gap-2xs max-md:absolute max-md:inset-x-0 max-md:bottom-0 max-md:max-w-none max-md:flex-col-reverse max-md:flex-nowrap max-md:items-stretch max-md:px-lg max-md:pb-lg">
      <AsyncButton
        variant="primary"
        onClick={onAddFile}
        onError={reportButtonFailure("add a file")}
      >
        Add a file
      </AsyncButton>
      <Button type="button" variant="tertiary" onClick={onStartProject}>
        Start a project
      </Button>
    </EmptyContent>
  </Empty>
);

export default BaseNoFiles;
