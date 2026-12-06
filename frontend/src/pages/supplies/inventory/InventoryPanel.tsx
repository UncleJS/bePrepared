import { Link } from "react-router-dom";
import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { Plus } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useActiveHouseholdId } from "@/lib/useActiveHouseholdId";
import { EmptyState } from "@/components/ui/EmptyState";
import {
  SortableHeader,
  nextSort,
  sortHelpers,
  type SortState,
} from "@/components/ui/SortableHeader";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { FormSheet } from "@/components/ui/FormSheet";
import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import { StatusMessage } from "@/components/ui/StatusMessage";
import { focusFirstInvalid } from "@/lib/formErrors";
import { InventoryItemFormFields } from "@/pages/inventory/InventoryItemFormFields";
import { InventoryItemRow } from "@/pages/inventory/InventoryItemRow";
import { InventoryLotFormFields } from "@/pages/inventory/InventoryLotFormFields";
import { InventoryLotRow } from "@/pages/inventory/InventoryLotRow";
import { useInventoryData } from "@/pages/inventory/useInventoryData";
import {
  ITEM_NAME_REQUIRED,
  useInventoryItemActions,
} from "@/pages/inventory/useInventoryItemActions";
import { LOT_QTY_INVALID, useInventoryLotActions } from "@/pages/inventory/useInventoryLotActions";

type ActiveAlert = {
  entityType: string;
  entityId: string;
  isResolved: boolean;
};

type InvSortKey = "name" | "location" | "qty" | "targetQty" | "expiry";

const SORT_LABELS: Record<InvSortKey, string> = {
  name: "Item",
  location: "Location",
  qty: "Qty",
  targetQty: "Target",
  expiry: "Expiry / Replace",
};

