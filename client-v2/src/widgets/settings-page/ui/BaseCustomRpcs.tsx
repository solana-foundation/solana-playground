import {
  RiAddLine,
  RiDeleteBinFill,
  RiDeleteBinLine,
  RiEditFill,
  RiEditLine,
} from "@remixicon/react";
import { Badge } from "@solana/ui/badge";
import { Button } from "@solana/ui/button";
import { Field } from "@solana/ui/field";
import { icon } from "@solana/ui/icon";
import { Input } from "@solana/ui/input";
import type { FormEvent } from "react";
import { useId, useState } from "react";

import type { CustomRpc } from "@/entities/cluster";
import {
  isMasked,
  isSameRpc,
  maskRpcUrl,
  RPC_NAME_MAX,
} from "@/entities/cluster";
import {
  InputGroup,
  InputGroupButton,
  InputGroupInput,
} from "@/shared/ds/input-group";
import { createLogger } from "@/shared/lib/logger";

import type {
  CustomRpcSaveAnswer,
  SettledAnswer,
} from "../model/save-custom-rpc";

const log = createLogger("settings-page:custom-rpcs");

const EditIcon = icon(RiEditLine, RiEditFill);
const RemoveIcon = icon(RiDeleteBinLine, RiDeleteBinFill);

interface BaseCustomRpcsProps {
  rpcs: ReadonlyArray<CustomRpc>;
  /** Save a new RPC, once its URL is checked */
  onAdd: (input: CustomRpc) => Promise<CustomRpcSaveAnswer>;
  /** Save over the saved `rpc`, once a changed URL is checked */
  onEdit: (rpc: CustomRpc, input: CustomRpc) => Promise<CustomRpcSaveAnswer>;
  onRemove: (rpc: CustomRpc) => void;
}

/** The `client-v2-custom-rpcs` spec's help line for a custom RPC */
const HELP = "Any Solana RPC URL. It stays in this browser.";

/**
 * Which form is open: none, a new RPC's, or the edit of this saved one,
 * named by its name and URL, since either alone may repeat
 */
type Editing = undefined | "new" | { rpc: CustomRpc };

/** A row's key: its name and URL, unique in the list */
const keyOf = (rpc: CustomRpc) => `${rpc.name}\n${rpc.url}`;

/**
 * The saved custom RPCs under the network chips, each with Edit and Remove,
 * and the inline form that adds or edits one. A row shows the whole URL
 * with its key masked (`maskRpcUrl`) and an "API key" badge when it has one.
 */
const BaseCustomRpcs = ({
  rpcs,
  onAdd,
  onEdit,
  onRemove,
}: BaseCustomRpcsProps) => {
  const [editing, setEditing] = useState<Editing>();
  // While a form waits on its URL's check, nothing else in the list moves:
  // the save still lands when it answers, and must not close another form
  const [isChecking, setIsChecking] = useState(false);
  const handleClose = () => {
    setIsChecking(false);
    setEditing(undefined);
  };

  return (
    <div className="flex flex-col gap-xs">
      {rpcs.length > 0 && (
        <ul aria-label="Custom RPCs" className="flex flex-col">
          {rpcs.map((rpc) =>
            typeof editing === "object" && isSameRpc(editing.rpc, rpc) ? (
              <li key={keyOf(rpc)}>
                <RpcForm
                  initial={rpc}
                  onSave={(input) => onEdit(rpc, input)}
                  onCheckingChange={setIsChecking}
                  onClose={handleClose}
                />
              </li>
            ) : (
              <li key={keyOf(rpc)} className="flex items-center gap-xs py-row">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate type-body-sm text-strong">
                    {rpc.name}
                  </span>
                  <RpcUrl url={rpc.url} />
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Edit ${rpc.name}`}
                  disabled={isChecking}
                  onClick={() => setEditing({ rpc })}
                  icon={<EditIcon aria-hidden />}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove ${rpc.name}`}
                  disabled={isChecking}
                  onClick={() => onRemove(rpc)}
                  icon={<RemoveIcon aria-hidden />}
                />
              </li>
            )
          )}
        </ul>
      )}
      {editing === "new" ? (
        <RpcForm
          onSave={onAdd}
          onCheckingChange={setIsChecking}
          onClose={handleClose}
        />
      ) : (
        <Button
          variant="ghost"
          size="sm"
          // Pulled out by its own start padding, so the plus lines up with
          // the saved RPCs' names and the hover box keeps its size
          trim="start"
          className="self-start"
          disabled={isChecking}
          onClick={() => setEditing("new")}
          startIcon={<RiAddLine aria-hidden />}
        >
          Add custom RPC
        </Button>
      )}
    </div>
  );
};

/**
 * A saved RPC's URL with its key as `••••`, and the badge saying it has one:
 * beside the URL, under it on a phone, so the URL is never squeezed
 */
const RpcUrl = ({ url }: { url: string }) => {
  const shown = maskRpcUrl(url);
  return (
    <span className="flex min-w-0 items-center gap-2xs max-sm:flex-col max-sm:items-start">
      {/* The tail, where a key sits, may be cut: the title holds it all */}
      <span
        title={shown.text}
        className="max-w-full truncate type-mono-sm text-subtle"
      >
        {shown.text}
      </span>
      {isMasked(shown) && <Badge size="sm">API key</Badge>}
    </span>
  );
};

