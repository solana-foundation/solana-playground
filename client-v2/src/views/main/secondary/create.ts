import type { FC } from "react";

import type { Elementable, RequiredKey } from "../../../utils";
import { PgCommon } from "../../../utils";

/** Secondary main view page parameter */
type MainSecondaryPageParam<N extends string> = {
  /** Name of the page */
  name: N;
  /** Title of the page, defaults to `name` */
  title?: string;
  /** Actions available for the page */
  actions?: Array<{
    /** Action name */
    name: string;
    /** Action keybind */
    keybind?: string;
    /** Action icon */
    icon: Elementable;
    /** Action processor */
    run: () => void;
  }>;
  /** Lazy loader for the element */
  importComponent?: () => Promise<{
    default: FC<React.PropsWithChildren<unknown>>;
  }>;
  /** Get whether the page is in focus */
  getIsFocused: () => boolean;
  /** Focus the page */
  focus: () => void;
};

/** Created sidebar page */
type MainSecondaryPage<N extends string> = RequiredKey<
  MainSecondaryPageParam<N>,
  "title" | "importComponent"
>;

/**
 * Create a secondary main view page.
 *
 * @param page secondary main view page
 * @returns the page with correct types
 */
export const createMainSecondaryPage = <N extends string>(
  page: MainSecondaryPageParam<N>
) => {
  page.title ??= page.name;
  page.importComponent ??= () => {
    return import(`./${PgCommon.toKebabFromTitle(page.name)}/Component`);
  };
  return page as MainSecondaryPage<N>;
};
