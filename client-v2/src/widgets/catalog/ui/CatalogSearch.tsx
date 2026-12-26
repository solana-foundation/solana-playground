import { RiSearchLine } from "@remixicon/react";
import { mergeClass } from "@solana/ui/class-name";

import { InputGroup, InputGroupInput } from "@/shared/ds/input-group";

export interface CatalogSearchProps {
  /** The list's things, plural and lowercase; names the field */
  label: string;
  query: string;
  onQuery: (query: string) => void;
  className?: string;
  /** The magnifier in front; `false` draws the field without it */
  icon?: boolean;
  /** The field's size; the DS's own default without one */
  size?: "sm" | "md" | "lg";
  /** The hint, "Search <label>" by default */
  placeholder?: string;
}

/** The catalog's search field: "Search tutorials", "Search programs" */
const CatalogSearch = ({
  label,
  query,
  onQuery,
  className,
  icon = true,
  size,
  placeholder = `Search ${label}`,
}: CatalogSearchProps) => (
  // The width of the page below `md`, as the cards under it are
  <InputGroup
    size={size}
    className={mergeClass("max-w-80 max-md:max-w-none", className)}
  >
    {icon ? <RiSearchLine aria-hidden="true" /> : null}
    <InputGroupInput
      type="search"
      placeholder={placeholder}
      aria-label={`Search ${label}`}
      value={query}
      onChange={(e) => onQuery(e.target.value)}
    />
  </InputGroup>
);

export default CatalogSearch;
