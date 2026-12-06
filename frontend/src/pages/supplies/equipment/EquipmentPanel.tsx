import { Link } from "react-router-dom";
import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { Archive, Plus } from "lucide-react";
import { useActiveHouseholdId } from "@/lib/useActiveHouseholdId";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { FormSheet } from "@/components/ui/FormSheet";
import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import { StatusMessage } from "@/components/ui/StatusMessage";
import { focusFirstInvalid } from "@/lib/formErrors";
import {
  SortableHeader,
  nextSort,
  sortHelpers,
  type SortState,
} from "@/components/ui/SortableHeader";
import { EquipmentFormFields } from "@/pages/equipment/EquipmentFormFields";
import { EquipmentRow } from "@/pages/equipment/EquipmentRow";
import type { Equipment } from "@/pages/equipment/types";
import { useEquipmentData } from "@/pages/equipment/useEquipmentData";
import {
  EQUIPMENT_NAME_REQUIRED,
  useEquipmentItemActions,
} from "@/pages/equipment/useEquipmentItemActions";

type EqSortKey = "name" | "category" | "modelSerial" | "location" | "status" | "acquiredAt";

const SORT_LABELS: Record<EqSortKey, string> = {
  name: "Name",
  category: "Category",
  modelSerial: "Model / Serial",
  location: "Location",
  status: "Status",
  acquiredAt: "Acquired",
};

const REGION_CLASS =
  "overflow-x-auto rounded-lg border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const STATUS_RANK: Record<string, number> = {
  operational: 0,
  needs_service: 1,
  unserviceable: 2,
  retired: 3,
};

