import { Alert } from "@solana/ui/alert";
import type { ComponentProps, ReactNode } from "react";

/**
 * A note in the assistant's column, on the design system's `Alert`: an
 * optional title, the words, and its actions under them (`sm` buttons, the
 * main one `raised`, the rest `ghost`). No tone icon, as the callouts it
 * replaces had none. A note without a title sets its words at the base size,
 * as the DS asks.
 *
 * `data-slot="alert-title"` and `"alert-actions"` name the title and the
 * actions for the tests, which read them.
 */
export const Notice = ({
  tone = "neutral",
  title,
  children,
  actions,
  descriptionClassName,
  ...props
}: Omit<ComponentProps<typeof Alert.Root>, "title"> & {
  title?: ReactNode;
  actions?: ReactNode;
  descriptionClassName?: string;
}) => (
  <Alert.Root tone={tone} {...props}>
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      {title && <Alert.Title data-slot="alert-title">{title}</Alert.Title>}
      <Alert.Description
        className={[title ? "" : "type-body-sm", descriptionClassName]
          .filter(Boolean)
          .join(" ")}
      >
        {children}
      </Alert.Description>
      {actions && (
        <div data-slot="alert-actions" className="mt-xs flex flex-wrap gap-2xs">
          {actions}
        </div>
      )}
    </div>
  </Alert.Root>
);
