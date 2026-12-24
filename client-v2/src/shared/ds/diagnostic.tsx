import { mergeClass } from "@solana/ui/class-name";
import type * as React from "react";

/*
 * A build error, said the way a person would: what went wrong, where, and
 * the line itself with the fault marked. The compiler's own words sit
 * behind a toggle under it (a `Collapsible`), for whoever wants them. Built
 * from the design system's tokens, as the DS has no part for it; the parts
 * keep the old kit's names (`@/shared/ui/diagnostic`), and their `data-slot`s
 * with them, which the tests read.
 */

function Diagnostic({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="diagnostic"
      role="group"
      className={mergeClass(
        "flex w-full min-w-0 flex-col overflow-hidden rounded-card border border-danger bg-elevated",
        className
      )}
      {...props}
    />
  );
}

/** The danger icon and the title on one line, the compiler's code at its end */
function DiagnosticHeader({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="diagnostic-header"
      className={mergeClass(
        "flex items-start gap-sm px-lg pt-md [&>svg]:size-icon-sm [&>svg]:shrink-0 [&>svg]:text-danger [&>svg]:my-[calc((var(--type-body-sm-strong-line-height)-var(--size-icon-sm))/2)]",
        className
      )}
      {...props}
    />
  );
}

function DiagnosticTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="diagnostic-title"
      className={mergeClass(
        "min-w-0 flex-1 type-body-sm-strong text-strong",
        className
      )}
      {...props}
    />
  );
}

/* The compiler's code for it, E0425 and the like */
function DiagnosticCode({ className, ...props }: React.ComponentProps<"code">) {
  return (
    <code
      data-slot="diagnostic-code"
      className={mergeClass(
        "shrink-0 rounded-full bg-danger-muted px-xs py-0.5 type-mono-xs text-danger lowercase",
        className
      )}
      {...props}
    />
  );
}

/** Under the title, set in from the icon so it reads with the title */
function DiagnosticDescription({
  className,
  ...props
}: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="diagnostic-description"
      className={mergeClass(
        "ps-[calc(var(--padding-lg)+var(--size-icon-sm)+var(--gap-sm))] pe-lg pt-1 type-body-xs text-subtle",
        className
      )}
      {...props}
    />
  );
}

function DiagnosticSource({
  className,
  ...props
}: React.ComponentProps<"pre">) {
  return (
    <pre
      data-slot="diagnostic-source"
      className={mergeClass(
        "mx-lg my-md overflow-x-auto rounded-control border border-default bg-sunken py-xs type-mono-code text-strong",
        className
      )}
      {...props}
    />
  );
}

/* One line of the excerpt. The faulty one gets a danger edge and says why */
function DiagnosticLine({
  className,
  number,
  fault,
  children,
  ...props
}: React.ComponentProps<"div"> & { number: number; fault?: string }) {
  return (
    <div
      data-slot="diagnostic-line"
      data-fault={fault ? "" : undefined}
      className={mergeClass(
        "grid grid-cols-[2.5rem_1fr] border-s-2 border-transparent pe-md data-fault:border-danger data-fault:bg-danger-muted",
        className
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className="pe-md text-end text-subtle select-none"
      >
        {number}
      </span>
      <code className="min-w-0 whitespace-pre">{children}</code>
      {fault && (
        <span className="col-start-2 type-body-xs text-danger">{fault}</span>
      )}
    </div>
  );
}

/** The card's actions, under a line */
function DiagnosticFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="diagnostic-footer"
      className={mergeClass(
        "flex flex-wrap items-center gap-2xs border-t border-separator px-lg py-xs",
        className
      )}
      {...props}
    />
  );
}

export {
  Diagnostic,
  DiagnosticCode,
  DiagnosticDescription,
  DiagnosticFooter,
  DiagnosticHeader,
  DiagnosticLine,
  DiagnosticSource,
  DiagnosticTitle,
};
