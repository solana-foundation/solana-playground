import { RiArrowRightLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Field } from "@solana/ui/field";
import { Input } from "@solana/ui/input";
import { Radio } from "@solana/ui/radio";
import { RadioGroup } from "@solana/ui/radio-group";
import type { CSSProperties, ReactNode } from "react";
import { useId } from "react";

import { useViewport } from "@/shared/lib/hooks/use-viewport";
import { useVisualViewport } from "@/shared/lib/hooks/use-visual-viewport";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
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

/** No "latest" label: the newest offered version may trail the framework's releases */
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
      <span className="type-body-sm text-subtle">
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
 * Drawn with the design system's parts on the old kit's `Dialog`: on a phone the design system's dialog is a bottom sheet, and
 * this one fills the part of the screen above the keyboard.
 *
 * "Follow a tutorial" sits outside the "Start" list because it makes no
 * project, so the name and Create never change shape.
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
  const isCreating = creation.state === "creating";
  const canPress = canCreate(creation);
  const error =
    creation.state === "invalid" || creation.state === "failed"
      ? creation.error
      : undefined;
  const startLabelId = useId();
  const nameId = useId();
  const errorId = useId();
  const idPrefix = useId();
  // iOS Safari and Android Chrome 108+ shrink only the visual viewport for the keyboard, so `dvh` keeps the full height
  const visible = useVisualViewport(open);
  // One version control in the tree: CSS alone cannot move it between the scrolled part and the footer
  const isPhone = useViewport() === "phone";
  const versionPick = versions.length > 0 && (
    <VersionPick
      start={start}
      versions={versions}
      version={version}
      onVersion={onVersion}
    />
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-ds
        aria-describedby={undefined}
        style={
          visible &&
          ({
            "--vv-width": `${visible.width}px`,
            "--vv-height": `${visible.height}px`,
            "--vv-left": `${visible.offsetLeft}px`,
            "--vv-top": `${visible.offsetTop}px`,
          } as CSSProperties)
        }
        className="flex flex-col gap-(--gap-xl) rounded-overlay bg-overlay p-(--padding-2xl) text-strong shadow-elevation-5 max-md:gap-(--gap-lg) max-md:p-(--padding-xl) md:max-h-[calc(100dvh-2rem)] md:max-w-[calc(560px*var(--layout-measure))] max-md:top-[var(--vv-top,0px)] max-md:left-[var(--vv-left,0px)] max-md:h-[var(--vv-height,100dvh)] max-md:w-[var(--vv-width,100%)] max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none max-md:overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle className="type-heading-md text-strong">
            New project
          </DialogTitle>
        </DialogHeader>

        {/* The padding keeps focus rings clear of the scroll area's clipping */}
        <div className="-m-1 flex min-h-0 flex-col gap-md overflow-y-auto p-1 max-md:flex-1">
          <span id={startLabelId} className="type-label-md text-strong">
            Start
          </span>
          <RadioGroup
            aria-labelledby={startLabelId}
            value={start}
            onValueChange={(next: ProjectStart) => onStart(next)}
          >
            {starts.map((s, i) => {
              // By place: a name with a space would split an `aria-labelledby`
              const id = `${idPrefix}-${i}`;
              return (
                <label
                  key={s.name}
                  htmlFor={id}
                  className="flex cursor-pointer items-center gap-md rounded-control border border-default p-md transition-colors hover:border-default-hover has-data-checked:border-default-selected max-md:min-h-14"
                >
                  <Radio.Root
                    id={id}
                    value={s.name}
                    // The name alone, with the line under it as the description
                    aria-labelledby={`${id}-name`}
                    aria-describedby={`${id}-description`}
                  >
                    <Radio.Indicator />
                  </Radio.Root>
                  <span aria-hidden="true" className="flex size-5 items-center">
                    {s.icon}
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span
                      id={`${id}-name`}
                      className="type-control-md text-strong"
                    >
                      {s.name}
                    </span>
                    <span
                      id={`${id}-description`}
                      className="type-body-xs text-subtle"
                    >
                      {s.description}
                    </span>
                  </span>
                </label>
              );
            })}
          </RadioGroup>

          {isPhone && versionPick}

          <Button
            type="button"
            variant="tertiary"
            className="group/tutorial h-auto! w-full shrink-0 justify-start p-(--padding-md)! text-start whitespace-normal max-md:min-h-14"
            // A late Create would close the Tutorials page this opens
            disabled={isCreating}
            onClick={onFollowTutorial}
          >
            <span className="flex min-w-0 flex-col items-start">
              <span className="flex items-center gap-xs type-control-md text-strong">
                Follow a tutorial
                <RiArrowRightLine
                  aria-hidden="true"
                  className="size-icon-sm shrink-0 text-subtle transition-transform group-hover/tutorial:translate-x-0.5 motion-reduce:transition-none"
                />
              </span>
              <span className="type-body-xs font-normal text-subtle">
                New to Solana? Learn step by step.
              </span>
            </span>
          </Button>
        </div>

        <Field.Root
          invalid={error !== undefined}
          className="flex flex-col gap-xs"
        >
          <label htmlFor={nameId} className="type-label-md text-strong">
            Name
          </label>
          <Input
            id={nameId}
            aria-label="Project name"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            size="lg"
            value={name}
            placeholder={placeholder}
            onChange={(e) => onName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canPress) onCreate();
            }}
          />
          {/* One line kept for the message, so showing it moves and resizes nothing */}
          <div className="min-h-[1lh] type-body-sm">
            {error && (
              <p id={errorId} role="alert" className="text-danger">
                {error}
              </p>
            )}
          </div>
        </Field.Root>

        <DialogFooter className="-mx-(--padding-2xl) -mb-(--padding-2xl) rounded-b-none border-separator bg-transparent px-(--padding-2xl) py-(--padding-xl) max-md:contents md:items-center md:justify-end">
          {!isPhone && (
            <div className="empty:hidden md:mr-auto">{versionPick}</div>
          )}
          <Button
            type="button"
            variant="primary"
            size="lg"
            disabled={!canPress}
            aria-busy={isCreating || undefined}
            onClick={onCreate}
          >
            Create {start} project
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default BaseNewProjectDialog;
