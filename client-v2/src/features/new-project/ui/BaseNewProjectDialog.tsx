import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { useId } from "react";

import { BrandButton } from "@/shared/ui/brand-button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { FieldError } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { RadioGroup, RadioGroupItem } from "@/shared/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";

import type { Creation } from "../model/creation";
import { canCreate } from "../model/creation";
import type { ProjectStart } from "../model/telemetry";

export interface StartChoice {
  name: ProjectStart;
  /** One line under the name */
  description: string;
  icon: ReactNode;
}

export interface BaseNewProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  starts: StartChoice[];
  start: ProjectStart;
  onStart: (start: ProjectStart) => void;
  /** The chosen start's versions, newest first; empty for none */
  versions: string[];
  version?: string;
  onVersion: (version: string) => void;
  name: string;
  onName: (name: string) => void;
  /** The name a project gets when none is typed */
  placeholder: string;
  creation: Creation;
  onCreate: () => void;
  onFollowTutorial: () => void;
}

/** "Anchor 1.1.2" for one version, a "Version" select for more; no "latest", as the newest offered may trail the framework's releases */
const VersionPick = ({
  start,
  versions,
  version,
  onVersion,
}: Pick<
  BaseNewProjectDialogProps,
  "start" | "versions" | "version" | "onVersion"
>) => {
  if (versions.length === 1) {
    return (
      <span className="text-caption font-read text-muted-foreground">
        {start} {versions[0]}
      </span>
    );
  }
  return (
    <Select value={version ?? ""} onValueChange={onVersion}>
      <SelectTrigger aria-label="Version" className="max-md:w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper">
        {versions.map((v) => (
          <SelectItem key={v} value={v}>
            {v}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};

/**
 * New project as a dialog: the "Start" list, the name, and Create in the
 * footer beside the chosen framework's version. Below `md` the dialog fills
 * the screen and the footer dissolves (`contents`), so the version sits under
 * the list and Create at the foot. "Follow a tutorial" sits outside the list:
 * it makes no project, so the name and Create never change shape.
 */
const BaseNewProjectDialog = ({
  open,
  onOpenChange,
  starts,
  start,
  onStart,
  versions,
  version,
  onVersion,
  name,
  onName,
  placeholder,
  creation,
  onCreate,
  onFollowTutorial,
}: BaseNewProjectDialogProps) => {
  const creating = creation.state === "creating";
  const usable = canCreate(creation);
  const error =
    creation.state === "invalid" || creation.state === "failed"
      ? creation.error
      : undefined;
  const startLabelId = useId();
  const nameId = useId();
  const errorId = useId();
  const idPrefix = useId();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="flex flex-col gap-4 md:max-w-lg max-md:inset-0 max-md:top-0 max-md:left-0 max-md:h-dvh max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none max-md:overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
        </DialogHeader>

        <span
          id={startLabelId}
          className="order-1 text-caption font-label text-muted-foreground max-md:text-control"
        >
          Start
        </span>
        <RadioGroup
          aria-labelledby={startLabelId}
          value={start}
          onValueChange={(next) => onStart(next as ProjectStart)}
          className="order-1"
        >
          {starts.map((s, i) => {
            // By place: a name with a space would split an `aria-labelledby`
            const id = `${idPrefix}-${i}`;
            return (
              <label
                key={s.name}
                htmlFor={id}
                className="flex cursor-pointer items-center gap-3 rounded-lg border border-border p-3 has-data-checked:border-primary max-md:min-h-14"
              >
                <RadioGroupItem
                  id={id}
                  value={s.name}
                  // The name alone, with the line under it as the description
                  aria-labelledby={`${id}-name`}
                  aria-describedby={`${id}-description`}
                />
                <span aria-hidden="true" className="flex size-5 items-center">
                  {s.icon}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span
                    id={`${id}-name`}
                    className="text-control font-act text-foreground"
                  >
                    {s.name}
                  </span>
                  <span
                    id={`${id}-description`}
                    className="text-caption font-read text-muted-foreground"
                  >
                    {s.description}
                  </span>
                </span>
              </label>
            );
          })}
        </RadioGroup>

        {/* `order-3`: on a phone the version stays right under the list */}
        <button
          type="button"
          className="group/tutorial order-3 flex flex-col items-start rounded-lg border border-border p-3 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-14"
          onClick={onFollowTutorial}
        >
          <span className="flex items-center gap-1.5 text-control font-act text-foreground">
            Follow a tutorial
            <ArrowRight
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground transition-transform group-hover/tutorial:translate-x-0.5 motion-reduce:transition-none"
            />
          </span>
          <span className="text-caption font-read text-muted-foreground">
            New to Solana? Learn step by step.
          </span>
        </button>

        <div className="order-3 flex flex-col gap-1.5">
          <label
            htmlFor={nameId}
            className="text-caption font-label text-muted-foreground max-md:text-control"
          >
            Name
          </label>
          {/* The message goes under the field, so nothing above it moves */}
          <Input
            id={nameId}
            aria-label="Project name"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            className="max-md:h-12 max-md:text-body"
            value={name}
            placeholder={placeholder}
            onChange={(e) => onName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && usable) onCreate();
            }}
          />
          <FieldError id={errorId}>{error}</FieldError>
        </div>

        <DialogFooter className="order-5 max-md:contents md:items-center md:justify-end">
          <div className="order-2 empty:hidden md:mr-auto">
            {versions.length > 0 && (
              <VersionPick
                start={start}
                versions={versions}
                version={version}
                onVersion={onVersion}
              />
            )}
          </div>
          <BrandButton
            type="button"
            variant="accent"
            className="order-4 max-md:mt-auto max-md:h-12"
            disabled={!usable}
            aria-busy={creating || undefined}
            onClick={onCreate}
          >
            Create {start} project
          </BrandButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default BaseNewProjectDialog;
