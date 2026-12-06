import { Elysia, t } from "elysia";
import { db } from "../../db/client";
import { tasks, taskDependencies, taskProgress, users } from "../../db/schema";
import { eq, isNull, and, inArray } from "drizzle-orm";
import { randomUUID } from "crypto";
import { requireAdmin, requireAuth, requireHouseholdScope } from "../../lib/routeAuth";
import { optionalISODate } from "../_shared/dates";
import { rejectEmptyPatch, rejectNulBytes, trimNameFields } from "../_shared/validation";
import { DEFAULT_LIST_LIMIT, markTruncated } from "../../lib/listLimits";

type ProgressStatus = "pending" | "in_progress" | "completed" | "overdue";

/**
 * completedAtUTC belongs to status "completed" only. Sending it with any other
 * resulting status is a 400; moving a row away from "completed" clears it.
 */
export function completionConflictError(
  nextStatus: ProgressStatus,
  completedAt: Date | undefined
): string | null {
  if (completedAt && nextStatus !== "completed") {
    return 'completedAtUTC is only allowed when status is "completed"';
  }
  return null;
}

/** completedBy must be the id of a user in the same household. */
async function completedByError(
  householdId: string,
  completedBy: string | undefined
): Promise<string | null> {
  if (completedBy === undefined) return null;
  const user = await db.query.users.findFirst({
    where: and(eq(users.id, completedBy), eq(users.householdId, householdId)),
    columns: { id: true },
  });
  return user ? null : "completedBy must be a user in this household";
}

async function unresolvedTaskDependencies(householdId: string, taskId: string) {
  const dependencies = await db.query.taskDependencies.findMany({
    where: eq(taskDependencies.taskId, taskId),
  });
  if (dependencies.length === 0) return [];

  const dependencyIds = [...new Set(dependencies.map((d) => d.dependsOnTaskId))];

  const progressRows = await db.query.taskProgress.findMany({
    where: and(
      eq(taskProgress.householdId, householdId),
      isNull(taskProgress.archivedAtUTC),
      inArray(taskProgress.taskId, dependencyIds)
    ),
  });

  const completedIds = new Set(
    progressRows.filter((row) => row.status === "completed").map((row) => row.taskId)
  );

  const unresolvedIds = dependencyIds.filter((id) => !completedIds.has(id));
  if (unresolvedIds.length === 0) return [];

  const unresolvedTasks = await db.query.tasks.findMany({
    where: and(isNull(tasks.archivedAtUTC), inArray(tasks.id, unresolvedIds)),
  });

  const titleById = new Map(unresolvedTasks.map((row) => [row.id, row.title]));
  return unresolvedIds.map((id) => ({ id, title: titleById.get(id) ?? "Unknown task" }));
}

