import { Badge } from "@solana/ui/badge";
import { Field } from "@solana/ui/field";
import type { ReactNode } from "react";

interface BaseSettingRowProps {
  name: string;
  description?: string;
  /** The help line's test id, kept when a line moves into a row */
  descriptionTestId?: string;
  /** A tag after the name, such as "Experimental" */
  tag?: string;
  control: ReactNode;
  /** The control's id, so the name labels it and a press on the name reaches it */
  controlId?: string;
  /** A control that fits beside the text at any width, such as a switch */
  small?: boolean;
  /** Below `LAYOUT_BREAKPOINTS.phone`: a wide control goes under the text */
  phone: boolean;
}

/**
 * One setting as the design system's setting row: its name and one help
 * line, and the control that sets it. The card around it draws the hairlines.
 */
const BaseSettingRow = ({
  name,
  description,
  descriptionTestId,
  tag,
  control,
  controlId,
  small = false,
  phone,
}: BaseSettingRowProps) => {
  const stacked = phone && !small;
  return (
    <Field.Root
      data-layout={stacked ? "stacked" : "inline"}
      className={`min-h-14 px-lg py-5 ${
        stacked
          ? "flex-col items-stretch gap-sm"
          : "flex-row items-center justify-between gap-2xl"
      }`}
    >
      <div className="flex min-w-0 flex-col gap-1.5">
        {/* The strong label is 14px Suisse Book (450); a title here is 13px Regular */}
        <Field.Label
          htmlFor={controlId}
          className="flex items-center gap-xs type-label-sm-strong [--type-label-sm-strong-weight:400]"
        >
          {name}
          {tag && <Badge size="sm">{tag}</Badge>}
        </Field.Label>
        {description && (
          <Field.Description data-testid={descriptionTestId}>
            {description}
          </Field.Description>
        )}
      </div>
      <div
        className={`flex shrink-0 ${
          stacked ? "w-full" : "justify-end self-center"
        } ${!stacked && !small ? "w-[11.5rem]" : ""}`}
      >
        {control}
      </div>
    </Field.Root>
  );
};

export default BaseSettingRow;
