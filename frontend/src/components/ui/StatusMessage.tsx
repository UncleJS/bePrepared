import { cn } from "@/lib/utils";

/**
 * Persistent polite live region. Keep it mounted for the page's lifetime and
 * change only its text, so screen readers announce every update (a region
 * created together with its message is often not announced).
 *
 * `visible` shows the text as a success line; otherwise it is screen-reader only.
 */
export function StatusMessage({
  message,
  visible = false,
  className,
}: {
  message: string | null | undefined;
  visible?: boolean;
  className?: string;
}) {
  const show = visible && !!message;
  return (
    <p role="status" className={cn(show ? "text-sm text-primary" : "sr-only", className)}>
      {message ?? ""}
    </p>
  );
}
