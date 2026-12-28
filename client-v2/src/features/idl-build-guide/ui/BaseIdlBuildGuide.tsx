import {
  RiArrowRightLine,
  RiBracesFill,
  RiBracesLine,
  RiCheckLine,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Dialog } from "@solana/ui/dialog";
import { FileUpload } from "@solana/ui/file-upload";
import { icon } from "@solana/ui/icon";
import { Radio } from "@solana/ui/radio";
import { RadioGroup } from "@solana/ui/radio-group";
import { Tooltip } from "@solana/ui/tooltip";
import type { ReactNode } from "react";
import { useId, useState } from "react";

import { AsyncButton } from "@/shared/ds/async-button";
import { CopyButton } from "@/shared/ds/copy-button";
import { ignoreSwipe } from "@/shared/ds/ignore-swipe";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { cn } from "@/shared/lib/utils";
// TODO(B1): the design system's CodeBlock; the old kit's draws until it lands
import {
  CodeBlock,
  CodeBlockContent,
  CodeBlockLine,
} from "@/shared/ui/code-block";

import type {
  Command,
  CommandStepId,
  GuideStep,
  IdlBuildMethod,
} from "../model/steps";
import { IDL_PATH, isIdlBuildMethod } from "../model/steps";

/** The "Download project" button's state; `failed` carries what to show under it */
export type Download = { state: "idle" } | { state: "failed"; message: string };

/** What became of the file dropped on the last step */
export type Landing = "waiting" | "loaded" | "refused";

/** Whether the project can follow the guide; a Native export has no Anchor program for `idl-build` to read */
export type Availability = "available" | "coming-soon";

export interface BaseIdlBuildGuideProps {
  availability: Availability;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  method: IdlBuildMethod;
  onMethod: (method: IdlBuildMethod) => void;
  /** The selected method's steps between the download and the upload */
  steps: GuideStep[];
  download: Download;
  onDownload: () => Promise<void>;
  /** A step's command reached the clipboard */
  onCopied: (step: CommandStepId) => void;
  landing: Landing;
  /** The IDL file dropped or picked on the last step */
  onIdlFile: (file: File) => void;
  /** "Go to Interact" once the IDL is loaded; the dialog has closed */
  onInteract: () => void;
  /** The trigger's size; `md` unless it sits in a stage's action row */
  size?: TriggerSize;
}

/** The sizes the trigger takes: a toolbar's, or a stage action row's */
export type TriggerSize = "md" | "lg";

const TRIGGER = "Build the IDL locally";

const JsonIcon = icon(RiBracesLine, RiBracesFill);

/** Both methods stay in view, each with what it needs, so the choice reads before a click */
const METHODS: { value: IdlBuildMethod; label: string; needs: string }[] = [
  { value: "docker", label: "Docker", needs: "Only Docker needed" },
  {
    value: "local",
    label: "Local toolchain",
    needs: "Rust, Solana CLI, Anchor",
  },
];

/** For either method, since `anchor idl build` compiles and runs the project's code, whoever wrote it */
const TRUST_NOTE =
  "The build runs this project's code: build only code you trust, and use Docker for someone else's project.";

/**
 * A step is its number and its control. `block` lines the number up with the
 * first line of a 12px-padded block; a row of controls centres it instead.
 */
const Step = ({
  n,
  block,
  children,
}: {
  n: number;
  block: boolean;
  children: ReactNode;
}) => (
  <li className={cn("flex gap-md", !block && "items-center")}>
    <span
      aria-hidden="true"
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-full bg-emphasized type-mono-xs text-subtle",
        block && "mt-2.5"
      )}
    >
      {n}
    </span>
    <div className="flex min-w-0 flex-1 flex-col gap-xs">{children}</div>
  </li>
);

/**
 * Commands with no header and no line numbers. Long lines wrap with a
 * hanging indent, so what gets copied can be read; Copy stays visible.
 */
