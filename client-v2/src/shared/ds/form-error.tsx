import type { ComponentProps } from "react";

type FormErrorProps = Omit<ComponentProps<"p">, "children"> & {
  /** What to change; nothing is drawn while it is empty */
  children: string;
};

/** Why a dialog's form was refused, above its fields */
export const FormError = ({ children, ...props }: FormErrorProps) =>
  children ? (
    <p role="alert" className="type-body-sm text-danger" {...props}>
      {children}
    </p>
  ) : undefined;
