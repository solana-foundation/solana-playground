/**
 * Opens the files import Settings > Project opens and says whether a project
 * was imported; the dialog counts the import itself (`project_imported`).
 * Loaded on the press: the modals module reads the router as it loads, which
 * the page and its tests have no need to boot before then.
 */
export const importFiles = async (): Promise<boolean> => {
  const [{ PgView }, { ImportFs, isImported }] = await Promise.all([
    import("@/utils"),
    import("@/views/sidebar/explorer/Component/Modals"),
  ]);
  return isImported(await PgView.setModal(ImportFs));
};