const CommandBlock = ({
  p,
  command,
}: {
  p: BaseIdlBuildGuideProps;
  command: Command;
}) => (
  <CodeBlock className="relative">
    <CopyButton
      value={command.lines.join("\n")}
      label="Copy command"
      className="absolute end-2.5 top-2.5"
      onCopied={() => p.onCopied(command.id)}
      onError={reportButtonFailure("copy the command")}
    />
    <CodeBlockContent className="p-3 pr-11">
      {command.lines.map((line) => (
        <CodeBlockLine
          key={line}
          className="pl-[2ch] -indent-[2ch] break-words whitespace-pre-wrap before:hidden"
        >
          {line}
        </CodeBlockLine>
      ))}
    </CodeBlockContent>
  </CodeBlock>
);

/** The toolchain install, open: its commands are what an engineer reads to pick a method */
const Install = ({
  p,
  step,
}: {
  p: BaseIdlBuildGuideProps;
  step: Extract<GuideStep, { kind: "install" }>;
}) => (
  <div className="flex flex-col gap-lg">
    {/* pt-3 matches a code block's padding, so the step number lines up */}
    <p className="pt-3 type-body-sm">
      {step.title} <span className="text-subtle">if missing</span>
    </p>
    {step.tools.map((tool) => (
      <div key={tool.command.id} className="flex flex-col gap-xs">
        <p className="type-body-xs text-subtle">{tool.name}</p>
        <CommandBlock p={p} command={tool.command} />
      </div>
    ))}
    <p className="type-body-xs text-subtle">{step.note}</p>
  </div>
);

const DownloadStep = ({ p }: { p: BaseIdlBuildGuideProps }) => (
  <Step n={1} block={false}>
    <div className="flex flex-wrap items-center gap-x-md gap-y-xs">
      <AsyncButton
        variant="tertiary"
        size="sm"
        loadingText="Downloading…"
        onClick={p.onDownload}
        onError={reportButtonFailure("download the project")}
      >
        Download project
      </AsyncButton>
      <span className="type-body-sm text-subtle">
        and open a terminal in its folder
      </span>
    </div>
    {p.download.state === "failed" && (
      <p role="alert" className="type-body-xs text-danger">
        {p.download.message}
      </p>
    )}
  </Step>
);

/**
 * The last step, fixed at the dialog's foot: the place to come back to from
 * the terminal. The IDL lands here, and the foot says whether it was one.
 */
const Foot = ({ p, n }: { p: BaseIdlBuildGuideProps; n: number }) => {
  // The drop zone keeps no file. FileUpload empties its input when this
  // changes, so a new empty array after each accepted file lets the same one
  // be picked again; a file of the wrong type it lets go of itself
  const [noFiles, setNoFiles] = useState<File[]>([]);

  return (
    <Dialog.Footer>
      {p.landing === "loaded" ? (
        <div role="status" className="flex items-center gap-md">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-success-muted text-success">
            <RiCheckLine aria-hidden className="size-icon-xs" />
          </span>
          <p className="min-w-0 flex-1 type-body-sm-strong">IDL loaded</p>
          <Button
            endIcon={<RiArrowRightLine aria-hidden />}
            onClick={() => {
              p.onOpenChange(false);
              p.onInteract();
            }}
          >
            Go to Interact
          </Button>
        </div>
      ) : (
        <ol aria-label="Upload the IDL">
          <Step n={n} block>
            <FileUpload.Root
              data-slot="drop-zone"
              accept=".json"
              value={noFiles}
              onValueChange={(files) => {
                setNoFiles([]);
                if (files[0]) p.onIdlFile(files[0]);
              }}
              // Every file reaches `onIdlFile`, as a drop always did: the
              // guide itself says when one is not an IDL
              onFileReject={(rejected) =>
                rejected[0]?.reasons.includes("type") &&
                p.onIdlFile(rejected[0].file)
              }
            >
              <FileUpload.Dropzone size="sm">
                <JsonIcon aria-hidden />
                <span className="min-w-0 flex-1 truncate text-strong">
                  Drop {IDL_PATH} or browse
                </span>
              </FileUpload.Dropzone>
            </FileUpload.Root>
            {p.landing === "refused" && (
              <p role="alert" className="type-body-xs text-danger">
                That file is not an Anchor IDL.
              </p>
            )}
          </Step>
        </ol>
      )}
    </Dialog.Footer>
  );
};

