import type { FC } from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import ReactDOM from "react-dom";

import { FormError } from "@/shared/ds/form-error";
import { ValidatedInput } from "@/shared/ds/validated-input";
import { createLogger } from "@/shared/lib/logger";

import LangIcon from "../../../../../components/LangIcon";
import {
  useKeybind,
  useOnClickOutside,
  useSetStatic,
} from "../../../../../hooks";
import type { Fn } from "../../../../../utils";
import {
  ExplorerLimitError,
  PgCommon,
  PgExplorer,
  PgView,
} from "../../../../../utils";
import { PgFlow } from "../../../../flow/state/stage";

const log = createLogger("explorer:create-item");

/**
 * What the input shows for a failed create of `name`: a limit's rule, or one
 * of the explorer's own refusals ("Already exists", "Invalid name").
 * Anything else was not expected, so it is reported and the line names what
 * was not created, since a red input alone reads as an invalid name.
 */
const describeCreateFailureOf = (name: string) => (e: unknown) => {
  if (e instanceof ExplorerLimitError) return e.message;
  const message = e instanceof Error ? e.message : "";
  if (Object.values(PgExplorer.errors).includes(message)) return message;
  log.error(e, { report: true });
  return `Could not create ${name}.`;
};

export const CreateItem = () => {
  const [El, setEl] = useState<Element | null>(null);

  useSetStatic(PgView.events.NEW_ITEM_PORTAL_SET, setEl);

  const hide = useCallback(() => setEl(null), []);

  return El
    ? ReactDOM.createPortal(<CreateItemInput El={El} hide={hide} />, El)
    : null;
};

interface CreateItemInputProps {
  El: Element;
  hide: Fn;
}

const CreateItemInput: FC<React.PropsWithChildren<CreateItemInputProps>> = ({
  El,
  hide,
}) => {
  const [itemName, setItemName] = useState("");
  const [error, setError] = useState(false);
  // A refusal's message (`describeCreateFailureOf`); empty while there is none
  const [refusal, setRefusal] = useState("");

  const newFileRef = useRef<HTMLDivElement>(null);

  useOnClickOutside(newFileRef, hide);

  // Handle keybinds
  useKeybind(
    [
      {
        keybind: "Enter",
        handle: async () => {
          if (!itemName) return;

          setError(false);
          setRefusal("");

          // Check if the command is coming from context menu
          const selected =
            PgExplorer.getCtxSelectedEl() ?? PgExplorer.getSelectedEl();
          const parentPath =
            PgExplorer.getParentPathFromEl(selected as HTMLDivElement) ??
            PgExplorer.PATHS.ROOT_DIR_PATH;

          try {
            // Create item
            const itemPath = PgExplorer.getCanonicalPath(
              PgCommon.joinPaths(parentPath, itemName)
            );
            await PgExplorer.createItem(itemPath);
            // A new file opens on Write, wherever the tree was opened from;
            // a folder changes nothing
            PgFlow.openFile(itemPath);

            // Hide input
            hide();

            // Reset Ctx Selected
            PgExplorer.removeCtxSelectedEl();

            // Select new file
            const newEl = PgExplorer.getElFromPath(itemPath);
            if (newEl) PgExplorer.setSelectedEl(newEl);
          } catch (e) {
            setRefusal(describeCreateFailureOf(itemName)(e));
            setError(true);
          }
        },
      },
      {
        keybind: "Escape",
        handle: hide,
      },
    ],
    [itemName]
  );

  const depth = useMemo(() => {
    if (!El) return 0;
    let path = PgExplorer.getItemPathFromEl(El.firstChild as HTMLDivElement);
    const isEmptyFolder = !path;

    // Empty folder
    if (!path) {
      path = PgExplorer.getItemPathFromEl(
        El.parentElement?.firstChild as HTMLDivElement
      );
      if (!path) return 2;
    }
    const itemType = PgExplorer.getItemTypeFromPath(path);

    // Make `path` relative for consistency between temporary and normal projects
    if (PgExplorer.isTemporary) path = path.slice(1);
    else path = PgExplorer.getRelativePath(path);

    return path.split("/").length - (itemType.file || isEmptyFolder ? 0 : 1);
  }, [El]);

  return (
    <>
      <div
        ref={newFileRef}
        className="mx-2xs flex items-center gap-xs px-sm py-1"
      >
        {/* The tree rows' step (`indentOf` in Folders.tsx), so the input
            lines up with its siblings */}
        <div
          className="h-full shrink-0"
          style={{ width: `${depth * 1.375}rem` }}
        />
        <LangIcon path={itemName} />
        <ValidatedInput
          autoFocus
          size="sm"
          aria-label="New item name"
          value={itemName}
          onChange={(ev) => {
            setRefusal("");
            setItemName(ev.target.value);
          }}
          error={error}
          setError={setError}
          validator={PgExplorer.isItemNameValid}
        />
      </div>
      {refusal && (
        <div className="mx-2xs mb-xs px-sm">
          <FormError data-testid="explorer-limit-error">{refusal}</FormError>
        </div>
      )}
    </>
  );
};
