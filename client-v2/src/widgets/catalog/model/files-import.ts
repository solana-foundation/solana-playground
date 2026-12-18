import { createElement } from "react";

/**
 * Opens the files import Settings > Project opens and ends once it closes.
 * `onImported` runs when a project is imported, also from the dialog it opens
 * again if it was closed while the files were read; the dialog counts the
 * import itself (`project_imported`). Loaded on the press: the modals module
 * reads the router as it loads, which the page and its tests have no need to
 * boot before then.
 */
export const importFiles = async (onImported: () => void): Promise<void> => {
  const [{ PgView }, { ImportFs }] = await Promise.all([
    import("@/utils"),
    import("@/views/sidebar/explorer/Component/Modals"),
  ]);
  await PgView.setModal(createElement(ImportFs, { onImported }));
};
