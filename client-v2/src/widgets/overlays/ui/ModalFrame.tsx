import { useViewport } from "@/shared/lib/hooks/use-viewport";

import { BaseModalFrame } from "./BaseModalFrame";
import type { ModalFrameProps } from "./use-modal-frame";
import { useModalFrame } from "./use-modal-frame";

export type { ModalFrameProps, ModalSubmit } from "./use-modal-frame";
export { SubmitCancelled } from "./use-modal-frame";

/**
 * The frame of a dialog opened with `PgView.openModal` or `setModal`, drawn
 * with the old kit. `DsModalFrame` takes the same props and draws the design
 * system's dialog; what both do is `useModalFrame`.
 */
export const ModalFrame = ({
  name,
  title,
  buttonProps,
  size = "default",
  openFocus,
  children,
}: ModalFrameProps) => {
  const frame = useModalFrame({ name, title, buttonProps });
  const phone = useViewport() === "phone";

  // Radix sends focus to the dialog's `Trigger`, and these dialogs open with
  // none, so without this focus is lost to `<body>`
  const returnFocus = (event: Event) => {
    event.preventDefault();
    frame.getReturnTarget()?.focus();
  };

  // Under another dialog: draw no second dialog content. Only the state held
  // above this frame survives; the frame's subtree remounts when it is on
  // top again (see `ModalLayerContext`)
  if (!frame.isTop) return <div hidden>{children}</div>;

  return (
    <BaseModalFrame
      phone={phone}
      title={frame.title}
      error={frame.error}
      submit={
        buttonProps && {
          text: buttonProps.text,
          status: frame.status,
          variant: buttonProps.variant ?? "default",
          icon: buttonProps.icon,
          onSubmit: () => void frame.submit(),
          onCancel: frame.cancel,
        }
      }
      size={size}
      openFocus={openFocus}
      onCloseAutoFocus={returnFocus}
    >
      {children}
    </BaseModalFrame>
  );
};
