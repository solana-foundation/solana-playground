import { Button, type ButtonSize } from "@solana/ui/button";
import { Link } from "@solana/ui/link";
import type { ChangeEvent, FC, ReactNode } from "react";
import { useRef, useState } from "react";

import { programName } from "@/entities/idl";
import { createLogger } from "@/shared/lib/logger";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import { useRenderOnChange } from "../../../hooks";
import { PgCommon, PgProgramInfo } from "../../../utils";
import { PgFlow } from "../state/stage";

const log = createLogger("flow:idl-actions");

const LOAD_HINT =
  "Replaces the IDL this browser uses in Interact \u2014 nothing is written on-chain";

/**
 * Which door to the IDL: `download` saves the IDL in use; `upload` loads a
 * file picked through a button and names the IDL beside it (Interact's
 * toolbar); `upload-button` is the same button without the name, for a
 * stage that lists the IDL among its facts (Deploy, `useIdlName`).
 */
export type IdlActionsMode = "download" | "upload" | "upload-button";

/** Parses an Anchor IDL file's text; throws when it is not one */
const parseIdl = (text: string) => {
  const parsed = JSON.parse(text);
  // The one field every consumer walks; a JSON file without it would land in
  // Interact as "corrupted IDL" -- refuse it at the door instead
  if (!Array.isArray(parsed?.instructions)) {
    throw new Error("missing `instructions`");
  }
  return parsed;
};

/**
 * How an IDL action looks: an outlined button beside other actions
 * (Interact's toolbar and its no-IDL stage, the outlines under Deploy's
 * pill), a link in Build succeeded's downloads row
 */
type IdlLook = "outline" | "link";

/**
 * An IDL action in its look: a DS `secondary` button (`size` from the stage
 * that places it), or a DS `Link` drawn as a button or an anchor. `link`
 * keeps `data-variant="link"` so a stage can tell the two apart, as it
 * could with the old kit's button.
 */
const ActionButton = ({
  look,
  size,
  title,
  onClick,
  children,
}: {
  look: IdlLook;
  size?: ButtonSize;
  title?: string;
  onClick: () => void;
  children: ReactNode;
}) =>
  look === "link" ? (
    <Link
      data-variant="link"
      title={title}
      render={<button type="button" />}
      onClick={onClick}
      className="type-body-sm"
    >
      {children}
    </Link>
  ) : (
    <Button variant="secondary" size={size} title={title} onClick={onClick}>
      {children}
    </Button>
  );

/**
 * Saves the IDL in use, the build's or an uploaded one. Nothing while there
 * is none: a disabled Download IDL under "Build succeeded" read as a broken
 * promise
 */
const DownloadIdl = ({ look, size }: { look: IdlLook; size?: ButtonSize }) => {
  const idl = useRenderOnChange(PgProgramInfo.onDidChangeIdl);
  // eslint-disable-next-line unicorn/no-null -- a component renders nothing as null
  if (!idl) return null;
  const href = PgCommon.getDataUrl(idl);
  return look === "link" ? (
    <Link
      data-variant="link"
      href={href}
      download="idl.json"
      className="type-body-sm"
    >
      Download IDL
    </Link>
  ) : (
    <Button
      variant="secondary"
      size={size}
      nativeButton={false}
      role="link"
      // eslint-disable-next-line jsx-a11y/anchor-has-content -- the Button gives the link its label
      render={<a href={href} download="idl.json" />}
    >
      Download IDL
    </Button>
  );
};

/**
 * Loads an IDL file into this browser; false when the file is not an Anchor
 * IDL. The file is read outside the refusal: a file that cannot be read is
 * not the user's malformed IDL, so that throw goes to the caller
 */
export const loadIdlFile = async (file: File) => {
  const text = await file.text();
  let parsed;
  try {
    parsed = parseIdl(text);
  } catch (e) {
    // The user's own file, not a fault of ours: say so and log it quietly
    log.warn("Refused an IDL file", {
      context: { name: file.name, reason: String(e) },
    });
    return false;
  }
  PgProgramInfo.update({ idl: parsed });
  return true;
};

/**
 * A file picked through a button: a hidden input behind the action, as the
 * old kit's `ImportButton` (`components/ImportButton`) drew it, on the DS
 * button. A throw from `onImport` is reported ("Could not import the file.")
 * and the input lets go of the file, so the same file, once corrected,
 * fires a change again.
 */
