import { useEffect, useRef, useState } from "react";

import { startTutorials } from "@/entities/tutorial";
import { PgTutorial } from "@/utils";

import type { BaseNewProjectProps } from "../ui/BaseNewProject";
import { toastImportFailed, toastOpenFailed } from "../ui/open-failed-toast";
import { catalogPage } from "./catalog-page";
import { importProgram, isImportCancel } from "./program-open";
import type { CatalogPage } from "./telemetry";
import { catalogTelemetry } from "./telemetry";
import { useCardOpen } from "./use-card-open";
import { useProgramList } from "./use-program-list";
import { useTutorialList } from "./use-tutorial-list";

/** New project's state, held by its page and drawn by `NewProject` */
export interface NewProjectState {
  /** Everything `BaseNewProject` takes but the New project button and Import from GitHub */
  view: Omit<
    BaseNewProjectProps,
    "onNewProject" | "disabled" | "importFromUrl"
  >;
  /** An Open or an import runs: the New project button waits */
  busy: boolean;
  /** An Open runs: Import from GitHub waits */
  isImportHeld: boolean;
  /** Import from GitHub reports its own run here, so the rest waits on it */
  onImporting: (importing: boolean) => void;
  /** Import from GitHub's failure: a toast once the page was left */
  onImportFailed: (message: string) => void;
  /** Closes the page */
  closePage: () => void;
}

/**
 * New project's state, held by its page. Whatever opens or imports from here
 * closes the page (`close`), if this visit still shows it. A failure stays where it happened, or comes up
 * as a toast where nothing shows it: the page was left, or the failing card's
 * list is not the one shown. One Open or import at a time across the page.
 */
export const useNewProject = (
  close: () => void,
  initialTab: CatalogPage = "tutorials"
): NewProjectState => {
  // Tutorials lead: a verified path is what this fork is for
  const [tab, setTab] = useState<CatalogPage>(initialTab);
  const [query, setQuery] = useState("");
  const [importing, setImporting] = useState(false);

  // Whether the page still shows: once it is left, no card is left
  // to show a failure
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  // The tab shown when an Open fails, not when it started: a ref, since the
  // Open's callbacks are the render's that started it
  const shown = useRef(tab);
  shown.current = tab;
  // Only this visit closes the page: an Open from an earlier one that ends
  // after the page was left and opened again must not close the new visit.
  // Kept by the store, not by this mount: the page remounts within one visit
  // (an Open switches the project under it)
  const visit = useRef(catalogPage.visit());
  const closeIfOpen = () => {
    if (catalogPage.visit() === visit.current) close();
  };
  const failedOn = (list: CatalogPage) => (message: string) => {
    if (!open.current || shown.current !== list) toastOpenFailed(message);
  };

  const tutorialOpen = useCardOpen("tutorials", {
    onOpened: closeIfOpen,
    onFailed: failedOn("tutorials"),
  });
  const programOpen = useCardOpen("programs", {
    isCancel: isImportCancel,
    onOpened: closeIfOpen,
    onFailed: failedOn("programs"),
  });
  const busy = tutorialOpen.busy || programOpen.busy;
  // The start ladder only, as Home and the Tutorials page: the tutorials
  // walked through end to end, so a new user is pointed at a path that works
  const tutorials = useTutorialList(
    query,
    tutorialOpen.cardOpen,
    startTutorials(PgTutorial.all)
  );
  const programs = useProgramList(query, programOpen.cardOpen);
  const held = busy || importing;
  // Each list refuses its own second Open; this refuses the other's while
  // one runs, and any while an import runs
  const unlessHeld =
    (openProject: (id: string) => Promise<void>) => async (id: string) => {
      if (!held) await openProject(id);
    };

  return {
    view: {
      tab,
      onTab: (next) => {
        catalogTelemetry.track("catalog_tab_switched", { tab: next });
        setTab(next);
      },
      counts: {
        tutorials: tutorials.count,
        programs: programs.count,
      },
      query,
      onQuery: setQuery,
      tutorials: {
        items: tutorials.list,
        busy: held,
        onOpen: unlessHeld((name) =>
          tutorialOpen.open(name, () => PgTutorial.open(name))
        ),
      },
      grid: {
        list: programs.list,
        busy: held,
        onOpen: unlessHeld((repo) =>
          programOpen.open(repo, importProgram(repo))
        ),
      },
    },
    busy: busy || importing,
    isImportHeld: busy,
    onImporting: setImporting,
    // Import sits above the lists, so only a left page hides its failure
    onImportFailed: (message) => {
      if (!open.current) toastImportFailed(message);
    },
    closePage: closeIfOpen,
  };
};
