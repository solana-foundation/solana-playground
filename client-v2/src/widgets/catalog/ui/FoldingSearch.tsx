import { RiSearchLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";

import { InputGroup, InputGroupInput } from "@/shared/ds/input-group";

export interface FoldingSearchProps {
  /** The list's things, plural and lowercase; names the field */
  label: string;
  placeholder: string;
  query: string;
  onQuery: (query: string) => void;
  /** Open on a phone: the field takes the row */
  open: boolean;
  onOpen: (open: boolean) => void;
}

/**
 * The Tutorials page's search, as the tutorial-v2 prototype folds it
 * (`desktop/Gallery.tsx`, `TutorialsBody`): a field on a wide screen, a 44 px
 * glass on a phone that opens into the whole row, with Cancel to give it back.
 * The field is put back on the page inside the press and focused there: a phone
 * raises its keyboard only for a focus the tap made. Folded on a phone it is
 * `invisible`, so neither Tab nor a screen reader finds a field nobody can see.
 */
const FoldingSearch = ({
  label,
  placeholder,
  query,
  onQuery,
  open,
  onOpen,
}: FoldingSearchProps) => {
  const input = useRef<HTMLInputElement>(null);
  const glass = useRef<HTMLButtonElement>(null);
  // A hidden field holds no focus, or a keyboard keeps typing into it. Whatever
  // folded it: Esc, Cancel, or a query cleared after the window narrowed
  useLayoutEffect(() => {
    const el = input.current;
    if (open || !el || getComputedStyle(el).visibility !== "hidden") return;
    el.blur();
  }, [open]);
  const fold = () => {
    flushSync(() => onOpen(false));
    glass.current?.focus();
  };
  const handleGlass = () => {
    flushSync(() => onOpen(true));
    input.current?.focus();
  };
  const handleCancel = () => {
    onQuery("");
    fold();
  };
  return (
    <>
      <InputGroup
        size="sm"
        className={`relative w-80 max-w-80 ${
          open
            ? "max-md:w-auto max-md:max-w-none max-md:min-w-0 max-md:flex-1"
            : // With no filter after it, the glass's glyph meets the gutter
              "max-md:size-control-lg max-md:justify-center max-md:border-transparent max-md:bg-transparent"
        }`}
      >
        <RiSearchLine aria-hidden="true" />
        <InputGroupInput
          ref={input}
          type="search"
          placeholder={placeholder}
          aria-label={`Search ${label}`}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            // Esc takes back what was typed, then the open row
            if (e.key !== "Escape") return;
            if (query) onQuery("");
            else if (open) fold();
          }}
          className={
            open ? undefined : "max-md:invisible max-md:absolute max-md:w-px"
          }
        />
        {!open && (
          <Button
            ref={glass}
            variant="ghost"
            aria-label={`Search ${label}`}
            onClick={handleGlass}
            className="absolute inset-0 hidden size-auto rounded-[inherit] p-0 max-md:block"
          />
        )}
      </InputGroup>
      {open && (
        <Button
          variant="ghost"
          trim="end"
          onClick={handleCancel}
          className="hidden shrink-0 max-md:inline-flex"
        >
          Cancel
        </Button>
      )}
    </>
  );
};

export default FoldingSearch;
