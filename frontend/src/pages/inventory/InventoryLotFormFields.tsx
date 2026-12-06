import { useId, type Dispatch, type SetStateAction } from "react";
import { errorProps } from "@/lib/formErrors";
import type { LotForm } from "./types";
import { DateOnlyInput } from "@/components/ui/date-only-input";

export function InventoryLotFormFields({
  form,
  setForm,
  qtyError,
  expiryTracked = true,
}: {
  form: LotForm;
  setForm: Dispatch<SetStateAction<LotForm>>;
  /** Validation message for the quantity field; shown only after a submit attempt. */
  qtyError?: string | null;
  /** False when the lot's item has "Track expiry" off: its expiry date raises no warnings. */
  expiryTracked?: boolean;
}) {
  const fieldId = useId();
  return (
    <>
      <div className="space-y-1">
        <label
          htmlFor={`${fieldId}-qty`}
          className="block text-xs font-bold uppercase tracking-wide text-primary"
        >
          Lot Quantity <span aria-hidden="true">*</span>
        </label>
        <input
          id={`${fieldId}-qty`}
          name="qty"
          required
          inputMode="decimal"
          pattern="[0-9]*\.?[0-9]*"
          {...errorProps(`${fieldId}-qty-error`, qtyError)}
          className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm"
          value={form.qty}
          onChange={(e) => setForm((prev) => ({ ...prev, qty: e.target.value }))}
        />
        {qtyError && (
          <p id={`${fieldId}-qty-error`} className="text-xs text-destructive">
            {qtyError}
          </p>
        )}
      </div>

      <div className="space-y-1">
        <label
          htmlFor={`${fieldId}-acquired`}
          className="block text-xs font-bold uppercase tracking-wide text-primary"
        >
          Lot Acquired Date
        </label>
        <DateOnlyInput
          id={`${fieldId}-acquired`}
          value={form.acquiredAt}
          onChange={(v) => setForm((prev) => ({ ...prev, acquiredAt: v }))}
        />
      </div>

      <div className="space-y-1">
        <label
          htmlFor={`${fieldId}-expires`}
          className="block text-xs font-bold uppercase tracking-wide text-primary"
        >
          Lot Expiry Date
        </label>
        <DateOnlyInput
          id={`${fieldId}-expires`}
          value={form.expiresAt}
          onChange={(v) => setForm((prev) => ({ ...prev, expiresAt: v }))}
          aria-describedby={expiryTracked ? undefined : `${fieldId}-expires-note`}
        />
        {!expiryTracked && (
          <p id={`${fieldId}-expires-note`} className="text-xs text-foreground">
            Expiry tracking is off for this item, so this date raises no warnings. Turn on
            &ldquo;Track expiry&rdquo; on the item to get them.
          </p>
        )}
      </div>

      <div className="space-y-1">
        <label
          htmlFor={`${fieldId}-replace`}
          className="block text-xs font-bold uppercase tracking-wide text-primary"
        >
          Replace Interval (days)
        </label>
        <input
          id={`${fieldId}-replace`}
          inputMode="numeric"
          pattern="[0-9]*"
          className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm"
          value={form.replaceDays}
          onChange={(e) => setForm((prev) => ({ ...prev, replaceDays: e.target.value }))}
        />
      </div>

      <div className="space-y-1">
        <label
          htmlFor={`${fieldId}-batch`}
          className="block text-xs font-bold uppercase tracking-wide text-primary"
        >
          Batch Reference
        </label>
        <input
          id={`${fieldId}-batch`}
          className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm"
          value={form.batchRef}
          onChange={(e) => setForm((prev) => ({ ...prev, batchRef: e.target.value }))}
        />
      </div>
    </>
  );
}
