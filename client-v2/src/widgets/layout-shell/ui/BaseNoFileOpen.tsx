import { RiFileCodeFill, RiFileCodeLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";

import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/shared/ds/empty";

const FileCodeIcon = icon(RiFileCodeLine, RiFileCodeFill);

export interface BaseNoFileOpenProps {
  /** Opens the Files column, or the Files page on a phone */
  onShowFiles: () => void;
}

/**
 * What the editor shows with every tab closed (Spec 11, "No file open"): the
 * project stays open, and the one way on is to pick a file from Files.
 */
const BaseNoFileOpen = ({ onShowFiles }: BaseNoFileOpenProps) => (
  <Empty data-ds className="h-full">
    <EmptyHeader>
      <EmptyMedia variant="icon">
        <FileCodeIcon aria-hidden />
      </EmptyMedia>
      <EmptyTitle role="heading" aria-level={2}>
        No file open
      </EmptyTitle>
    </EmptyHeader>
    <EmptyContent>
      <Button type="button" variant="tertiary" onClick={onShowFiles}>
        Show files
      </Button>
    </EmptyContent>
  </Empty>
);

export default BaseNoFileOpen;
