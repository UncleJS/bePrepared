import { useCallback, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { createLoadGates } from "./loadGates";
import type { Equipment, EquipmentCategory } from "./types";

export function useEquipmentData() {
  const [equipment, setEquipment] = useState<Equipment[]>([]);
  const [archivedEquipment, setArchivedEquipment] = useState<Equipment[]>([]);
  const [categories, setCategories] = useState<EquipmentCategory[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The message of the last failed list load. The page offers Retry only
  // while this is the error on screen, not for validation or save errors.
  const [loadError, setLoadError] = useState<string | null>(null);
  const gates = useRef(createLoadGates()).current;

  const loadData = useCallback(
    async (householdId: string) => {
      const requestId = gates.beginList();
      setLoading(true);
      setError(null);
      setLoadError(null);
      setEquipment([]);
      setCategories([]);
      try {
        const [items, cats] = await Promise.all([
          apiFetch<Equipment[]>(`/equipment/${householdId}`),
          apiFetch<EquipmentCategory[]>(`/equipment/${householdId}/categories`),
        ]);
        if (!gates.isCurrentList(requestId)) return;
        setEquipment(items);
        setCategories(cats);
      } catch (e) {
        if (!gates.isCurrentList(requestId)) return;
        setEquipment([]);
        setCategories([]);
        const message = e instanceof Error ? e.message : "Failed to load equipment.";
        setError(message);
        setLoadError(message);
      } finally {
        if (gates.isCurrentList(requestId)) setLoading(false);
      }
    },
    [gates]
  );

  const loadArchived = useCallback(
    async (householdId: string) => {
      const requestId = gates.beginArchived();
      setArchivedEquipment([]);
      try {
        const items = await apiFetch<Equipment[]>(`/equipment/${householdId}?archived=true`);
        if (!gates.isCurrentArchived(requestId)) return;
        setArchivedEquipment(items);
      } catch (e) {
        if (!gates.isCurrentArchived(requestId)) return;
        setArchivedEquipment([]);
        setError(e instanceof Error ? e.message : "Failed to load archived equipment.");
      }
    },
    [gates]
  );

  return {
    equipment,
    archivedEquipment,
    categories,
    loading,
    error,
    loadError,
    setError,
    loadData,
    loadArchived,
    setEquipment,
    setArchivedEquipment,
    setCategories,
  };
}