export const tasksRoute = new Elysia({ prefix: "/tasks", tags: ["tasks"] })
  .onTransform(trimNameFields)
  .onBeforeHandle(rejectNulBytes)

  .get(
    "/",
    async ({ request, set, query }) => {
      const claims = requireAuth(request, set);
      if (!claims) return { error: "Unauthorized" };

      const conditions: ReturnType<typeof eq>[] = [isNull(tasks.archivedAtUTC)];

      if (query.moduleId) {
        conditions.push(eq(tasks.moduleId, query.moduleId));
      }
      if (query.readinessLevel) {
        conditions.push(eq(tasks.readinessLevel, query.readinessLevel!));
      }
      if (query.scenario) {
        conditions.push(eq(tasks.scenario, query.scenario!));
      }

      const rows = await db.query.tasks.findMany({
        where: and(...conditions),
        orderBy: tasks.sortOrder,
      });

      const deduped = new Map<string, (typeof rows)[number]>();
      for (const row of rows) {
        const key = [
          row.moduleId,
          row.readinessLevel,
          row.scenario,
          row.taskClass,
          row.title.trim().toLowerCase(),
        ].join(":");
        if (!deduped.has(key)) deduped.set(key, row);
      }

      return Array.from(deduped.values());
    },
    {
      query: t.Object({
        moduleId: t.Optional(t.String({ minLength: 36, maxLength: 36 })),
        readinessLevel: t.Optional(
          t.Union([
            t.Literal("l1_72h"),
            t.Literal("l2_14d"),
            t.Literal("l3_30d"),
            t.Literal("l4_90d"),
          ])
        ),
        scenario: t.Optional(
          t.Union([t.Literal("both"), t.Literal("shelter_in_place"), t.Literal("evacuation")])
        ),
      }),
      detail: { summary: "List all tasks" },
    }
  )

  .get(
    "/by-id/:id",
    async ({ request, params, set }) => {
      const claims = requireAuth(request, set);
      if (!claims) return { error: "Unauthorized" };

      const row = await db.query.tasks.findFirst({
        where: and(eq(tasks.id, params.id), isNull(tasks.archivedAtUTC)),
      });
      if (!row) {
        set.status = 404;
        return { error: "Task not found" };
      }
      return row;
    },
    { detail: { summary: "Get a task by ID" } }
  )

  .get(
    "/by-id/:id/dependencies",
    async ({ request, set, params }) => {
      const claims = requireAuth(request, set);
      if (!claims) return { error: "Unauthorized" };

      const dependencyRows = await db.query.taskDependencies.findMany({
        where: eq(taskDependencies.taskId, params.id),
      });
      if (dependencyRows.length === 0) return [];

      const dependencyIds = [...new Set(dependencyRows.map((row) => row.dependsOnTaskId))];
      const dependencyTasks = await db.query.tasks.findMany({
        where: and(isNull(tasks.archivedAtUTC), inArray(tasks.id, dependencyIds)),
      });
      const taskById = new Map(dependencyTasks.map((row) => [row.id, row]));

      return dependencyRows.map((row) => ({
        ...row,
        dependsOnTask: taskById.get(row.dependsOnTaskId) ?? null,
      }));
    },
    { detail: { summary: "List dependencies for a task" } }
  )

  .post(
    "/by-id/:id/dependencies",
    async ({ request, set, params, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      if (params.id === body.dependsOnTaskId) {
        set.status = 400;
        return { error: "Task cannot depend on itself" };
      }

      const [task, dependsOn] = await Promise.all([
        db.query.tasks.findFirst({
          where: and(eq(tasks.id, params.id), isNull(tasks.archivedAtUTC)),
        }),
        db.query.tasks.findFirst({
          where: and(eq(tasks.id, body.dependsOnTaskId), isNull(tasks.archivedAtUTC)),
        }),
      ]);

      if (!task || !dependsOn) {
        set.status = 404;
        return { error: "Task or dependency task not found" };
      }

      const existing = await db.query.taskDependencies.findFirst({
        where: and(
          eq(taskDependencies.taskId, params.id),
          eq(taskDependencies.dependsOnTaskId, body.dependsOnTaskId)
        ),
      });
      if (existing) {
        set.status = 409;
        return { error: "Dependency already exists" };
      }

      const id = randomUUID();
      await db.insert(taskDependencies).values({
        id,
        taskId: params.id,
        dependsOnTaskId: body.dependsOnTaskId,
      });
      return db.query.taskDependencies.findFirst({ where: eq(taskDependencies.id, id) });
    },
    {
      body: t.Object({
        dependsOnTaskId: t.String({ minLength: 36, maxLength: 36 }),
      }),
      detail: { summary: "Add a dependency edge for a task" },
    }
  )

  .post(
    "/",
    async ({ request, set, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      const id = randomUUID();
      await db.insert(tasks).values({
        id,
        moduleId: body.moduleId,
        sectionId: body.sectionId,
        title: body.title,
        description: body.description,
        taskClass: body.taskClass,
        readinessLevel: body.readinessLevel,
        scenario: body.scenario,
        isRecurring: body.isRecurring,
        recurDays: body.recurDays,
        sortOrder: body.sortOrder,
        evidencePrompt: body.evidencePrompt,
      });
      return db.query.tasks.findFirst({ where: eq(tasks.id, id) });
    },
    {
      body: t.Object({
        moduleId: t.String({ minLength: 36, maxLength: 36 }),
        sectionId: t.Optional(t.String({ minLength: 36, maxLength: 36 })),
        title: t.String({ minLength: 1, maxLength: 500 }),
        description: t.Optional(t.String({ maxLength: 10000 })),
        taskClass: t.Optional(
          t.Union([
            t.Literal("acquire"),
            t.Literal("prepare"),
            t.Literal("test"),
            t.Literal("maintain"),
            t.Literal("document"),
          ])
        ),
        readinessLevel: t.Optional(
          t.Union([
            t.Literal("l1_72h"),
            t.Literal("l2_14d"),
            t.Literal("l3_30d"),
            t.Literal("l4_90d"),
          ])
        ),
        scenario: t.Optional(
          t.Union([t.Literal("both"), t.Literal("shelter_in_place"), t.Literal("evacuation")])
        ),
        isRecurring: t.Optional(t.Boolean()),
        recurDays: t.Optional(t.Integer({ minimum: 1, maximum: 3650 })),
        sortOrder: t.Optional(t.Integer({ minimum: -10000, maximum: 10000 })),
        evidencePrompt: t.Optional(t.String({ maxLength: 500 })),
      }),
      detail: { summary: "Create a task" },
    }
  )

  .patch(
    "/by-id/:id",
    async ({ request, set, params, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };
      const empty = rejectEmptyPatch(body, set);
      if (empty) return empty;

      const row = await db.transaction(async (tx) => {
        const existing = await tx.query.tasks.findFirst({
          where: and(eq(tasks.id, params.id), isNull(tasks.archivedAtUTC)),
        });
        if (!existing) return null;

        await tx
          .update(tasks)
          .set({
            moduleId: body.moduleId,
            sectionId: body.sectionId,
            title: body.title,
            description: body.description,
            taskClass: body.taskClass,
            readinessLevel: body.readinessLevel,
            scenario: body.scenario,
            isRecurring: body.isRecurring,
            recurDays: body.recurDays,
            sortOrder: body.sortOrder,
            evidencePrompt: body.evidencePrompt,
          })
          .where(and(eq(tasks.id, params.id), isNull(tasks.archivedAtUTC)));

        return tx.query.tasks.findFirst({
          where: and(eq(tasks.id, params.id), isNull(tasks.archivedAtUTC)),
        });
      });

      if (!row) {
        set.status = 404;
        return { error: "Task not found" };
      }
      return row;
    },
    {
      body: t.Partial(
        t.Object({
          moduleId: t.String({ minLength: 36, maxLength: 36 }),
          sectionId: t.String({ minLength: 36, maxLength: 36 }),
          title: t.String({ minLength: 1, maxLength: 500 }),
          description: t.String({ maxLength: 10000 }),
          taskClass: t.Union([
            t.Literal("acquire"),
            t.Literal("prepare"),
            t.Literal("test"),
            t.Literal("maintain"),
            t.Literal("document"),
          ]),
          readinessLevel: t.Union([
            t.Literal("l1_72h"),
            t.Literal("l2_14d"),
            t.Literal("l3_30d"),
            t.Literal("l4_90d"),
          ]),
          scenario: t.Union([
            t.Literal("both"),
            t.Literal("shelter_in_place"),
            t.Literal("evacuation"),
          ]),
          isRecurring: t.Boolean(),
          recurDays: t.Integer({ minimum: 1, maximum: 3650 }),
          sortOrder: t.Integer({ minimum: -10000, maximum: 10000 }),
          evidencePrompt: t.String({ maxLength: 500 }),
        })
      ),
      detail: { summary: "Update a task" },
    }
  )

  // Task progress (ticksheet)
  .get(
    "/:householdId/progress",
    async ({ request, set, params }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      const rows = await db.query.taskProgress.findMany({
        where: and(
          eq(taskProgress.householdId, params.householdId),
          isNull(taskProgress.archivedAtUTC)
        ),
        limit: DEFAULT_LIST_LIMIT,
      });
      markTruncated(set, rows.length);
      return rows;
    },
    { detail: { summary: "Get all task progress for a household" } }
  )

  .post(
    "/:householdId/progress",
    async ({ request, set, params, body }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      // Validate date strings before any DB work
      // Both are TIMESTAMP columns; "" is an invalid date, not "clear".
      let parsedCompletedAt: Date | undefined;
      let parsedNextDueAt: Date | undefined;
      try {
        parsedCompletedAt = optionalISODate(body.completedAtUTC, "completedAtUTC", "timestamp");
        parsedNextDueAt = optionalISODate(body.nextDueAtUTC, "nextDueAtUTC", "timestamp");
      } catch (err: any) {
        set.status = 400;
        return { error: err.message };
      }

      const task = await db.query.tasks.findFirst({
        where: and(eq(tasks.id, body.taskId), isNull(tasks.archivedAtUTC)),
      });
      if (!task) {
        set.status = 404;
        return { error: "Task not found" };
      }

      const userError = await completedByError(params.householdId, body.completedBy);
      if (userError) {
        set.status = 400;
        return { error: userError };
      }

      const existing = await db.query.taskProgress.findFirst({
        where: and(
          eq(taskProgress.householdId, params.householdId),
          eq(taskProgress.taskId, body.taskId),
          isNull(taskProgress.archivedAtUTC)
        ),
      });

      if (existing) {
        const nextStatus = body.status ?? existing.status;
        const conflict = completionConflictError(nextStatus, parsedCompletedAt);
        if (conflict) {
          set.status = 400;
          return { error: conflict };
        }
        if (nextStatus === "completed") {
          const unresolved = await unresolvedTaskDependencies(params.householdId, body.taskId);
          if (unresolved.length > 0) {
            set.status = 409;
            return {
              error: "Task has incomplete dependencies",
              unresolvedDependencies: unresolved,
            };
          }
        }

        const now = new Date();
        const nextCompletedAt = parsedCompletedAt
          ? parsedCompletedAt
          : nextStatus === "completed"
            ? (existing.completedAtUTC ?? now)
            : null;

        await db
          .update(taskProgress)
          .set({
            status: nextStatus,
            completedAtUTC: nextCompletedAt,
            nextDueAtUTC: parsedNextDueAt ?? existing.nextDueAtUTC,
            evidenceNote: body.evidenceNote ?? existing.evidenceNote,
            completedBy: body.completedBy ?? existing.completedBy,
          })
          .where(
            and(
              eq(taskProgress.id, existing.id),
              eq(taskProgress.householdId, params.householdId),
              isNull(taskProgress.archivedAtUTC)
            )
          );

        return db.query.taskProgress.findFirst({
          where: and(
            eq(taskProgress.id, existing.id),
            eq(taskProgress.householdId, params.householdId),
            isNull(taskProgress.archivedAtUTC)
          ),
        });
      }

      const conflict = completionConflictError(body.status ?? "pending", parsedCompletedAt);
      if (conflict) {
        set.status = 400;
        return { error: conflict };
      }

      if (body.status === "completed") {
        const unresolved = await unresolvedTaskDependencies(params.householdId, body.taskId);
        if (unresolved.length > 0) {
          set.status = 409;
          return {
            error: "Task has incomplete dependencies",
            unresolvedDependencies: unresolved,
          };
        }
      }

      const id = randomUUID();
      await db.insert(taskProgress).values({
        id,
        householdId: params.householdId,
        taskId: body.taskId,
        status: body.status,
        completedAtUTC: body.status === "completed" ? (parsedCompletedAt ?? new Date()) : undefined,
        nextDueAtUTC: parsedNextDueAt,
        evidenceNote: body.evidenceNote,
        completedBy: body.completedBy,
      });
      return db.query.taskProgress.findFirst({ where: eq(taskProgress.id, id) });
    },
    {
      body: t.Object({
        taskId: t.String({ minLength: 36, maxLength: 36 }),
        status: t.Optional(
          t.Union([
            t.Literal("pending"),
            t.Literal("in_progress"),
            t.Literal("completed"),
            t.Literal("overdue"),
          ])
        ),
        completedAtUTC: t.Optional(t.String({ maxLength: 64 })),
        nextDueAtUTC: t.Optional(t.String({ maxLength: 64 })),
        evidenceNote: t.Optional(t.String({ maxLength: 10000 })),
        completedBy: t.Optional(t.String({ maxLength: 255 })),
      }),
      detail: { summary: "Create or update task progress entry" },
    }
  )

  .patch(
    "/:householdId/progress/:id",
    async ({ request, set, params, body }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };
      const empty = rejectEmptyPatch(body, set);
      if (empty) return empty;

      // Validate date strings before any DB work
      // Both are TIMESTAMP columns; "" is an invalid date, not "clear".
      let parsedCompletedAt: Date | undefined;
      let parsedNextDueAt: Date | undefined;
      try {
        parsedCompletedAt = optionalISODate(body.completedAtUTC, "completedAtUTC", "timestamp");
        parsedNextDueAt = optionalISODate(body.nextDueAtUTC, "nextDueAtUTC", "timestamp");
      } catch (err: any) {
        set.status = 400;
        return { error: err.message };
      }

      const existing = await db.query.taskProgress.findFirst({
        where: and(
          eq(taskProgress.id, params.id),
          eq(taskProgress.householdId, params.householdId),
          isNull(taskProgress.archivedAtUTC)
        ),
      });
      if (!existing) {
        set.status = 404;
        return { error: "Task progress not found" };
      }

      const nextStatus = body.status ?? existing.status;
      const conflict = completionConflictError(nextStatus, parsedCompletedAt);
      if (conflict) {
        set.status = 400;
        return { error: conflict };
      }
      const userError = await completedByError(params.householdId, body.completedBy);
      if (userError) {
        set.status = 400;
        return { error: userError };
      }
      if (nextStatus === "completed") {
        const unresolved = await unresolvedTaskDependencies(params.householdId, existing.taskId);
        if (unresolved.length > 0) {
          set.status = 409;
          return {
            error: "Task has incomplete dependencies",
            unresolvedDependencies: unresolved,
          };
        }
      }

      // Leaving "completed" clears completedAtUTC; entering it stamps now unless given.
      let completedAtUTC: Date | null | undefined;
      if (nextStatus !== "completed") completedAtUTC = null;
      else if (parsedCompletedAt) completedAtUTC = parsedCompletedAt;
      else if (existing.status !== "completed" || !existing.completedAtUTC) {
        completedAtUTC = new Date();
      }

      await db
        .update(taskProgress)
        .set({
          status: body.status,
          completedAtUTC,
          nextDueAtUTC: parsedNextDueAt,
          evidenceNote: body.evidenceNote,
          completedBy: body.completedBy,
        })
        .where(
          and(
            eq(taskProgress.id, params.id),
            eq(taskProgress.householdId, params.householdId),
            isNull(taskProgress.archivedAtUTC)
          )
        );
      return db.query.taskProgress.findFirst({
        where: and(
          eq(taskProgress.id, params.id),
          eq(taskProgress.householdId, params.householdId),
          isNull(taskProgress.archivedAtUTC)
        ),
      });
    },
    {
      body: t.Partial(
        t.Object({
          status: t.Union([
            t.Literal("pending"),
            t.Literal("in_progress"),
            t.Literal("completed"),
            t.Literal("overdue"),
          ]),
          completedAtUTC: t.String({ maxLength: 64 }),
          nextDueAtUTC: t.String({ maxLength: 64 }),
          evidenceNote: t.String({ maxLength: 10000 }),
          completedBy: t.String({ maxLength: 255 }),
        })
      ),
      detail: { summary: "Update task progress (check/uncheck)" },
    }
  );
