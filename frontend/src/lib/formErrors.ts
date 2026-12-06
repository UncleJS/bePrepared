/**
 * After a failed submit, move focus to the first invalid field in the form
 * (fields mark themselves with aria-invalid="true"). Runs on the next frame so
 * React has rendered the aria-invalid state first.
 */
export function focusFirstInvalid(form: HTMLFormElement | null | undefined): void {
  if (!form) return;
  requestAnimationFrame(() => {
    // form.elements also includes controls attached with the form="id" attribute.
    const el = Array.from(form.elements).find((c) => c.getAttribute("aria-invalid") === "true") as
      | HTMLElement
      | undefined;
    el?.focus();
  });
}

/** Props that link a field to its error message, only while an error is shown. */
export function errorProps(errorId: string, error: string | null | undefined) {
  return error
    ? { "aria-invalid": true as const, "aria-describedby": errorId }
    : { "aria-invalid": undefined, "aria-describedby": undefined };
}