/** A disabled button takes no pointer events, so its wrapper holds the tooltip */
const ComingSoonTrigger = ({ size }: { size?: TriggerSize }) => (
  <Tooltip.Root>
    <Tooltip.Trigger render={<div />}>
      <Button variant="secondary" size={size} aria-label={TRIGGER} disabled>
        {TRIGGER}
      </Button>
    </Tooltip.Trigger>
    <Tooltip.Portal>
      <Tooltip.Positioner>
        <Tooltip.Popup>Coming soon</Tooltip.Popup>
      </Tooltip.Positioner>
    </Tooltip.Portal>
  </Tooltip.Root>
);

/**
 * The button that opens the guide, and the guide: a method picker, then the
 * download, the method's steps, and the IDL's upload at the foot. Only the
 * steps scroll, so the picker and the upload stay in view.
 */
const Guide = ({
  p,
  noteId,
}: {
  p: BaseIdlBuildGuideProps;
  noteId: string;
}) => (
  <Dialog.Root
    open={p.open}
    onOpenChange={ignoreSwipe((open) => p.onOpenChange(open))}
  >
    <Dialog.Trigger
      render={<Button variant="secondary" size={p.size} aria-label={TRIGGER} />}
    >
      {TRIGGER}
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Backdrop />
      <Dialog.Popup size="lg">
        {/* Not scrolled with the steps (`shrink-0`): the popup lets each of
            its parts but the foot scroll */}
        <div className="shrink-0 gap-xl!">
          <Dialog.Header>
            <Dialog.Title>Build the IDL on your machine</Dialog.Title>
            <Dialog.Description className="sr-only">
              Interact needs the program&apos;s IDL. Build it locally and upload
              it here.
            </Dialog.Description>
          </Dialog.Header>
          <div className="flex flex-col gap-md">
            <RadioGroup
              aria-label="IDL build method"
              aria-describedby={noteId}
              value={p.method}
              onValueChange={(value) => {
                if (isIdlBuildMethod(value)) p.onMethod(value);
              }}
              className="grid grid-cols-1 gap-md sm:grid-cols-2"
            >
              {METHODS.map((m) => (
                <label
                  key={m.value}
                  className="flex cursor-pointer items-start gap-md rounded-card border border-default p-md transition-colors hover:bg-elevated-hover has-[[data-checked]]:border-default-selected has-[[data-checked]]:bg-brand-subtle"
                >
                  <Radio.Root
                    value={m.value}
                    aria-label={m.label}
                    className="mt-0.5"
                  >
                    <Radio.Indicator />
                  </Radio.Root>
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="type-body-sm-strong">{m.label}</span>
                    <span className="type-body-xs text-subtle">{m.needs}</span>
                  </span>
                </label>
              ))}
            </RadioGroup>
            <p id={noteId} className="type-body-xs text-subtle">
              {TRUST_NOTE}
            </p>
          </div>
        </div>
        <ol aria-label="Steps" className="gap-xl! pt-0! [scrollbar-width:none]">
          <DownloadStep p={p} />
          {p.steps.map((step, i) => (
            <Step
              key={step.kind === "command" ? step.command.id : step.kind}
              n={i + 2}
              block
            >
              {step.kind === "command" ? (
                <CommandBlock p={p} command={step.command} />
              ) : (
                <Install p={p} step={step} />
              )}
            </Step>
          ))}
        </ol>
        <Foot p={p} n={p.steps.length + 2} />
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
);

const BaseIdlBuildGuide = (p: BaseIdlBuildGuideProps) => {
  const noteId = useId();
  if (p.availability === "coming-soon") {
    return <ComingSoonTrigger size={p.size} />;
  }
  return <Guide p={p} noteId={noteId} />;
};

export default BaseIdlBuildGuide;