const REGION_CLASS =
  "overflow-x-auto rounded-lg border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function InventoryPanel() {
  const { householdId, isLoading } = useActiveHouseholdId();
  const { items, categories, loading, error, loadError, setError, loadData } = useInventoryData();
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [alertItemIds, setAlertItemIds] = useState<Set<string>>(new Set());
  const [createItemOpen, setCreateItemOpen] = useState(false);
  const [editItemOpen, setEditItemOpen] = useState(false);
  const [createLotOpen, setCreateLotOpen] = useState(false);
  const [editLotOpen, setEditLotOpen] = useState(false);
  const [archiveItemId, setArchiveItemId] = useState<string | null>(null);
  const [archiveLotId, setArchiveLotId] = useState<string | null>(null);
  const [sort, setSort] = useState<SortState<InvSortKey>>({ key: null, dir: "asc" });

  const [announce, setAnnounce] = useState("");
  const itemsCaptionId = useId();
  const lotsCaptionId = useId();
  const itemsRegionRef = useRef<HTMLDivElement>(null);
  const lotsRegionRef = useRef<HTMLDivElement>(null);
  const createItemFormRef = useRef<HTMLFormElement>(null);
  const editItemFormRef = useRef<HTMLFormElement>(null);
  const createLotFormRef = useRef<HTMLFormElement>(null);
  const editLotFormRef = useRef<HTMLFormElement>(null);

  function handleSort(key: InvSortKey) {
    const next = nextSort(sort, key);
    setSort(next);
    setAnnounce(sortHelpers.sortAnnouncement(SORT_LABELS[key], next.dir, items.length));
  }

  function focusRegion(ref: RefObject<HTMLDivElement | null>) {
    requestAnimationFrame(() => ref.current?.focus());
  }

  async function submit(
    save: () => Promise<unknown> | void,
    formRef: RefObject<HTMLFormElement | null>
  ) {
    await save();
    focusFirstInvalid(formRef.current);
  }

  const itemActions = useInventoryItemActions({
    householdId,
    loadData,
    setError,
    onArchivedItem: (itemId) => {
      setSelectedItemId((prev) => (prev === itemId ? null : prev));
      setEditItemOpen(false);
    },
  });

  const lotActions = useInventoryLotActions({
    householdId,
    selectedItemId,
    loadData,
    setError,
  });

  const message = itemActions.message ?? lotActions.message;

  useEffect(() => {
    setAnnounce(message ?? "");
  }, [message]);

  const selectedItem = useMemo(
    () => items.find((item) => item.id === selectedItemId) ?? null,
    [items, selectedItemId]
  );

  const sortedItems = useMemo(() => {
    if (!sort.key) return items;
    const { key, dir } = sort;
    return [...items].sort((a, b) => {
      switch (key) {
        case "name":
          return sortHelpers.cmpStr(a.name, b.name, dir);
        case "location":
          return sortHelpers.cmpStr(a.location ?? "", b.location ?? "", dir);
        case "qty": {
          const qtyA = a.lots.reduce((s, l) => s + Number(l.qty), 0);
          const qtyB = b.lots.reduce((s, l) => s + Number(l.qty), 0);
          return sortHelpers.cmpNum(qtyA, qtyB, dir);
        }
        case "targetQty":
          return sortHelpers.cmpNum(Number(a.targetQty ?? 0), Number(b.targetQty ?? 0), dir);
        case "expiry": {
          const expiryA =
            [...a.lots.map((l) => l.expiresAt), ...a.lots.map((l) => l.nextReplaceAt)]
              .filter(Boolean)
              .sort()[0] ?? "";
          const expiryB =
            [...b.lots.map((l) => l.expiresAt), ...b.lots.map((l) => l.nextReplaceAt)]
              .filter(Boolean)
              .sort()[0] ?? "";
          return sortHelpers.cmpDate(expiryA, expiryB, dir);
        }
        default:
          return 0;
      }
    });
  }, [items, sort]);

  useEffect(() => {
    if (!householdId) return;
    void loadData(householdId);
  }, [householdId, loadData]);

  useEffect(() => {
    if (!householdId || items.length === 0) return;

    void apiFetch<ActiveAlert[]>(`/alerts/${householdId}`)
      .then((allAlerts) => {
        const active = allAlerts.filter((a) => !a.isResolved);
        const lotToItem = new Map<string, string>();
        for (const item of items) {
          for (const lot of item.lots) {
            lotToItem.set(lot.id, item.id);
          }
        }

        const ids = new Set<string>();
        for (const a of active) {
          if (a.entityType === "inventory_lot") {
            const itemId = lotToItem.get(a.entityId);
            if (itemId) ids.add(itemId);
          }
        }
        setAlertItemIds(ids);
      })
      .catch(() => setAlertItemIds(new Set()));
  }, [householdId, items]);

  useEffect(() => {
    if (!itemActions.editingId) setEditItemOpen(false);
  }, [itemActions.editingId]);

  useEffect(() => {
    if (itemActions.message === "Inventory item added.") setCreateItemOpen(false);
  }, [itemActions.message]);

  useEffect(() => {
    if (!lotActions.editingLotId) setEditLotOpen(false);
  }, [lotActions.editingLotId]);

  useEffect(() => {
    if (lotActions.message === "Lot added.") setCreateLotOpen(false);
  }, [lotActions.message]);

  // Kept mounted across reloads (first child in both returns below) so
  // screen readers announce success messages set just before a reload.
  const status = (
    <StatusMessage
      className="mb-6"
      message={announce}
      visible={!!message && announce === message}
    />
  );

  if (isLoading) return <LoadingSpinner label="Loading session…" />;
  if (!householdId)
    return (
      <EmptyState
        title="No household in session"
        description="Select a household to manage supplies."
      />
    );
  if (loading)
    return (
      <>
        {status}
        <LoadingSpinner label="Loading inventory…" />
      </>
    );

  return (
    <>
      {status}
      <div className="space-y-6">
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-lg font-semibold">Inventory</h2>
            <p className="mt-1 text-sm text-foreground">{items.length} items tracked</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              to="/settings/inventory-categories"
              className="inline-flex rounded-md border border-border px-3 py-2 text-sm text-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              Categories
            </Link>
            <button
              type="button"
              onClick={() => setCreateItemOpen(true)}
              className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              <Plus size={14} /> Add item
            </button>
          </div>
        </div>

        {error ? (
          <ErrorBanner
            message={error}
            retry={
              householdId && error === loadError ? () => void loadData(householdId) : undefined
            }
          />
        ) : null}

        {items.length === 0 ? (
          <EmptyState
            title="No inventory yet"
            description="Start by adding your first tracked consumable or stock item."
            action={{ label: "Add inventory item", onClick: () => setCreateItemOpen(true) }}
          />
        ) : (
          <div
            ref={itemsRegionRef}
            role="region"
            aria-labelledby={itemsCaptionId}
            tabIndex={0}
            className={REGION_CLASS}
          >
            <table className="w-full min-w-[48rem] text-sm">
              <caption id={itemsCaptionId} className="sr-only">
                Inventory items
              </caption>
              <thead className="bg-muted/50">
                <tr>
                  <SortableHeader
                    label="Item"
                    colKey="name"
                    sort={sort}
                    onSort={handleSort}
                    className="text-left px-4 py-2"
                  />
                  <SortableHeader
                    label="Location"
                    colKey="location"
                    sort={sort}
                    onSort={handleSort}
                    className="text-left px-4 py-2"
                  />
                  <SortableHeader
                    label="Qty"
                    colKey="qty"
                    sort={sort}
                    onSort={handleSort}
                    className="text-right px-4 py-2"
                  />
                  <SortableHeader
                    label="Target"
                    colKey="targetQty"
                    sort={sort}
                    onSort={handleSort}
                    className="text-right px-4 py-2"
                  />
                  <SortableHeader
                    label="Expiry / Replace"
                    colKey="expiry"
                    sort={sort}
                    onSort={handleSort}
                    className="text-left px-4 py-2"
                  />
                  <th scope="col" className="text-right px-4 py-2 font-medium text-foreground">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {sortedItems.map((item) => (
                  <InventoryItemRow
                    key={item.id}
                    item={item}
                    alertItemIds={alertItemIds}
                    onEdit={(row) => {
                      itemActions.startEdit(row);
                      setEditItemOpen(true);
                    }}
                    onOpenLots={setSelectedItemId}
                    onArchive={setArchiveItemId}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}

        {selectedItem ? (
          <section className="space-y-4 rounded-lg border border-border bg-card p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-sm font-semibold uppercase tracking-wide text-foreground">
                  Lot management — {selectedItem.name}
                </h3>
                <p className="mt-1 text-sm text-foreground">
                  Track batches, expiry dates, and replacement cycles.
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setCreateLotOpen(true)}
                  className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  <Plus size={14} /> Add lot
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedItemId(null);
                    setCreateLotOpen(false);
                    setEditLotOpen(false);
                    lotActions.resetLotPanel();
                  }}
                  className="rounded-md border border-border px-3 py-2 text-sm text-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  Close
                </button>
              </div>
            </div>

            {selectedItem.lots.length === 0 ? (
              <EmptyState
                title="No lots for this item"
                description="Add a lot to track acquired dates, expiry, and replacement timing."
                action={{ label: "Add lot", onClick: () => setCreateLotOpen(true) }}
              />
            ) : (
              <div
                ref={lotsRegionRef}
                role="region"
                aria-labelledby={lotsCaptionId}
                tabIndex={0}
                className={REGION_CLASS}
              >
                <table className="w-full min-w-[40rem] text-sm">
                  <caption id={lotsCaptionId} className="sr-only">
                    Lots for {selectedItem.name}
                  </caption>
                  <thead className="bg-muted/50">
                    <tr>
                      <th scope="col" className="text-left px-4 py-2 font-medium text-foreground">
                        Qty
                      </th>
                      <th scope="col" className="text-left px-4 py-2 font-medium text-foreground">
                        Acquired
                      </th>
                      <th scope="col" className="text-left px-4 py-2 font-medium text-foreground">
                        Expires
                      </th>
                      <th scope="col" className="text-left px-4 py-2 font-medium text-foreground">
                        Replace Days
                      </th>
                      <th scope="col" className="text-left px-4 py-2 font-medium text-foreground">
                        Batch Ref
                      </th>
                      <th scope="col" className="text-right px-4 py-2 font-medium text-foreground">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {selectedItem.lots.map((lot) => (
                      <InventoryLotRow
                        key={lot.id}
                        lot={lot}
                        onEdit={(row) => {
                          lotActions.startLotEdit(row);
                          setEditLotOpen(true);
                        }}
                        onArchive={setArchiveLotId}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ) : null}

        <FormSheet
          open={createItemOpen}
          onOpenChange={setCreateItemOpen}
          title="Add inventory item"
          description="Create a tracked item and optionally seed its first lot."
        >
          <form
            ref={createItemFormRef}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit(() => itemActions.createItem(), createItemFormRef);
            }}
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <InventoryItemFormFields
                form={itemActions.createForm}
                setForm={itemActions.setCreateForm}
                categories={categories}
                nameError={error === ITEM_NAME_REQUIRED ? error : null}
              />
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateItemOpen(false)}
                className="rounded-md border border-border px-4 py-2 text-sm text-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={itemActions.saving}
                className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {itemActions.saving ? "Saving…" : "Add item"}
              </button>
            </div>
          </form>
        </FormSheet>

        <FormSheet
          open={editItemOpen}
          onOpenChange={(open) => {
            setEditItemOpen(open);
            if (!open) itemActions.cancelEdit();
          }}
          title="Edit inventory item"
          description="Update target quantities, location, and lifecycle settings."
        >
          <form
            ref={editItemFormRef}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit(() => itemActions.saveItemEdit(), editItemFormRef);
            }}
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <InventoryItemFormFields
                form={itemActions.editForm}
                setForm={itemActions.setEditForm}
                categories={categories}
                nameError={error === ITEM_NAME_REQUIRED ? error : null}
                includeInitialLot={false}
              />
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditItemOpen(false);
                  itemActions.cancelEdit();
                }}
                className="rounded-md border border-border px-4 py-2 text-sm text-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={itemActions.saving}
                className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {itemActions.saving ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>
        </FormSheet>

        <FormSheet
          open={createLotOpen}
          onOpenChange={setCreateLotOpen}
          title="Add lot"
          description={selectedItem ? `Create a new lot for ${selectedItem.name}.` : undefined}
        >
          <form
            ref={createLotFormRef}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit(() => lotActions.addLot(), createLotFormRef);
            }}
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <InventoryLotFormFields
                form={lotActions.lotCreateForm}
                setForm={lotActions.setLotCreateForm}
                qtyError={error === LOT_QTY_INVALID ? error : null}
                expiryTracked={selectedItem?.isTrackedByExpiry ?? true}
              />
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateLotOpen(false)}
                className="rounded-md border border-border px-4 py-2 text-sm text-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={lotActions.saving}
                className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {lotActions.saving ? "Saving…" : "Add lot"}
              </button>
            </div>
          </form>
        </FormSheet>

        <FormSheet
          open={editLotOpen}
          onOpenChange={(open) => {
            setEditLotOpen(open);
            if (!open) lotActions.cancelLotEdit();
          }}
          title="Edit lot"
          description="Update quantity, dates, and batch details."
        >
          <form
            ref={editLotFormRef}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit(() => lotActions.saveLotEdit(), editLotFormRef);
            }}
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <InventoryLotFormFields
                form={lotActions.lotEditForm}
                setForm={lotActions.setLotEditForm}
                qtyError={error === LOT_QTY_INVALID ? error : null}
                expiryTracked={selectedItem?.isTrackedByExpiry ?? true}
              />
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditLotOpen(false);
                  lotActions.cancelLotEdit();
                }}
                className="rounded-md border border-border px-4 py-2 text-sm text-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={lotActions.saving}
                className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {lotActions.saving ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>
        </FormSheet>

        <ConfirmDialog
          open={archiveItemId !== null}
          onOpenChange={(open) => {
            if (!open) setArchiveItemId(null);
          }}
          title="Archive inventory item?"
          description="This keeps the record archived instead of deleting it permanently."
          confirmLabel="Archive"
          destructive
          onConfirm={() => {
            if (archiveItemId)
              void Promise.resolve(itemActions.archiveItem(archiveItemId)).finally(() =>
                focusRegion(itemsRegionRef)
              );
            setArchiveItemId(null);
          }}
        />

        <ConfirmDialog
          open={archiveLotId !== null}
          onOpenChange={(open) => {
            if (!open) setArchiveLotId(null);
          }}
          title="Archive lot?"
          description="The lot will be archived and removed from active supply tracking."
          confirmLabel="Archive"
          destructive
          onConfirm={() => {
            if (archiveLotId)
              void Promise.resolve(lotActions.archiveLot(archiveLotId)).finally(() =>
                focusRegion(lotsRegionRef)
              );
            setArchiveLotId(null);
          }}
        />
      </div>
    </>
  );
}
