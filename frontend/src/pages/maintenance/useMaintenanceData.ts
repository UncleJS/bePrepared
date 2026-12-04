import { useCallback, useMemo, useRef, useState } from "react";
import { apiFetch, daysUntil } from "@/lib/api";
import type { EquipmentItem, Schedule, Template } from "./types";

export function useMaintenanceData() {
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [equipment, setEquipment] = useState<EquipmentItem[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The message of the last failed list load. The page offers Retry only
  // while this is the error on screen, not for validation or save errors.
  const [loadError, setLoadError] = useState<string | null>(null);
  const generation = useRef(0);

  const loadData = useCallback(async (householdId: string) => {
    const requestId = ++generation.current;
    setLoading(true);
    setError(null);
    setLoadError(null);
    setSchedules([]);
    setEquipment([]);
    setTemplates([]);
    try {
      const [scheduleRows, equipmentRows, templateRows] = await Promise.all([
        apiFetch<Schedule[]>(`/maintenance/${householdId}/schedules`),
        apiFetch<EquipmentItem[]>(`/equipment/${householdId}`),
        apiFetch<Template[]>(`/maintenance/templates`),
      ]);
      if (requestId !== generation.current) return;
      setSchedules(scheduleRows);
      setEquipment(equipmentRows);
      setTemplates(templateRows);
    } catch (err) {
      if (requestId !== generation.current) return;
      setSchedules([]);
      setEquipment([]);
      setTemplates([]);
      const message = err instanceof Error ? err.message : "Failed to load maintenance data.";
      setError(message);
      setLoadError(message);
    } finally {
      if (requestId === generation.current) setLoading(false);
    }
  }, []);

  const loadSchedules = useCallback(async (householdId: string) => {
    const requestId = generation.current;
    const rows = await apiFetch<Schedule[]>(`/maintenance/${householdId}/schedules`);
    if (requestId !== generation.current) return;
    setSchedules(rows);
  }, []);

  const equipmentMap = useMemo(
    () => Object.fromEntries(equipment.map((item) => [item.id, item.name])),
    [equipment]
  );

  const sortedSchedules = useMemo(
    () =>
      [...schedules].sort((a, b) => {
        const daysA = daysUntil(a.nextDueAt) ?? 9999;
        const daysB = daysUntil(b.nextDueAt) ?? 9999;
        return daysA - daysB;
      }),
    [schedules]
  );

  return {
    schedules,
    equipment,
    templates,
    loading,
    error,
    loadError,
    setError,
    loadData,
    loadSchedules,
    equipmentMap,
    sortedSchedules,
  };
}