/**
 * The form's state: typing, waiting on the URL's check, or the answer that
 * did not save, with "Use anyway" when the URL could not be checked
 */
type FormState =
  | { kind: "editing" }
  | { kind: "checking" }
  | Exclude<CustomRpcSaveAnswer, { kind: "saved" }>;

/** What the form shows when a save throws instead of answering */
const SAVE_FAILED: SettledAnswer = {
  kind: "refused",
  error: "Could not save in this browser.",
};

/**
 * Name, then URL with Save, the help line and the refusal under it. While
 * the URL is checked (for up to the health check's timeout, `fetchRpcHealth`) Save shows a spinner and nothing can be
 * edited, cancelled or sent again; an unchecked URL offers "Use anyway",
 * which saves what was checked, so changing either field takes it away.
 */
const RpcForm = ({
  initial,
  onSave,
  onCheckingChange,
  onClose,
}: {
  initial?: CustomRpc;
  onSave: (input: CustomRpc) => Promise<CustomRpcSaveAnswer>;
  onCheckingChange: (isChecking: boolean) => void;
  onClose: () => void;
}) => {
  const [name, setName] = useState(initial?.name ?? "");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [state, setState] = useState<FormState>({ kind: "editing" });
  const id = useId();
  const isChecking = state.kind === "checking";
  const error =
    state.kind === "refused" || state.kind === "unreachable"
      ? state.error
      : undefined;

  const settle = (answer: CustomRpcSaveAnswer) => {
    if (answer.kind === "saved") {
      onClose();
      return;
    }
    onCheckingChange(false);
    setState(answer);
    // Save, disabled during the check, may have held the focus: the keyboard
    // comes back to the field the line is about, and a reader hears the line
    document.getElementById(`${id}-url`)?.focus();
  };

  /** A save that throws unlocks the form with a line, never a spinner for good */
  const settleFrom = async (save: () => Promise<CustomRpcSaveAnswer>) => {
    try {
      settle(await save());
    } catch (failure) {
      log.error(failure, { report: true });
      settle(SAVE_FAILED);
    }
  };

  const handleSubmit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (isChecking) return;
    setState({ kind: "checking" });
    onCheckingChange(true);
    await settleFrom(() => onSave({ name, url }));
  };

  const handleUseAnyway = () => {
    if (state.kind !== "unreachable") return;
    const saveAnyway = state.useAnyway;
    void settleFrom(async () => saveAnyway());
  };

  /** A new URL takes back the line about the old one */
  const handleUrlEdit = () => {
    if (state.kind !== "checking") setState({ kind: "editing" });
  };

  /** A new name keeps a refusal, which is about the URL, but not "Use anyway" */
  const handleNameEdit = () => {
    if (state.kind === "unreachable") setState({ kind: "editing" });
  };

  return (
    <form
      aria-label={initial ? `Edit ${initial.name}` : "Add custom RPC"}
      className="flex flex-col gap-md rounded-card bg-elevated p-lg"
      onSubmit={handleSubmit}
    >
      {/* The button this form replaced named it; the title stays */}
      <h4 className="type-label-sm text-strong">
        {initial ? `Edit ${initial.name}` : "Add custom RPC"}
      </h4>
      <Field.Root>
        <Field.Label htmlFor={`${id}-name`}>Name</Field.Label>
        <Input
          id={`${id}-name`}
          size="sm"
          value={name}
          maxLength={RPC_NAME_MAX}
          autoFocus
          readOnly={isChecking}
          onChange={(ev) => {
            setName(ev.target.value);
            handleNameEdit();
          }}
        />
      </Field.Root>
      <Field.Root invalid={error !== undefined}>
        <Field.Label htmlFor={`${id}-url`}>RPC URL</Field.Label>
        <InputGroup size="sm">
          <InputGroupInput
            id={`${id}-url`}
            value={url}
            placeholder="https://"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            readOnly={isChecking}
            aria-describedby={error ? `${id}-help ${id}-error` : `${id}-help`}
            onChange={(ev) => {
              setUrl(ev.target.value);
              handleUrlEdit();
            }}
          />
          <InputGroupButton
            type="submit"
            variant="secondary"
            disabled={isChecking}
            aria-busy={isChecking || undefined}
            loading={isChecking}
            className="w-auto! px-sm!"
          >
            {isChecking && (
              <span role="status" className="sr-only">
                Checking the URL
              </span>
            )}
            Save
          </InputGroupButton>
        </InputGroup>
        <Field.Description id={`${id}-help`}>{HELP}</Field.Description>
        <div className="flex flex-wrap items-baseline gap-x-xs">
          <Field.Error id={`${id}-error`} match={error !== undefined}>
            {error}
          </Field.Error>
          {state.kind === "unreachable" && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={handleUseAnyway}
            >
              Use anyway
            </Button>
          )}
        </div>
      </Field.Root>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="self-start"
        disabled={isChecking}
        onClick={onClose}
      >
        Cancel
      </Button>
    </form>
  );
};

export default BaseCustomRpcs;
