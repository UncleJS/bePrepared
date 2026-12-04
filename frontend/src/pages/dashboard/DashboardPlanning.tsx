"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import {
  HORIZON_LABELS,
  litersToGallons,
  normalizePlanning,
  type PlanningApiResult,
  type PlanningResult,
} from "@/lib/planning";
import { Droplets, Flame, Users } from "lucide-react";
import { ErrorBanner } from "@/components/ui/ErrorBanner";

function PlanningSection({ label, planning }: { label: string; planning: PlanningResult }) {
  return (
    <section>
      <h2 className="text-lg font-semibold mb-2">Planning Targets — {label}</h2>
      <div className="flex flex-wrap items-center gap-4 text-sm text-foreground mb-3">
        <span className="flex items-center gap-1.5">
          <Users size={13} />
          {planning.effectivePeople} people
        </span>
        <span className="flex items-center gap-1.5">
          <Droplets size={13} className="text-blue-700 dark:text-blue-400" />
          {planning.effectiveWaterLPPD} L/p/day water
        </span>
        <span className="flex items-center gap-1.5">
          <Flame size={13} className="text-orange-700 dark:text-orange-400" />
          {planning.effectiveCaloriesKcalPPD} kcal/p/day
        </span>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {Object.entries(planning.horizons).map(([horizonKey, h]) => (
          <div key={horizonKey} className="rounded-lg border border-border bg-card p-4 space-y-2">
            <p className="text-xs text-foreground uppercase tracking-wide">
              {HORIZON_LABELS[horizonKey] ?? horizonKey.toUpperCase()}
            </p>
            <div className="flex items-center gap-2 text-sm">
              <Droplets size={14} className="text-blue-700 dark:text-blue-400 shrink-0" />
              <span>
                <strong>{h.waterLiters.toLocaleString()}</strong>
                <span className="text-foreground"> L</span>
                <span className="text-foreground text-xs ml-1">
                  / {litersToGallons(h.waterLiters).toFixed(1)} gal
                </span>
              </span>
            </div>
            <div className="flex items-center gap-2 text-sm">
              <Flame size={14} className="text-orange-700 dark:text-orange-400 shrink-0" />
              <span>
                <strong>{h.caloriesKcal.toLocaleString()}</strong>
                <span className="text-foreground"> kcal</span>
              </span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export default function DashboardPlanning({ householdId }: { householdId: string }) {
  const [sip, setSip] = useState<PlanningResult | null>(null);
  const [evac, setEvac] = useState<PlanningResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const generation = useRef(0);
  const load = useCallback(() => {
    const requestId = ++generation.current;
    setLoading(true);
    setError(null);
    setSip(null);
    setEvac(null);
    Promise.allSettled([
      apiFetch<PlanningResult | PlanningApiResult>(`/planning/${householdId}/shelter_in_place`),
      apiFetch<PlanningResult | PlanningApiResult>(`/planning/${householdId}/evacuation`),
    ]).then(([sipRes, evacRes]) => {
      if (requestId !== generation.current) return;
      if (sipRes.status === "fulfilled") setSip(normalizePlanning(sipRes.value));
      else setSip(null);
      if (evacRes.status === "fulfilled") setEvac(normalizePlanning(evacRes.value));
      else setEvac(null);
      if (sipRes.status === "rejected" || evacRes.status === "rejected") {
        setError("Unable to load planning targets.");
      }
      setLoading(false);
    });
  }, [householdId]);

  useEffect(() => {
    load();
  }, [load]);

  if (loading) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-6 w-48 rounded bg-muted/40" />
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="rounded-lg border border-border bg-card p-4 h-24" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error ? <ErrorBanner message={error} retry={load} /> : null}
      {sip && <PlanningSection label="Shelter in Place" planning={sip} />}
      {evac && <PlanningSection label="Evacuation" planning={evac} />}
      {!error && !sip && !evac ? (
        <p className="text-sm text-foreground">No planning targets are available yet.</p>
      ) : null}
    </div>
  );
}
