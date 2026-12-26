import { Field } from "@solana/ui/field";
import { Input, type InputProps } from "@solana/ui/input";
import type {
  ChangeEvent,
  ComponentProps,
  Dispatch,
  ReactNode,
  SetStateAction,
} from "react";
import { useState } from "react";

/** Returns `false`, or throws with the reason, for a value that is wrong */
export type Validator = (value: string) => boolean | void;

/** What a check found: nothing wrong, wrong with no reason, or wrong and why */
export type CheckResult = string | true | undefined;

/**
 * The old kit's check (`components/Input`), the one both fields below run on
 * every change: `false` is wrong with no reason, a throw is wrong with its
 * message, and anything else is fine
 */
export const checkWith =
  (validator: Validator | undefined) =>
  (value: string): CheckResult => {
    if (validator === undefined) return undefined;
    try {
      return validator(value) === false ? true : undefined;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  };

/** What the explorer's dialogs hold for a field: `null` once cleared, as the old input's contract */
export type InputError = string | boolean | null;

type ValidatedInputProps = ComponentProps<typeof Input> & {
  value: string;
  error?: InputError;
  setError?: Dispatch<SetStateAction<any>>;
  validator?: Validator;
};

/**
 * The design system's `Input` that checks its value as it changes, with the
 * contract of the old `components/Input`: the error is reset to `null`, then
 * the check's result, if any, goes to `setError`. A bad value is shown as the
 * input's invalid edge (`data-invalid`, which a `Field` around it sets too);
 * the message itself is the `Field.Error` of its field.
 */
export const ValidatedInput = ({
  error,
  setError,
  validator,
  onChange,
  ...props
}: ValidatedInputProps) => {
  const check = checkWith(validator);
  return (
    <Input
      autoComplete="off"
      data-invalid={error ? "" : undefined}
      {...props}
      onChange={(ev) => {
        // eslint-disable-next-line unicorn/no-null -- the old input's contract: a cleared error is `null`
        setError?.(null);
        const found = check(ev.target.value);
        if (found !== undefined) setError?.(found);
        onChange?.(ev);
      }}
    />
  );
};

type ValidatedFieldProps = Omit<InputProps, "value" | "onChange"> & {
  value: string;
  onChange?: (ev: ChangeEvent<HTMLInputElement>) => void;
  validator?: Validator;
  /** The reason shown under the field, held by the caller */
  error?: string | boolean;
  /** Told what the check found on each change, `undefined` once fine */
  setError?: Dispatch<SetStateAction<any>>;
  /** The field's label, above it */
  label?: ReactNode;
  /** The field's class: its place in the layout */
  className?: string;
};

/**
 * `ValidatedInput`'s check in a whole `Field`, label and message included,
 * for the wallet's forms: the field shows as invalid while the check fails,
 * and a string `error` is shown under it
 */
export const ValidatedField = ({
  validator,
  error,
  setError,
  onChange,
  label,
  className,
  ...props
}: ValidatedFieldProps) => {
  const [isInvalid, setIsInvalid] = useState(false);
  const check = checkWith(validator);

  const handleChange = (ev: ChangeEvent<HTMLInputElement>) => {
    const found = check(ev.target.value);
    setError?.(found);
    setIsInvalid(found !== undefined);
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

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("shared/ds/validated-input", () => {
    it("checkWith finds nothing wrong without a validator", () => {
      expect(checkWith(undefined)("x")).toBeUndefined();
    });

    it("checkWith reads a false as wrong with no reason", () => {
      expect(checkWith(() => false)("x")).toBe(true);
    });

    it("checkWith reads a throw as wrong with its message", () => {
      const validator = () => {
        throw new Error("Too long");
      };
      expect(checkWith(validator)("x")).toBe("Too long");
    });

    it("checkWith finds a value that passes fine", () => {
      expect(checkWith(() => true)("x")).toBeUndefined();
    });
  });
}
