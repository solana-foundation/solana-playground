/**
 * A refusal the explorer's limits gave (`useLimitRefusal`): what to change,
 * above the dialog's fields. Nothing is drawn while there is none.
 */
export const LimitError = ({ children }: { children: string }) =>
  children ? (
    <p
      role="alert"
      data-testid="explorer-limit-error"
      className="type-body-sm text-danger"
    >
      {children}
    </p>
  ) : (
    <></>
  );
