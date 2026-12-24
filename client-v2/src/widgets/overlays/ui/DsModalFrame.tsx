import type { ReactNode } from "react";

import type {
  DialogSize,
  SubmitVariant as DsVariant,
} from "@/shared/ds/modal-frame";
import { BaseModalFrame } from "@/shared/ds/modal-frame";
import { useViewport } from "@/shared/lib/hooks/use-viewport";

import type { ModalSize, SubmitVariant } from "./BaseModalFrame";
import { useRequestDismiss } from "./modal-layer";
import type { ModalFrameProps } from "./use-modal-frame";
import { useModalFrame } from "./use-modal-frame";

export type DsModalFrameProps = ModalFrameProps & {
  /** A line under the title, read with it as the dialog's description */
  description?: ReactNode;
};

/**
 * The old sizes in the design system's widths: `narrow` (432) is `sm` (400),
 * `default` (576) `md` (560), and `wide` (1024, a code or a table) `xl` (960)
 */
const SIZE: Record<ModalSize, DialogSize> = {
  narrow: "sm",
  default: "md",
  wide: "xl",
};

/**
 * The old submit faces in the design system's: the theme's primary is the
 * brand purple, so the stock submit and the brand one are both `primary`
 */
const VARIANT: Record<SubmitVariant, DsVariant> = {
  default: "primary",
  brand: "primary",
  outline: "tertiary",
  destructive: "danger",
};

/**
 * The frame of a dialog opened with `PgView.openModal` or `setModal`, drawn
 * with the Solana design system's `Dialog`. It takes `ModalFrame`'s props, so
 * a dialog moves by swapping the frame, and behaves as `ModalFrame` does
 * (`useModalFrame`): a submit closes the dialog with what it returned, one
 * that throws keeps it open with the message, and while it runs the dialog
 * cannot be dismissed. `ModalHost` hosts both frames, so either can stack on
 * the other. The body is a design-system area: it renders in Base UI's
 * portal, so the dialog's content moves with the frame.
 */
export const DsModalFrame = ({
  name,
  title,
  description,
  buttonProps,
  size = "default",
  openFocus,
  children,
}: DsModalFrameProps) => {
  const frame = useModalFrame({ name, title, buttonProps });
  const requestDismiss = useRequestDismiss();
  const phone = useViewport() === "phone";

  // Under another dialog: draw no second dialog, as `ModalFrame` does
  if (!frame.isTop) return <div hidden>{children}</div>;

  return (
    <BaseModalFrame
      title={frame.title}
      description={description}
      error={frame.error}
      submit={
        buttonProps && {
          text: buttonProps.text,
          status: frame.status,
          variant: VARIANT[buttonProps.variant ?? "default"],
          icon: buttonProps.icon,
          onSubmit: frame.submit,
          onCancel: frame.cancel,
        }
      }
      size={SIZE[size]}
      openFocus={openFocus}
      phone={phone}
      onDismiss={requestDismiss}
      getReturnTarget={frame.getReturnTarget}
    >
      {children}
    </BaseModalFrame>
  );
};
