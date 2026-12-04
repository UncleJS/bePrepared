"use client";

import { useId, useMemo, useState } from "react";
import { apiFetch } from "@/lib/api";
import { StatusMessage } from "@/components/ui/StatusMessage";

type PolicyDefault = {
  key: string;
  valueDecimal?: string;
  valueInt?: number;
  unit: string;
  description?: string;
};

type HouseholdPolicy = PolicyDefault & { id: string };

type Props = {
  householdId: string;
  defaults: PolicyDefault[];
  overrides: HouseholdPolicy[];
};

function toNumeric(value: string | number | undefined | null): number {
  if (value === undefined || value === null || value === "") return 0;
  return Number(value);
}

export function PolicySettingsEditor({ householdId, defaults, overrides }: Props) {
  const [overrideMap, setOverrideMap] = useState<Record<string, HouseholdPolicy>>(
    Object.fromEntries(overrides.map((o) => [o.key, o]))
  );
  const [values, setValues] = useState<Record<string, string>>(() => {
    const seeded: Record<string, string> = {};
    for (const d of defaults) {
      const ov = overrides.find((o) => o.key === d.key);
      seeded[d.key] = String(
        ov?.valueDecimal ?? ov?.valueInt ?? d.valueDecimal ?? d.valueInt ?? ""
      );
    }
    return seeded;
  });
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [invalidKey, setInvalidKey] = useState<string | null>(null);
  const baseId = useId();

  const sortedDefaults = useMemo(() => [...defaults], [defaults]);

  async function saveOverride(d: PolicyDefault) {
    const raw = values[d.key]?.trim() ?? "";
    const parsed = Number(raw);

    setMessage(null);
    setError(null);
    setInvalidKey(null);

    // Empty input → treat as reset to default
    if (!raw) {
      await resetOverride(d);
      return;
    }

    if (Number.isNaN(parsed)) {
      setError(`Invalid value for ${d.key}. Enter a numeric value.`);
      setInvalidKey(d.key);
      requestAnimationFrame(() => document.getElementById(`${baseId}-policy-${d.key}`)?.focus());
      return;
    }

    const defaultNum = toNumeric(d.valueDecimal ?? d.valueInt);
    const isIntKey = d.valueInt !== undefined && d.valueDecimal === undefined;
    const changedFromDefault = parsed !== defaultNum;

    setSavingKey(d.key);
    try {
      if (!changedFromDefault) {
        if (overrideMap[d.key]) {
          await apiFetch<{ reset: boolean }>(`/settings/${householdId}/policies/${d.key}`, {
            method: "DELETE",
          });
          setOverrideMap((prev) => {
            const next = { ...prev };
            delete next[d.key];
            return next;
          });
        }
        setMessage(`${d.key} reset to default.`);
        return;
      }

      const payload = isIntKey
        ? { unit: d.unit, valueInt: Math.round(parsed) }
        : { unit: d.unit, valueDecimal: parsed };

      const saved = await apiFetch<HouseholdPolicy>(`/settings/${householdId}/policies/${d.key}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      });

      setOverrideMap((prev) => ({ ...prev, [d.key]: saved }));
      setMessage(`${d.key} updated.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save policy override.");
    } finally {
      setSavingKey(null);
    }
  }

  async function resetOverride(d: PolicyDefault) {
    if (!overrideMap[d.key]) return;

    setSavingKey(d.key);
    setMessage(null);
    setError(null);

    try {
      await apiFetch<{ reset: boolean }>(`/settings/${householdId}/policies/${d.key}`, {
        method: "DELETE",
      });

      setOverrideMap((prev) => {
        const next = { ...prev };
        delete next[d.key];
        return next;
      });

      setValues((prev) => ({
        ...prev,
        [d.key]: String(d.valueDecimal ?? d.valueInt ?? ""),
      }));

      setMessage(`${d.key} reset to default.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to reset policy override.");
    } finally {
      setSavingKey(null);
    }
  }

  return (
    <div className="space-y-3">
      <StatusMessage
        message={message}
        visible
        className="text-sm text-emerald-700 dark:text-emerald-400"
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="rounded-lg border border-border overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left px-4 py-2 font-medium text-foreground">Key</th>
              <th className="text-left px-4 py-2 font-medium text-foreground">System Default</th>
              <th className="text-left px-4 py-2 font-medium text-foreground">Value</th>
              <th className="text-left px-4 py-2 font-medium text-foreground">Unit</th>
              <th className="text-left px-4 py-2 font-medium text-foreground">Description</th>
              <th className="text-left px-4 py-2 font-medium text-foreground">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {sortedDefaults.map((d) => {
              const override = overrideMap[d.key];
              const defaultVal = d.valueDecimal ?? String(d.valueInt ?? "—");
              const busy = savingKey === d.key;
              const formId = `${baseId}-form-${d.key}`;
              const inputId = `${baseId}-policy-${d.key}`;
              const errorId = `${inputId}-error`;
              const invalid = invalidKey === d.key;

              return (
                <tr key={d.key} className="hover:bg-accent/30 transition-colors">
                  <td className="px-4 py-2.5 font-mono text-xs text-primary">{d.key}</td>
                  <td className="px-4 py-2.5 font-mono">{defaultVal}</td>
                  <td className="px-4 py-2.5">
                    <label className="space-y-1">
                      <span className="block text-xs font-bold uppercase tracking-wide text-primary">
                        Override Value
                        <span className="sr-only"> for {d.key}</span>
                      </span>
                      <input
                        id={inputId}
                        form={formId}
                        name={d.key}
                        type="number"
                        inputMode={d.valueDecimal !== undefined ? "decimal" : "numeric"}
                        pattern={d.valueDecimal !== undefined ? "-?[0-9]*\\.?[0-9]*" : "-?[0-9]*"}
                        aria-invalid={invalid ? true : undefined}
                        aria-describedby={invalid ? errorId : undefined}
                        step={d.valueDecimal !== undefined ? "0.0001" : "1"}
                        value={values[d.key] ?? ""}
                        onChange={(e) => {
                          setInvalidKey(null);
                          setValues((prev) => ({
                            ...prev,
                            [d.key]: e.target.value,
                          }));
                        }}
                        className="w-36 rounded-md border border-border bg-muted px-2 py-1 text-sm"
                      />
                    </label>
                    {invalid && (
                      <p id={errorId} className="mt-1 text-xs text-destructive">
                        Enter a numeric value.
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-foreground text-xs">{d.unit}</td>
                  <td className="px-4 py-2.5 text-foreground text-xs">{d.description ?? "—"}</td>
                  <td className="px-4 py-2.5">
                    <form
                      id={formId}
                      noValidate
                      onSubmit={(e) => {
                        e.preventDefault();
                        void saveOverride(d);
                      }}
                      className="flex items-center gap-2"
                    >
                      <button
                        type="submit"
                        disabled={busy}
                        className="rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        disabled={busy || !override}
                        onClick={() => resetOverride(d)}
                        className="rounded-md border border-border px-2.5 py-1 text-xs text-foreground hover:text-foreground disabled:opacity-40"
                      >
                        Reset
                      </button>
                    </form>
                  </td>
                </tr>
              );
            })}
            {sortedDefaults.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-foreground">
                  No policy defaults. Run seed data.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
