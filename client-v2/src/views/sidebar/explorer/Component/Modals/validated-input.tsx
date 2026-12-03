import { Input } from "@solana/ui/input";
import type { ComponentProps, Dispatch, SetStateAction } from "react";

/** What a field holds for a failed check: a message, or just "invalid" */
type InputError = string | boolean | null;

type ValidatedInputProps = ComponentProps<typeof Input> & {
  value: string;
  error?: InputError;
  setError?: Dispatch<SetStateAction<any>>;
  /** Returns `false`, or throws with the message to show, for a bad value */
  validator?: (value: string) => boolean | void;
};

/**
 * The design system's `Input` that checks its value as it changes, with the
 * contract of the old `components/Input`: the error is reset, then the
 * validator runs, and a `false` or a thrown message goes to `setError`. A
 * bad value is shown as the input's invalid edge (`data-invalid`, which a
 * `Field` around it sets too); the message itself is the `Field.Error` of
 * its field.
 */
export const ValidatedInput = ({
  error,
  setError,
  validator,
  onChange,
  ...props
}: ValidatedInputProps) => (
  <Input
    autoComplete="off"
    data-invalid={error ? "" : undefined}
    {...props}
    onChange={(ev) => {
      // Reset the error, then check the value
      // eslint-disable-next-line unicorn/no-null -- the old input's contract: a cleared error is `null`
      setError?.(null);
      if (validator) {
        try {
          if (validator(ev.target.value) === false) setError?.(true);
        } catch (err: any) {
          setError?.(err.message);
        }
      }

      onChange?.(ev);
    }}
  />
);

export type { InputError };
