import { useCallback, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import type { InventoryCategory, InventoryItem } from "./types";

export function useInventoryData() {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [categories, setCategories] = useState<InventoryCategory[]>([]);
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
    setItems([]);
    setCategories([]);
    try {
      const [itemRows, categoryRows] = await Promise.all([
        apiFetch<InventoryItem[]>(`/inventory/${householdId}/items`),
        apiFetch<InventoryCategory[]>(`/inventory/${householdId}/categories`),
      ]);
      if (requestId !== generation.current) return;
      setItems(itemRows);
      setCategories(categoryRows);
    } catch (e) {
      if (requestId !== generation.current) return;
      setItems([]);
      setCategories([]);
      const message = e instanceof Error ? e.message : "Failed to load inventory.";
      setError(message);
      setLoadError(message);
    } finally {
      if (requestId === generation.current) setLoading(false);
    }
  }, []);

  return {
    items,
    categories,
    loading,
    error,
    loadError,
    setError,
    loadData,
    setItems,
    setCategories,
  };
}
