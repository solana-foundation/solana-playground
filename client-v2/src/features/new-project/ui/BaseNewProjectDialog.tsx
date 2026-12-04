import { ArrowRight } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useId } from "react";

import { useViewport } from "@/shared/lib/hooks/use-viewport";
import { useVisualViewport } from "@/shared/lib/hooks/use-visual-viewport";
import { BrandButton } from "@/shared/ui/brand-button";
import { Button } from "@/shared/ui/button";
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
 * footer beside the chosen framework's version. The list, the phone's
 * version, and "Follow a tutorial" scroll above the name and Create, which
 * stay in view: below `md` the dialog fills the visual viewport, above an
 * on-screen keyboard, and from `md` it stops at the window's height. "Follow a tutorial" sits outside the list: it makes no project,
 * so the name and Create never change shape.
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
        className="flex flex-col gap-4 md:max-h-[calc(100dvh-2rem)] md:max-w-lg max-md:top-[var(--vv-top,0px)] max-md:left-[var(--vv-left,0px)] max-md:h-[var(--vv-height,100dvh)] max-md:w-[var(--vv-width,100%)] max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none max-md:overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
        </DialogHeader>

        {/* The padding keeps focus rings clear of the scroll area's clipping */}
        <div className="-m-1 flex min-h-0 flex-col gap-4 overflow-y-auto p-1 max-md:flex-1">
          <span
            id={startLabelId}
            className="text-caption font-label text-muted-foreground max-md:text-control"
          >
            Start
          </span>
          <RadioGroup
            aria-labelledby={startLabelId}
            value={start}
            onValueChange={(next) => onStart(next as ProjectStart)}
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

          {isPhone && versionPick}

          <Button
            type="button"
            variant="ghost"
            className="h-auto flex-col items-start gap-0 border-border p-3 text-left whitespace-normal max-md:min-h-14"
            // A late Create would close the Tutorials page this opens
            disabled={isCreating}
            onClick={onFollowTutorial}
          >
            <span className="flex items-center gap-1.5 text-control font-act text-foreground">
              Follow a tutorial
              <ArrowRight
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground transition-transform group-hover/button:translate-x-0.5 motion-reduce:transition-none"
              />
            </span>
            <span className="text-caption font-read text-muted-foreground">
              New to Solana? Learn step by step.
            </span>
          </Button>
        </div>

        <div className="flex flex-col gap-1.5">
          <label
            htmlFor={nameId}
            className="text-caption font-label text-muted-foreground max-md:text-control"
          >
            Name
          </label>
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
              if (e.key === "Enter" && canPress) onCreate();
            }}
          />
          {/* One line kept for the message, so showing it moves and resizes nothing */}
          <div className="min-h-[1lh] text-sm">
            <FieldError id={errorId}>{error}</FieldError>
          </div>
        </div>

        <DialogFooter className="max-md:contents md:items-center md:justify-end">
          {!isPhone && (
            <div className="empty:hidden md:mr-auto">{versionPick}</div>
          )}
          <BrandButton
            type="button"
            variant="accent"
            className="max-md:h-12"
            disabled={!canPress}
            aria-busy={isCreating || undefined}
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
