"use client";

import { useId, useState } from "react";
import { apiFetch } from "@/lib/api";
import { StatusMessage } from "@/components/ui/StatusMessage";

type PolicyDefault = {
  key: string;
  valueDecimal?: string;
  valueInt?: number;
  unit: string;
  description?: string;
};

type ScenarioPolicy = {
  id: string;
  key: string;
  valueDecimal?: string;
  valueInt?: number;
  unit: string;
};

type Scenario = "shelter_in_place" | "evacuation";

const SCENARIOS: Array<{ key: Scenario; label: string }> = [
  { key: "shelter_in_place", label: "Shelter in Place" },
  { key: "evacuation", label: "Evacuation" },
];

export function ScenarioPolicySettingsEditor({
  householdId,
  defaults,
  scenarioPolicies,
}: {
  householdId: string;
  defaults: PolicyDefault[];
  scenarioPolicies: Record<Scenario, ScenarioPolicy[]>;
}) {
  const [overrideMap, setOverrideMap] = useState<Record<string, ScenarioPolicy>>(() => {
    const map: Record<string, ScenarioPolicy> = {};
    for (const scenario of SCENARIOS) {
      for (const row of scenarioPolicies[scenario.key] ?? []) {
        map[`${scenario.key}:${row.key}`] = row;
      }
    }
    return map;
  });
  const [values, setValues] = useState<Record<string, string>>(() => {
    const seeded: Record<string, string> = {};
    for (const scenario of SCENARIOS) {
      for (const d of defaults) {
        const row = scenarioPolicies[scenario.key]?.find((p) => p.key === d.key);
        seeded[`${scenario.key}:${d.key}`] = String(row?.valueDecimal ?? row?.valueInt ?? "");
      }
    }
    return seeded;
  });
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [invalidKey, setInvalidKey] = useState<string | null>(null);
  const baseId = useId();

  async function resetScenarioValue(scenario: Scenario, d: PolicyDefault) {
    const valueKey = `${scenario}:${d.key}`;
    if (!overrideMap[valueKey]) {
      // Nothing to reset — just clear the input
      setValues((prev) => ({ ...prev, [valueKey]: "" }));
      setMessage(`${d.key} already using household/default for ${scenario}.`);
      return;
    }
    setSavingKey(valueKey);
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/settings/${householdId}/scenario/${scenario}/${d.key}`, {
        method: "DELETE",
      });
      setOverrideMap((prev) => {
        const next = { ...prev };
        delete next[valueKey];
        return next;
      });
      setValues((prev) => ({ ...prev, [valueKey]: "" }));
      setMessage(`${d.key} reset to household/default for ${scenario}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to reset scenario override.");
    } finally {
      setSavingKey(null);
    }
  }

  async function saveScenarioValue(scenario: Scenario, d: PolicyDefault) {
    const valueKey = `${scenario}:${d.key}`;
    const raw = values[valueKey]?.trim() ?? "";
    setError(null);
    setMessage(null);
    setInvalidKey(null);

    // Empty input → reset the override
    if (!raw) {
      await resetScenarioValue(scenario, d);
      return;
    }

    const parsed = Number(raw);
    if (Number.isNaN(parsed)) {
      setError(`Invalid number for ${d.key} (${scenario}).`);
      setInvalidKey(valueKey);
      requestAnimationFrame(() => document.getElementById(`${baseId}-${valueKey}`)?.focus());
      return;
    }

    setSavingKey(valueKey);
    try {
      const payload =
        d.valueInt !== undefined && d.valueDecimal === undefined
          ? { unit: d.unit, valueInt: Math.round(parsed) }
          : { unit: d.unit, valueDecimal: parsed };

      const saved = await apiFetch<ScenarioPolicy>(
        `/settings/${householdId}/scenario/${scenario}/${d.key}`,
        {
          method: "PUT",
          body: JSON.stringify(payload),
        }
      );
      setOverrideMap((prev) => ({ ...prev, [valueKey]: saved }));
      setMessage(`${d.key} saved for ${scenario}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save scenario override.");
    } finally {
      setSavingKey(null);
    }
  }

  const focusKeys = defaults.filter((d) =>
    [
      "water_liters_per_person_per_day",
      "calories_kcal_per_person_per_day",
      "alert_upcoming_days",
      "alert_grace_days",
    ].includes(d.key)
  );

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

      {SCENARIOS.map((scenario) => (
        <section
          key={scenario.key}
          className="rounded-lg border border-border bg-card p-4 space-y-3"
        >
          <h3 className="text-sm font-semibold uppercase tracking-wide text-foreground">
            {scenario.label}
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {focusKeys.map((d) => {
              const valueKey = `${scenario.key}:${d.key}`;
              const busy = savingKey === valueKey;
              const inputId = `${baseId}-${valueKey}`;
              const errorId = `${inputId}-error`;
              const invalid = invalidKey === valueKey;
              return (
                <div
                  key={valueKey}
                  className="rounded-md border border-border bg-muted/40 p-3 space-y-2"
                >
                  <p className="text-xs font-mono text-primary">{d.key}</p>
                  <form
                    noValidate
                    onSubmit={(e) => {
                      e.preventDefault();
                      void saveScenarioValue(scenario.key, d);
                    }}
                    className="flex items-center gap-2"
                  >
                    <label className="space-y-1 w-full">
                      <span className="block text-xs font-bold uppercase tracking-wide text-primary">
                        Override Value
                        <span className="sr-only">
                          {" "}
                          for {d.key} in {scenario.label}
                        </span>
                      </span>
                      <input
                        id={inputId}
                        name={d.key}
                        type="number"
                        inputMode={d.valueDecimal !== undefined ? "decimal" : "numeric"}
                        pattern={d.valueDecimal !== undefined ? "-?[0-9]*\\.?[0-9]*" : "-?[0-9]*"}
                        aria-invalid={invalid ? true : undefined}
                        aria-describedby={invalid ? errorId : undefined}
                        step={d.valueDecimal !== undefined ? "0.0001" : "1"}
                        value={values[valueKey] ?? ""}
                        onChange={(e) => {
                          setInvalidKey(null);
                          setValues((prev) => ({
                            ...prev,
                            [valueKey]: e.target.value,
                          }));
                        }}
                        className="w-full rounded-md border border-border bg-card px-2 py-1 text-sm"
                      />
                    </label>
                    <span className="text-xs text-foreground whitespace-nowrap">{d.unit}</span>
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground disabled:opacity-50"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      disabled={busy || !overrideMap[`${scenario.key}:${d.key}`]}
                      onClick={() => resetScenarioValue(scenario.key, d)}
                      className="rounded-md border border-border px-2.5 py-1 text-xs text-foreground hover:text-foreground disabled:opacity-40"
                    >
                      Reset
                    </button>
                  </form>
                  {invalid && (
                    <p id={errorId} className="text-xs text-destructive">
                      Enter a numeric value.
                    </p>
                  )}
                  <p className="text-xs text-foreground">{d.description ?? "Scenario override"}</p>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
