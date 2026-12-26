import { useState } from "react";

import type { CatalogList } from "./BaseCatalogGrid";
import FoldingSearch from "./FoldingSearch";
import { NewProjectPrograms } from "./NewProjectRows";

export type {
  CardOpen,
  CatalogCard,
  CatalogList,
  CatalogTag,
} from "./BaseCatalogGrid";

export interface BaseCatalogPageProps {
  /** The page's things, plural and lowercase: "tutorials", "programs" */
  label: string;
  query: string;
  onQuery: (query: string) => void;
  /** The cards matching `query`, once the list is read */
  list: CatalogList;
  /** An Open runs: every card's Open and title wait for it */
  busy: boolean;
  /**
   * Open the card's item. Settles when the Open is over; a failure comes
   * back as the card's `open`, so this never rejects for one
   */
  onOpen: (id: string) => Promise<void>;
}

/**
 * A page of rows under the Tutorials page's heading row: the title with the
 * search beside it, as `BaseTutorialsPage` draws it; `NewProjectPrograms`
 * draws the rows, the same list New project's Programs tab shows.
 */
const BaseCatalogPage = ({
  label,
  query,
  onQuery,
  list,
  busy,
  onOpen,
}: BaseCatalogPageProps) => {
  const [searchPressed, setSearchPressed] = useState(false);
  // A query always keeps its field in sight, whatever the window's width was
  const searchOpen = searchPressed || query !== "";
  return (
    <section
      data-ds
      className="mx-auto flex w-full max-w-[50rem] flex-col gap-lg px-3xl pt-20 pb-4xl max-md:px-lg max-md:pt-1"
    >
      <div className="mb-lg flex items-center gap-xs max-md:mb-1 max-md:min-h-control-lg">
        <h1
          className={`me-auto type-heading-xl text-strong ${
            searchOpen ? "max-md:hidden" : ""
          }`}
        >
          {`${label.charAt(0).toUpperCase()}${label.slice(1)}`}
        </h1>
        <FoldingSearch
          label={label}
          placeholder={`Search ${label}`}
          query={query}
          onQuery={onQuery}
          open={searchOpen}
          onOpen={setSearchPressed}
        />
      </div>
      <NewProjectPrograms
        query={query}
        onClear={() => onQuery("")}
        list={list}
        busy={busy}
        onOpen={onOpen}
      />
    </section>
  );
};

export default BaseCatalogPage;
