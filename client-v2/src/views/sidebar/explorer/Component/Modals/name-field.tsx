import { Field } from "@solana/ui/field";
import type { ComponentProps, ReactNode } from "react";

import type { InputError } from "@/shared/ds/validated-input";
import { ValidatedInput } from "@/shared/ds/validated-input";

type NameFieldProps = ComponentProps<typeof ValidatedInput> & {
  /** The label above the input; none leaves the input to its `aria-label` */
  label?: ReactNode;
};

/**
 * A validated input with its label above and its message below (a field of
 * the design system): the message is the validator's, shown while `error` is
 * one, and an `error` of `true` marks the input invalid with no message.
 */
export const NameField = ({ label, error, ...props }: NameFieldProps) => (
  <Field.Root invalid={!!error}>
    {label && <Field.Label>{label}</Field.Label>}
    <ValidatedInput error={error} {...props} />
    <Field.Error match={isMessage(error)}>{error}</Field.Error>
  </Field.Root>
);

const isMessage = (error: InputError | undefined) =>
  typeof error === "string" && error !== "";