export function EquipmentPanel() {
  const { householdId, isLoading } = useActiveHouseholdId();
  const [showArchived, setShowArchived] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [archiveItemId, setArchiveItemId] = useState<string | null>(null);
  const [restoreItemId, setRestoreItemId] = useState<string | null>(null);
  const [sort, setSort] = useState<SortState<EqSortKey>>({ key: null, dir: "asc" });

  const [announce, setAnnounce] = useState("");
  const activeCaptionId = useId();
  const archivedCaptionId = useId();
  const activeRegionRef = useRef<HTMLDivElement>(null);
  const archivedRegionRef = useRef<HTMLDivElement>(null);
  const createFormRef = useRef<HTMLFormElement>(null);
  const editFormRef = useRef<HTMLFormElement>(null);

  function sortBy(key: EqSortKey, rows: number) {
    const next = nextSort(sort, key);
    setSort(next);
    setAnnounce(sortHelpers.sortAnnouncement(SORT_LABELS[key], next.dir, rows));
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

  const {
    equipment,
    archivedEquipment,
    categories,
    loading,
    error,
    loadError,
    setError,
    loadData,
    loadArchived,
  } = useEquipmentData();

  const actions = useEquipmentItemActions({
    householdId,
    loadData,
    loadArchived,
    showArchived,
    setError,
  });

  useEffect(() => {
    setAnnounce(actions.message ?? "");
  }, [actions.message]);

  const categoryMap = useMemo(
    () => Object.fromEntries(categories.map((c) => [c.id, c.name])),
    [categories]
  );

  const sortEquipment = useMemo(() => {
    return (list: Equipment[]): Equipment[] => {
      if (!sort.key) return list;
      const { key, dir } = sort;
      return [...list].sort((a, b) => {
        switch (key) {
          case "name":
            return sortHelpers.cmpStr(a.name, b.name, dir);
          case "category":
            return sortHelpers.cmpStr(
              categoryMap[a.categoryId ?? ""] ?? "",
              categoryMap[b.categoryId ?? ""] ?? "",
              dir
            );
          case "modelSerial":
            return sortHelpers.cmpStr(
              [a.model, a.serialNo].filter(Boolean).join(" "),
              [b.model, b.serialNo].filter(Boolean).join(" "),
              dir
            );
          case "location":
            return sortHelpers.cmpStr(a.location ?? "", b.location ?? "", dir);
          case "status": {
            const ra = STATUS_RANK[a.status] ?? 99;
            const rb = STATUS_RANK[b.status] ?? 99;
            return sortHelpers.cmpNum(ra, rb, dir);
          }
          case "acquiredAt":
            return sortHelpers.cmpDate(a.acquiredAt ?? "", b.acquiredAt ?? "", dir);
          default:
            return 0;
        }
      });
    };
  }, [sort, categoryMap]);

  const sortedEquipment = useMemo(() => sortEquipment(equipment), [sortEquipment, equipment]);
  const sortedArchivedEquipment = useMemo(
    () => sortEquipment(archivedEquipment),
    [sortEquipment, archivedEquipment]
  );

  useEffect(() => {
    if (!householdId) return;
    void loadData(householdId);
  }, [householdId, loadData]);

  useEffect(() => {
    if (!householdId || !showArchived) return;
    void loadArchived(householdId);
  }, [showArchived, householdId, loadArchived]);

  useEffect(() => {
    if (!actions.editingId) setEditOpen(false);
  }, [actions.editingId]);

  useEffect(() => {
    if (actions.message === "Equipment item added.") setCreateOpen(false);
  }, [actions.message]);

  // Kept mounted across reloads (first child in both returns below) so
  // screen readers announce success messages set just before a reload.
  const status = (
    <StatusMessage
      className="mb-6"
      message={announce}
      visible={!!actions.message && announce === actions.message}
    />
  );

  if (isLoading) return <LoadingSpinner label="Loading session…" />;
  if (!householdId)
    return (
      <EmptyState
        title="No household in session"
        description="Select a household to manage equipment."
      />
    );
  if (loading)
    return (
      <>
        {status}
        <LoadingSpinner label="Loading equipment…" />
      </>
    );

  return (
    <>
      {status}
      <div className="space-y-6">
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-lg font-semibold">Equipment</h2>
            <p className="mt-1 text-sm text-foreground">{equipment.length} items registered</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              to="/settings/equipment-categories"
              className="inline-flex rounded-md border border-border px-3 py-2 text-sm text-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              Categories
            </Link>
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              className={`inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors ${
                showArchived
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border text-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              <Archive size={14} />
              {showArchived ? "Hide archived" : "Show archived"}
            </button>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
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

        {equipment.length === 0 ? (
          <EmptyState
            title="No equipment yet"
            description="Track operational status, location, and service history for your gear."
            action={{ label: "Add equipment item", onClick: () => setCreateOpen(true) }}
          />
        ) : (
          <div
            ref={activeRegionRef}
            role="region"
            aria-labelledby={activeCaptionId}
            tabIndex={0}
            className={REGION_CLASS}
          >
            <table className="w-full min-w-[56rem] text-sm">
              <caption id={activeCaptionId} className="sr-only">
                Equipment
              </caption>
              <thead className="bg-muted/50">
                <tr>
                  <SortableHeader
                    label="Name"
                    colKey="name"
                    sort={sort}
                    onSort={(k) => sortBy(k, equipment.length)}
                    className="text-left px-4 py-2"
                  />
                  <SortableHeader
                    label="Category"
                    colKey="category"
                    sort={sort}
                    onSort={(k) => sortBy(k, equipment.length)}
                    className="text-left px-4 py-2"
                  />
                  <SortableHeader
                    label="Model / Serial"
                    colKey="modelSerial"
                    sort={sort}
                    onSort={(k) => sortBy(k, equipment.length)}
                    className="text-left px-4 py-2"
                  />
                  <SortableHeader
                    label="Location"
                    colKey="location"
                    sort={sort}
                    onSort={(k) => sortBy(k, equipment.length)}
                    className="text-left px-4 py-2"
                  />
                  <SortableHeader
                    label="Status"
                    colKey="status"
                    sort={sort}
                    onSort={(k) => sortBy(k, equipment.length)}
                    className="text-left px-4 py-2"
                  />
                  <SortableHeader
                    label="Acquired"
                    colKey="acquiredAt"
                    sort={sort}
                    onSort={(k) => sortBy(k, equipment.length)}
                    className="text-left px-4 py-2"
                  />
                  <th scope="col" className="text-right px-4 py-2 font-medium text-foreground">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {sortedEquipment.map((item) => (
                  <EquipmentRow
                    key={item.id}
                    item={item}
                    categoryMap={categoryMap}
                    onEdit={(row) => {
                      actions.startEdit(row);
                      setEditOpen(true);
                    }}
                    onArchive={setArchiveItemId}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}

        {showArchived ? (
          <div
            ref={archivedRegionRef}
            role="region"
            aria-labelledby={archivedEquipment.length > 0 ? archivedCaptionId : undefined}
            aria-label={archivedEquipment.length > 0 ? undefined : "Archived equipment"}
            tabIndex={0}
            className={REGION_CLASS}
          >
            <div className="flex items-center gap-2 border-b border-border bg-muted/30 px-4 py-2">
              <Archive size={13} className="text-foreground" />
              <span className="text-xs font-semibold uppercase tracking-wide text-foreground">
                Archived ({archivedEquipment.length})
              </span>
            </div>
            {archivedEquipment.length === 0 ? (
              <EmptyState
                title="No archived equipment"
                description="Archived items will appear here for restore actions."
              />
            ) : (
              <table className="w-full min-w-[56rem] text-sm">
                <caption id={archivedCaptionId} className="sr-only">
                  Archived equipment
                </caption>
                <thead className="bg-muted/50">
                  <tr>
                    <SortableHeader
                      label="Name"
                      colKey="name"
                      sort={sort}
                      onSort={(k) => sortBy(k, archivedEquipment.length)}
                      className="text-left px-4 py-2"
                    />
                    <SortableHeader
                      label="Category"
                      colKey="category"
                      sort={sort}
                      onSort={(k) => sortBy(k, archivedEquipment.length)}
                      className="text-left px-4 py-2"
                    />
                    <SortableHeader
                      label="Model / Serial"
                      colKey="modelSerial"
                      sort={sort}
                      onSort={(k) => sortBy(k, archivedEquipment.length)}
                      className="text-left px-4 py-2"
                    />
                    <SortableHeader
                      label="Location"
                      colKey="location"
                      sort={sort}
                      onSort={(k) => sortBy(k, archivedEquipment.length)}
                      className="text-left px-4 py-2"
                    />
                    <SortableHeader
                      label="Status"
                      colKey="status"
                      sort={sort}
                      onSort={(k) => sortBy(k, archivedEquipment.length)}
                      className="text-left px-4 py-2"
                    />
                    <SortableHeader
                      label="Acquired"
                      colKey="acquiredAt"
                      sort={sort}
                      onSort={(k) => sortBy(k, archivedEquipment.length)}
                      className="text-left px-4 py-2"
                    />
                    <th scope="col" className="text-right px-4 py-2 font-medium text-foreground">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {sortedArchivedEquipment.map((item) => (
                    <EquipmentRow
                      key={item.id}
                      item={item}
                      categoryMap={categoryMap}
                      onEdit={actions.startEdit}
                      onArchive={setArchiveItemId}
                      onRestore={setRestoreItemId}
                      isArchived
                    />
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ) : null}

        <FormSheet
          open={createOpen}
          onOpenChange={setCreateOpen}
          title="Add equipment item"
          description="Register service status, category, location, and serial details."
        >
          <form
            ref={createFormRef}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit(() => actions.createItem(), createFormRef);
            }}
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <EquipmentFormFields
                form={actions.createForm}
                setForm={actions.setCreateForm}
                categories={categories}
                nameError={error === EQUIPMENT_NAME_REQUIRED ? error : null}
              />
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-md border border-border px-4 py-2 text-sm text-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={actions.saving}
                className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {actions.saving ? "Saving…" : "Add item"}
              </button>
            </div>
          </form>
        </FormSheet>

        <FormSheet
          open={editOpen}
          onOpenChange={(open) => {
            setEditOpen(open);
            if (!open) actions.cancelEdit();
          }}
          title="Edit equipment item"
          description="Update category, service state, storage location, and notes."
        >
          <form
            ref={editFormRef}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit(() => actions.saveItemEdit(), editFormRef);
            }}
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <EquipmentFormFields
                form={actions.editForm}
                setForm={actions.setEditForm}
                categories={categories}
                nameError={error === EQUIPMENT_NAME_REQUIRED ? error : null}
              />
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditOpen(false);
                  actions.cancelEdit();
                }}
                className="rounded-md border border-border px-4 py-2 text-sm text-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={actions.saving}
                className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {actions.saving ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>
        </FormSheet>

        <ConfirmDialog
          open={archiveItemId !== null}
          onOpenChange={(open) => {
            if (!open) setArchiveItemId(null);
          }}
          title="Archive equipment item?"
          description="This hides the item from active equipment lists but keeps a restore path."
          confirmLabel="Archive"
          destructive
          onConfirm={() => {
            if (archiveItemId)
              void Promise.resolve(actions.archiveItem(archiveItemId)).finally(() =>
                focusRegion(activeRegionRef)
              );
            setArchiveItemId(null);
          }}
        />

        <ConfirmDialog
          open={restoreItemId !== null}
          onOpenChange={(open) => {
            if (!open) setRestoreItemId(null);
          }}
          title="Restore equipment item?"
          description="This returns the archived item to the active equipment list."
          confirmLabel="Restore"
          onConfirm={() => {
            if (restoreItemId)
              void Promise.resolve(actions.restoreItem(restoreItemId)).finally(() =>
                focusRegion(archivedRegionRef)
              );
            setRestoreItemId(null);
          }}
        />
      </div>
    </>
  );
}
