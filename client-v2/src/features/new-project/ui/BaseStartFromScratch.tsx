import { Button } from "@solana/ui/button";
import { Field } from "@solana/ui/field";
import { Input } from "@solana/ui/input";
import { useId } from "react";

import { SEGMENTED_ITEM, SEGMENTED_TRACK } from "@/shared/ds/segmented-look";
import { useIsMobile } from "@/shared/lib/hooks/use-mobile";
import { cn } from "@/shared/lib/utils";
import { Segmented, SegmentedItem } from "@/shared/ui/segmented";

export interface ScratchFramework {
  name: FrameworkName;
  icon: string;
  /** The icon is drawn in a circle */
  circle?: boolean;
}

/** The control across the form's width, its choices side by side in the settings look */
const FRAMEWORK_TRACK = cn(SEGMENTED_TRACK, "w-full flex-nowrap gap-xs");

/** A segment is a logo, a name and what it is: left-aligned and as tall as the two lines */
const FRAMEWORK_ITEM = cn(
  SEGMENTED_ITEM,
  "h-auto min-w-0 flex-1 justify-start gap-md px-md py-md text-start max-md:py-sm data-[slot=segmented-item]:rounded-control-sm!"
);

/**
 * The name field at the Start button's height: the input's scale ends at
 * `lg`, so the last step is set inline from the control scale's `xl`
 */
const XL_FIELD = { height: "var(--size-control-xl)" } as const;

/** What each framework is, under its name */
const FRAMEWORK_LINE: Partial<Record<FrameworkName, string>> = {
  Anchor: "Rust with the Anchor framework",
  Native: "Rust with no framework",
};

/**
 * Where Start stands. `creating` and `invalid` hold Start; `failed` keeps
 * it usable, so a press after a failure is a retry
 */
export type Start =
  | { state: "idle" }
  | { state: "creating" }
  | { state: "invalid"; error: string }
  | { state: "failed"; error: string };

/** A press makes a project: after a failure it is a retry */
export const canStart = (start: Start) =>
  start.state === "idle" || start.state === "failed";

export interface BaseStartFromScratchProps {
  frameworks: ScratchFramework[];
  framework?: FrameworkName;
  onFramework: (framework: FrameworkName) => void;
  name: string;
  onName: (name: string) => void;
  /** The name a project gets when none is typed */
  placeholder: string;
  start: Start;
  /** Something else runs: Start waits for it */
  held?: boolean;
  onStart: () => void;
}

/**
 * A new project as a short form: a title, then two labelled rows, the
 * framework and the name with Start at its end, and what is wrong with the
 * name under the field. The rows' labels share a column from `md`, so the
 * controls start on one line; below it each label sits over its control and
 * every control is a fingertip tall in the phone's type. The card has no icon
 * or eyebrow of its own: the New project tile above it already says what it
 * is (DES-194).
 */
const BaseStartFromScratch = ({
  frameworks,
  framework,
  onFramework,
  name,
  onName,
  placeholder,
  start,
  held = false,
  onStart,
}: BaseStartFromScratchProps) => {
  const creating = start.state === "creating";
  const usable = canStart(start) && !held;
  // A phone takes the next size down for the field and the button
  const isPhone = useIsMobile();
  const error =
    start.state === "invalid" || start.state === "failed"
      ? start.error
      : undefined;
  const nameId = useId();
  const titleId = useId();

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-xl">
      <h2 id={titleId} className="type-heading-lg text-strong">
        Start from scratch
      </h2>

      {/* Two controls with no visible labels: the title above says what the
          form is, and each control carries its name for a screen reader
          ("Framework", "Project name") */}
      <div className="flex flex-col gap-lg">
        <div className="flex flex-col gap-xs">
          {/* The old kit's radio group, drawn as the settings page draws its
              segmented controls: it picks on the arrow keys, as a radio group
              does, where the design system's toggle group moves focus only */}
          <Segmented
            variant="boxed"
            className={FRAMEWORK_TRACK}
            aria-label="Framework"
            value={framework}
            onValueChange={(f) => {
              // A press on the chosen item clears the group; keep the choice
              if (f) onFramework(f as FrameworkName);
            }}
          >
            {frameworks.map((f) => (
              <SegmentedItem
                key={f.name}
                value={f.name}
                className={FRAMEWORK_ITEM}
              >
                <img
                  src={f.icon}
                  alt=""
                  className={
                    f.circle
                      ? "size-6 shrink-0 rounded-full max-md:size-5"
                      : "size-6 shrink-0 rounded-[4px] max-md:size-5 max-md:rounded-[3px]"
                  }
                />
                <span className="flex min-w-0 flex-col">
                  <span className="type-control-md">{f.name}</span>
                  {FRAMEWORK_LINE[f.name] && (
                    <span className="type-body-xs font-normal text-subtle max-md:hidden">
                      {FRAMEWORK_LINE[f.name]}
                    </span>
                  )}
                </span>
              </SegmentedItem>
            ))}
          </Segmented>
        </div>

        <div className="flex flex-col gap-xs">
          {/* The message goes under the field: the form grows at its foot and
            nothing above or beside it moves (DES-194) */}
          <Field.Root invalid={error !== undefined} className="min-w-0">
            <Input
              id={nameId}
              aria-label="Project name"
              size={isPhone ? "md" : "lg"}
              style={isPhone ? undefined : XL_FIELD}
              className="min-w-0"
              value={name}
              placeholder="Name your project"
              // Left empty, the project takes the framework's default name:
              // said to a screen reader, no longer drawn in the field
              aria-description={`Left empty, the project is named ${placeholder}`}
              onChange={(e) => onName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && usable) onStart();
              }}
            />
            <Field.Error match={error !== undefined} role="alert">
              {error}
            </Field.Error>
          </Field.Root>
          <Button
            type="button"
            variant="primary"
            size={isPhone ? "md" : "xl"}
            className="mt-xs w-full"
            disabled={!usable}
            aria-busy={creating || undefined}
            onClick={onStart}
          >
            Start
          </Button>
        </div>
      </div>
    </section>
  );
};

export default BaseStartFromScratch;
