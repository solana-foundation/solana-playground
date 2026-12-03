import { Field } from "@solana/ui/field";
import { Input, type InputProps } from "@solana/ui/input";
import type { ChangeEvent, Dispatch, ReactNode, SetStateAction } from "react";
import { useState } from "react";

/** What the validator said: nothing wrong, wrong, or wrong and why */
type InputError = string | boolean | undefined;

type ValidatedInputProps = Omit<InputProps, "value" | "onChange"> & {
  value: string;
  onChange?: (ev: ChangeEvent<HTMLInputElement>) => void;
  /** Throws (with the reason) or returns `false` for a value that is wrong */
  validator?: (value: string) => boolean | void;
  /** The reason shown under the field, held by the caller */
  error?: InputError;
  /** Told what the validator said on each change */
  setError?: Dispatch<SetStateAction<any>>;
  /** The field's label, above it */
  label?: ReactNode;
  /** The field's class: its place in the layout */
  className?: string;
};

/**
 * The design system's `Input` in a `Field`, with the old kit's `Input`
 * validation (`components/Input`): on every change the validator runs, the
 * field shows as invalid while it throws or returns `false`, and `setError`
 * hears the reason. A string `error` is shown under the field.
 */
export const ValidatedInput = ({
  validator,
  error,
  setError,
  onChange,
  label,
  className,
  ...props
}: ValidatedInputProps) => {
  const [isInvalid, setIsInvalid] = useState(false);

  const handleChange = (ev: ChangeEvent<HTMLInputElement>) => {
    let next: InputError;
    if (validator) {
      try {
        if (validator(ev.target.value) === false) next = true;
      } catch (err) {
        next = err instanceof Error ? err.message : String(err);
      }
    }
    setError?.(next);
    setIsInvalid(Boolean(next));
    onChange?.(ev);
  };

  return (
    <Field.Root invalid={isInvalid || Boolean(error)} className={className}>
      {label && <Field.Label>{label}</Field.Label>}
      <Input autoComplete="off" {...props} onChange={handleChange} />
      {typeof error === "string" && error && (
        <Field.Error match>{error}</Field.Error>
      )}
    </Field.Root>
  );
};
