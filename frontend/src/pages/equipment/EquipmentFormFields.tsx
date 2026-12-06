import { useId, type Dispatch, type SetStateAction } from "react";
import { errorProps } from "@/lib/formErrors";
import type { EquipmentCategory, EquipmentForm } from "./types";
import { DateOnlyInput } from "@/components/ui/date-only-input";

export function EquipmentFormFields({
  form,
  setForm,
  categories,
  nameError,
}: {
  form: EquipmentForm;
  setForm: Dispatch<SetStateAction<EquipmentForm>>;
  categories: EquipmentCategory[];
  /** Validation message for the name field; shown only after a submit attempt. */
  nameError?: string | null;
}) {
  const fieldId = useId();
  return (
    <>
      <div className="space-y-1">
        <label
          htmlFor={`${fieldId}-name`}
          className="block text-xs font-bold uppercase tracking-wide text-primary"
        >
          Equipment Name <span aria-hidden="true">*</span>
        </label>
        <input
          id={`${fieldId}-name`}
          name="name"
          required
          {...errorProps(`${fieldId}-name-error`, nameError)}
          className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm"
          value={form.name}
          onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
        />
        {nameError && (
          <p id={`${fieldId}-name-error`} className="text-xs text-destructive">
            {nameError}
          </p>
        )}
      </div>

      <div className="space-y-1">
        <label
          htmlFor={`${fieldId}-category`}
          className="block text-xs font-bold uppercase tracking-wide text-primary"
        >
          Equipment Category
        </label>
        <select
          id={`${fieldId}-category`}
          className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm"
          value={form.categoryId}
          onChange={(e) => setForm((prev) => ({ ...prev, categoryId: e.target.value }))}
        >
          <option value="">Select category</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1">
        <label
          htmlFor={`${fieldId}-model`}
          className="block text-xs font-bold uppercase tracking-wide text-primary"
        >
          Model
        </label>
        <input
          id={`${fieldId}-model`}
          className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm"
          value={form.model}
          onChange={(e) => setForm((prev) => ({ ...prev, model: e.target.value }))}
        />
      </div>

      <div className="space-y-1">
        <label
          htmlFor={`${fieldId}-serial`}
          className="block text-xs font-bold uppercase tracking-wide text-primary"
        >
          Serial Number
        </label>
        <input
          id={`${fieldId}-serial`}
          className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm"
          value={form.serialNo}
          onChange={(e) => setForm((prev) => ({ ...prev, serialNo: e.target.value }))}
        />
      </div>

      <div className="space-y-1">
        <label
          htmlFor={`${fieldId}-location`}
          className="block text-xs font-bold uppercase tracking-wide text-primary"
        >
          Storage Location
        </label>
        <input
          id={`${fieldId}-location`}
          className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm"
          value={form.location}
          onChange={(e) => setForm((prev) => ({ ...prev, location: e.target.value }))}
        />
      </div>

      <div className="space-y-1">
        <label
          htmlFor={`${fieldId}-status`}
          className="block text-xs font-bold uppercase tracking-wide text-primary"
        >
          Operational Status
        </label>
        <select
          id={`${fieldId}-status`}
          className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm"
          value={form.status}
          onChange={(e) =>
            setForm((prev) => ({ ...prev, status: e.target.value as EquipmentForm["status"] }))
          }
        >
          <option value="operational">Operational</option>
          <option value="needs_service">Needs service</option>
          <option value="unserviceable">Unserviceable</option>
          <option value="retired">Retired</option>
        </select>
      </div>

      <div className="space-y-1">
        <label
          htmlFor={`${fieldId}-acquired`}
          className="block text-xs font-bold uppercase tracking-wide text-primary"
        >
          Acquired Date
        </label>
        <DateOnlyInput
          id={`${fieldId}-acquired`}
          value={form.acquiredAt}
          onChange={(v) => setForm((prev) => ({ ...prev, acquiredAt: v }))}
        />
      </div>
    </>
  );
}