const FilePick = ({
  accept,
  look,
  size,
  title,
  onImport,
  children,
}: {
  accept: string;
  look: IdlLook;
  size?: ButtonSize;
  title?: string;
  onImport: (ev: ChangeEvent<HTMLInputElement>) => Promise<void>;
  children: ReactNode;
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const handleChange = async (ev: ChangeEvent<HTMLInputElement>) => {
    try {
      await onImport(ev);
    } catch (error) {
      reportButtonFailure("import the file")(error);
      ev.target.value = "";
    }
  };
  return (
    <div className="flex items-center">
      <input
        ref={inputRef}
        type="file"
        className="hidden"
        onChange={handleChange}
        accept={accept}
      />
      <ActionButton
        look={look}
        size={size}
        title={title}
        onClick={() => inputRef.current?.click()}
      >
        {children}
      </ActionButton>
    </div>
  );
};

/** Takes the user to Interact, where the IDL in use is called */
export const openInteract = () => PgFlow.setStage("interact");

/** Names the IDL in use by its program, so the user can tell which is loaded */
const idlLabel = (idl: object) => {
  const name = programName(idl);
  return name ? `IDL \u00b7 ${name}` : "IDL loaded";
};

/**
 * Loads an IDL file into this browser, picked through a button. The IDL in
 * use is shared state, so Deploy and Interact, each with its own instance,
 * name the same one; only a refused pick stays with the instance it hit.
 */
const UploadIdl = ({
  look,
  size,
  withName,
}: {
  look: IdlLook;
  size?: ButtonSize;
  withName: boolean;
}) => {
  const idl = useRenderOnChange(PgProgramInfo.onDidChangeIdl);
  // The IDL that was in use when a pick here was refused. The refusal shows
  // only while that IDL still is: any new IDL, from a pick here, on the
  // other step or from a build, answers it.
  const [refusal, setRefusal] = useState<{ over: typeof idl }>();
  const refused = refusal !== undefined && refusal.over === idl;

  /** Refuses a file that is not an IDL; a throw after that is ours */
  const load = async (file: File | undefined) => {
    if (!file) return;
    if (!(await loadIdlFile(file))) setRefusal({ over: idl });
  };

  // `FilePick` reports a throw from `load` itself. The input lets go of
  // the file on every pick: a browser fires no change for the file it already
  // holds, so a file fixed on disk and picked again would be ignored.
  return (
    // One group, so the lines stay beside their button wherever a stage puts it
    <span className="inline-flex flex-wrap items-center gap-xs">
      <FilePick
        accept=".json"
        look={look}
        size={size}
        title={LOAD_HINT}
        onImport={(ev) => {
          const file = ev.target.files?.[0];
          ev.target.value = "";
          return load(file);
        }}
      >
        Upload IDL
      </FilePick>
      {refused && (
        <span role="alert" className="type-mono-xs text-danger">
          That file is not an Anchor IDL.
        </span>
      )}
      {withName && idl && (
        <span role="status" className="type-mono-xs text-subtle">
          {idlLabel(idl)}
        </span>
      )}
    </span>
  );
};

/**
 * Labels promise no more than what happens in the browser: "Download IDL"
 * saves the IDL in use, "Upload IDL" replaces the IDL
 * this app uses -- neither touches the chain.
 */
const IdlActions: FC<{
  mode: IdlActionsMode;
  look?: IdlLook;
  /** The outlined button's DS size, as the stage's row sets it; `md` without */
  size?: ButtonSize;
}> = ({ mode, look = "outline", size }) =>
  mode === "download" ? (
    <DownloadIdl look={look} size={size} />
  ) : (
    // "upload-button" leaves the IDL's name to the stage, which shows it
    // among its facts (`useIdlName`)
    <UploadIdl look={look} size={size} withName={mode === "upload"} />
  );

/** The IDL in use, by its program's name, for a stage that lists it; undefined while none */
export const useIdlName = () => {
  const idl = useRenderOnChange(PgProgramInfo.onDidChangeIdl);
  if (!idl) return undefined;
  return programName(idl) ?? "loaded";
};

export default IdlActions;
