"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { useActiveHouseholdId } from "@/lib/useActiveHouseholdId";
import { Plus } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorBanner } from "@/components/ui/ErrorBanner";
import { FormSheet } from "@/components/ui/FormSheet";
import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import { StatusMessage } from "@/components/ui/StatusMessage";
import { focusFirstInvalid } from "@/lib/formErrors";
import { MaintenanceFormFields } from "./MaintenanceFormFields";
import { MaintenanceRow } from "./MaintenanceRow";
import { useMaintenanceActions } from "./useMaintenanceActions";
import { useMaintenanceData } from "./useMaintenanceData";

export default function MaintenancePage() {
  const { householdId, isLoading } = useActiveHouseholdId();
  const [createOpen, setCreateOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const captionId = useId();
  const createFormRef = useRef<HTMLFormElement>(null);
  const editFormRef = useRef<HTMLFormElement>(null);

  async function submit(
    save: () => Promise<unknown> | void,
    formRef: RefObject<HTMLFormElement | null>
  ) {
    await save();
    focusFirstInvalid(formRef.current);
  }
  const {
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
  } = useMaintenanceData();
  const {
    saving,
    message,
    form,
    setForm,
    editingId,
    editForm,
    setEditForm,
    createSchedule,
    startEdit,
    cancelEdit,
    saveScheduleEdit,
  } = useMaintenanceActions({ householdId, reloadSchedules: loadSchedules, setError });

  useEffect(() => {
    if (!householdId) return;
    void loadData(householdId);
  }, [householdId, loadData]);

  useEffect(() => {
    if (!editingId) setEditOpen(false);
  }, [editingId]);

  useEffect(() => {
    if (message === "Maintenance schedule created.") setCreateOpen(false);
  }, [message]);

  // Kept mounted across reloads (first child in both returns below) so
  // screen readers announce success messages set just before a reload.
  const status = <StatusMessage className="mb-6" message={message} visible />;

  if (isLoading) return <LoadingSpinner label="Loading session…" />;
  if (!householdId)
    return (
      <EmptyState
        title="No household in session"
        description="Select a household to manage maintenance."
      />
    );
  if (loading)
    return (
      <>
        {status}
        <LoadingSpinner label="Loading maintenance…" />
      </>
    );

  return (
    <>
      {status}
      <div className="space-y-6">
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold">Maintenance</h1>
            <p className="mt-1 text-sm text-foreground">
              {sortedSchedules.length} schedules active
            </p>
          </div>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
          >
            <Plus size={14} /> Add schedule
          </button>
        </div>

        {error ? (
          <ErrorBanner
            message={error}
            retry={
              householdId && error === loadError ? () => void loadData(householdId) : undefined
            }
          />
        ) : null}

        {sortedSchedules.length === 0 ? (
          <EmptyState
            title="No maintenance schedules configured"
            description="Add recurring service reminders for generators, filters, batteries, and other equipment."
            action={{ label: "Add schedule", onClick: () => setCreateOpen(true) }}
          />
        ) : (
          <div
            role="region"
            aria-labelledby={captionId}
            tabIndex={0}
            className="overflow-x-auto rounded-lg border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <table className="w-full min-w-[56rem] text-sm">
              <caption id={captionId} className="sr-only">
                Maintenance schedules
              </caption>
              <thead className="bg-muted/50">
                <tr>
                  <th scope="col" className="px-4 py-2 text-left font-medium text-foreground">
                    Equipment
                  </th>
                  <th scope="col" className="px-4 py-2 text-left font-medium text-foreground">
                    Schedule
                  </th>
                  <th scope="col" className="px-4 py-2 text-left font-medium text-foreground">
                    Interval
                  </th>
                  <th scope="col" className="px-4 py-2 text-left font-medium text-foreground">
                    Last Done
                  </th>
                  <th scope="col" className="px-4 py-2 text-left font-medium text-foreground">
                    Next Due
                  </th>
                  <th scope="col" className="px-4 py-2 text-left font-medium text-foreground">
                    Status
                  </th>
                  <th scope="col" className="px-4 py-2 text-right font-medium text-foreground">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {sortedSchedules.map((schedule) => (
                  <MaintenanceRow
                    key={schedule.id}
                    schedule={schedule}
                    equipmentName={equipmentMap[schedule.equipmentItemId] ?? "—"}
                    onEdit={(row) => {
                      startEdit(row);
                      setEditOpen(true);
                    }}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}

        <FormSheet
          open={createOpen}
          onOpenChange={setCreateOpen}
          title="Define maintenance schedule"
          description="Create preventive maintenance reminders using equipment and template defaults."
        >
          <form
            ref={createFormRef}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit(() => createSchedule(), createFormRef);
            }}
          >
            <MaintenanceFormFields
              form={form}
              setForm={setForm}
              equipment={equipment}
              templates={templates}
              showEquipment
              showTemplate
              onTemplateChange={(templateId) => {
                const template = templates.find((row) => row.id === templateId);
                setForm((current) => ({
                  ...current,
                  templateId,
                  name: template?.name ?? current.name,
                  calDays:
                    template?.defaultCalDays != null
                      ? String(template.defaultCalDays)
                      : current.calDays,
                  graceDays:
                    template?.graceDays != null ? String(template.graceDays) : current.graceDays,
                }));
              }}
            />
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
                disabled={saving}
                className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {saving ? "Creating…" : "Create schedule"}
              </button>
            </div>
          </form>
        </FormSheet>

        <FormSheet
          open={editOpen}
          onOpenChange={(open) => {
            setEditOpen(open);
            if (!open) cancelEdit();
          }}
          title="Edit maintenance schedule"
          description="Update intervals, due dates, and active status."
        >
          <form
            ref={editFormRef}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit(() => saveScheduleEdit(), editFormRef);
            }}
          >
            <MaintenanceFormFields form={editForm} setForm={setEditForm} showLastDone showActive />
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditOpen(false);
                  cancelEdit();
                }}
                className="rounded-md border border-border px-4 py-2 text-sm text-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {saving ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>
        </FormSheet>
      </div>
    </>
  );
}
