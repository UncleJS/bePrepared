"use client";

import { CalendarDays } from "lucide-react";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { CalendarPopup } from "@/components/ui/CalendarPopup";
import { cn } from "@/lib/utils";

interface DateOnlyInputProps {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  name?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  "aria-label"?: string;
}

function sanitizeDateOnlyInput(raw: string) {
  const digits = raw.replace(/\D/g, "").slice(0, 8);

  if (digits.length <= 4) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 4)}-${digits.slice(4)}`;

  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
}

/** The field's visible name: its <label> text (without the required "*") or its aria-label. */
function fieldName(input: HTMLInputElement | null): string {
  const label = input?.labels?.[0]?.textContent ?? input?.getAttribute("aria-label") ?? "";
  return label
    .replace(/\s*\*\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function DateOnlyInput({
  value,
  onChange,
  id,
  name,
  disabled,
  required,
  className,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  "aria-label": ariaLabel,
}: DateOnlyInputProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const popupId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  // Name the calendar button after its field, so two date fields in one form
  // don't both read as "Choose date".
  const [pickerLabel, setPickerLabel] = useState("Choose date");
  useLayoutEffect(() => {
    const name = fieldName(inputRef.current);
    setPickerLabel(name ? `Choose date for ${name}` : "Choose date");
  }, [ariaLabel]);
  const close = useCallback(() => setOpen(false), []);

  return (
    <div className={cn("relative", className)}>
      <input
        ref={inputRef}
        id={inputId}
        name={name}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="yyyy-mm-dd"
        pattern="\d{4}-\d{2}-\d{2}"
        maxLength={10}
        value={value}
        disabled={disabled}
        required={required}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        aria-label={ariaLabel}
        onChange={(e) => onChange(sanitizeDateOnlyInput(e.target.value))}
        className={cn(
          "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 pr-10 font-mono text-sm shadow-sm",
          "transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          "placeholder:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
        )}
      />

      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-label={pickerLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popupId : undefined}
        className="absolute right-0 top-0 inline-flex h-9 w-9 items-center justify-center rounded-md text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
      >
        <CalendarDays className="h-4 w-4" aria-hidden="true" />
      </button>

      {open ? (
        <CalendarPopup
          id={popupId}
          value={value}
          onSelect={onChange}
          onClose={close}
          triggerRef={triggerRef}
        />
      ) : null}
    </div>
  );
}
