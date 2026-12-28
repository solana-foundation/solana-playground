import { RiSearchLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";

import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/shared/ds/empty";

export interface BaseNoMatchProps {
  /** The list's things, plural and lowercase: "tutorials", "programs" */
  label: string;
  query: string;
  /** Empties the search field, so the whole list shows again */
  onClear: () => void;
}

/**
 * A search that matched nothing (Spec 08's EMPTY-09), never a load
 * failure's red (NET-07). Set as most search pages set it (NotebookLM,
 * Revolut, Relume): right under the field, on a soft fill the width of the
 * grid with no frame of its own, a plain magnifier, the title a clear step
 * above the line, and one quiet way back.
 */
const BaseNoMatch = ({ label, query, onClear }: BaseNoMatchProps) => (
  // Spaced by group, as the editor's no-files state: the icon over the
  // title, the title and its line a tight pair, the action below
  <Empty className="flex-none gap-xl bg-elevated px-2xl py-4xl">
    <EmptyHeader className="gap-1">
      <EmptyMedia className="mb-xs text-subtle">
        <RiSearchLine className="size-icon-lg" aria-hidden />
      </EmptyMedia>
      <EmptyTitle role="heading" aria-level={2} className="type-heading-lg">
        {`No ${label} match “${query}”`}
      </EmptyTitle>
      <EmptyDescription>Try a shorter word.</EmptyDescription>
    </EmptyHeader>
    <EmptyContent>
      <Button variant="tertiary" onClick={onClear}>
        Clear search
      </Button>
    </EmptyContent>
  </Empty>
);

export default BaseNoMatch;
