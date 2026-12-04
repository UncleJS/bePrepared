import { Elysia, t } from "elysia";
import { db } from "../../db/client";
import { inventoryItems, inventoryLots, inventoryCategories } from "../../db/schema";
import { eq, isNull, and, lte, gte, inArray } from "drizzle-orm";
import { randomUUID } from "crypto";
import { requireAuth, requireHouseholdScope } from "../../lib/routeAuth";
import {
  isAllowedCategoryForHousehold,
  requireAllowedCategoryForHousehold,
  requireCustomCategoryForHousehold,
  validateCategoryReplacementInput,
} from "../_shared/categoryHelpers";
import { addUTCDays, parseISODate } from "../_shared/dates";
import { DEFAULT_LIST_LIMIT, markTruncated, mysqlAffectedRows } from "../../lib/listLimits";

export const inventoryRoute = new Elysia({ prefix: "/inventory", tags: ["inventory"] })

  .get(
    "/categories",
    async ({ request, set }) => {
      const claims = requireAuth(request, set);
      if (!claims) return { error: "Unauthorized" };

      return db.query.inventoryCategories.findMany({
        where: and(
          isNull(inventoryCategories.householdId),
          eq(inventoryCategories.isSystem, true),
          isNull(inventoryCategories.archivedAtUTC)
        ),
        orderBy: inventoryCategories.sortOrder,
      });
    },
    { detail: { summary: "List inventory categories" } }
  )

  .get(
    "/:householdId/categories",
    async ({ request, set, params }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      return db.query.inventoryCategories
        .findMany({
          where: and(
            isNull(inventoryCategories.archivedAtUTC),
            eq(inventoryCategories.isSystem, true),
            isNull(inventoryCategories.householdId)
          ),
          orderBy: inventoryCategories.sortOrder,
        })
        .then(async (systemRows) => {
          const customRows = await db.query.inventoryCategories.findMany({
            where: and(
              eq(inventoryCategories.householdId, params.householdId),
              isNull(inventoryCategories.archivedAtUTC)
            ),
            orderBy: inventoryCategories.sortOrder,
          });
          return [...systemRows, ...customRows];
        });
    },
    { detail: { summary: "List inventory categories for household (system + custom)" } }
  )

  .post(
    "/:householdId/categories",
    async ({ request, set, params, body }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      const id = randomUUID();
      await db.insert(inventoryCategories).values({
        id,
        householdId: params.householdId,
        isSystem: false,
        name: body.name,
        slug: body.slug,
        sortOrder: body.sortOrder ?? 100,
      });
      return db.query.inventoryCategories.findFirst({ where: eq(inventoryCategories.id, id) });
    },
    {
      body: t.Object({
        name: t.String({ minLength: 1, maxLength: 255 }),
        slug: t.String({ minLength: 1, maxLength: 100 }),
        sortOrder: t.Optional(t.Number({ minimum: -10000, maximum: 10000 })),
      }),
      detail: { summary: "Create custom inventory category" },
    }
  )

  .patch(
    "/:householdId/categories/:categoryId",
    async ({ request, set, params, body }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      const cat = await db.query.inventoryCategories.findFirst({
        where: eq(inventoryCategories.id, params.categoryId),
      });
      if (!requireCustomCategoryForHousehold(cat, params.householdId, set)) {
        return { error: "Custom category not found" };
      }

      await db
        .update(inventoryCategories)
        .set({ name: body.name, slug: body.slug, sortOrder: body.sortOrder })
        .where(eq(inventoryCategories.id, params.categoryId));
      return db.query.inventoryCategories.findFirst({
        where: eq(inventoryCategories.id, params.categoryId),
      });
    },
    {
      body: t.Partial(
        t.Object({
          name: t.String({ minLength: 1, maxLength: 255 }),
          slug: t.String({ minLength: 1, maxLength: 100 }),
          sortOrder: t.Number({ minimum: -10000, maximum: 10000 }),
        })
      ),
      detail: { summary: "Update custom inventory category" },
    }
  )

  .delete(
    "/:householdId/categories/:categoryId",
    async ({ request, set, params, query }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      const cat = await db.query.inventoryCategories.findFirst({
        where: eq(inventoryCategories.id, params.categoryId),
      });
      if (!requireCustomCategoryForHousehold(cat, params.householdId, set)) {
        return { error: "Custom category not found" };
      }

      const linkedItems = await db.query.inventoryItems.findMany({
        where: and(
          eq(inventoryItems.householdId, params.householdId),
          eq(inventoryItems.categoryId, params.categoryId),
          isNull(inventoryItems.archivedAtUTC)
        ),
      });

      if (linkedItems.length > 0) {
        if (!query.replacementCategoryId) {
          set.status = 409;
          return {
            error: "Category has active inventory items",
            activeItemCount: linkedItems.length,
            hint: "Provide replacementCategoryId to reassign items before archiving",
          };
        }

        const replacementValidation = validateCategoryReplacementInput(
          query.replacementCategoryId,
          params.categoryId,
          set
        );
        if (!replacementValidation.ok) {
          return { error: replacementValidation.error };
        }
      }

      const replacementCategoryId = query.replacementCategoryId;
      const txResult = await db.transaction(async (tx) => {
        if (linkedItems.length > 0 && replacementCategoryId) {
          const replacementRows = await tx
            .select()
            .from(inventoryCategories)
            .where(eq(inventoryCategories.id, replacementCategoryId))
            .limit(1);
          const replacement = replacementRows[0];
          const replacementAllowed = isAllowedCategoryForHousehold(replacement, params.householdId);
          if (!replacementAllowed) {
            return { error: "Invalid replacement category for household" } as const;
          }

          await tx
            .update(inventoryItems)
            .set({ categoryId: replacementCategoryId })
            .where(
              and(
                eq(inventoryItems.householdId, params.householdId),
                eq(inventoryItems.categoryId, params.categoryId),
                isNull(inventoryItems.archivedAtUTC)
              )
            );
        }

        await tx
          .update(inventoryCategories)
          .set({ archivedAtUTC: new Date() })
          .where(eq(inventoryCategories.id, params.categoryId));

        return { archived: true } as const;
      });

      if ("error" in txResult) {
        set.status = 400;
        return { error: txResult.error };
      }

      return { archived: true };
    },
    {
      query: t.Object({
        replacementCategoryId: t.Optional(t.String({ minLength: 36, maxLength: 36 })),
      }),
      detail: { summary: "Archive custom inventory category" },
    }
  )

  .get(
    "/:householdId/items",
    async ({ request, set, params }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      const items = await db.query.inventoryItems.findMany({
        where: and(
          eq(inventoryItems.householdId, params.householdId),
          isNull(inventoryItems.archivedAtUTC)
        ),
        limit: DEFAULT_LIST_LIMIT,
      });
      markTruncated(set, items.length);

      const itemIds = items.map((item) => item.id);
      const lots =
        itemIds.length === 0
          ? []
          : await db.query.inventoryLots.findMany({
              where: and(
                eq(inventoryLots.householdId, params.householdId),
                isNull(inventoryLots.archivedAtUTC),
                inArray(inventoryLots.itemId, itemIds)
              ),
            });

      return items.map((item) => ({
        ...item,
        lots: lots.filter((lot) => lot.itemId === item.id),
      }));
    },
    { detail: { summary: "List all inventory items for a household" } }
  )

  .post(
    "/:householdId/items",
    async ({ request, set, params, body }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      if (body.categoryId) {
        const category = await db.query.inventoryCategories.findFirst({
          where: eq(inventoryCategories.id, body.categoryId),
        });
        if (!requireAllowedCategoryForHousehold(category, params.householdId, set)) {
          return { error: "Invalid category for household" };
        }
      }

      const id = randomUUID();
      await db.insert(inventoryItems).values({
        id,
        householdId: params.householdId,
        name: body.name,
        categoryId: body.categoryId,
        description: body.description,
        unit: body.unit,
        location: body.location,
        targetQty: body.targetQty != null ? String(body.targetQty) : undefined,
        lowStockThreshold:
          body.lowStockThreshold != null ? String(body.lowStockThreshold) : undefined,
        defaultReplaceDays: body.defaultReplaceDays,
        isTrackedByExpiry: body.isTrackedByExpiry,
        notes: body.notes,
      });
      return db.query.inventoryItems.findFirst({ where: eq(inventoryItems.id, id) });
    },
    {
      body: t.Object({
        name: t.String({ minLength: 1, maxLength: 500 }),
        categoryId: t.Optional(t.String({ minLength: 36, maxLength: 36 })),
        description: t.Optional(t.String({ maxLength: 10000 })),
        unit: t.Optional(t.String({ maxLength: 50 })),
        location: t.Optional(t.String({ maxLength: 255 })),
        targetQty: t.Optional(t.Number({ minimum: 0, maximum: 1000000000 })),
        lowStockThreshold: t.Optional(t.Number({ minimum: 0, maximum: 1000000000 })),
        defaultReplaceDays: t.Optional(t.Number({ minimum: 1, maximum: 36500 })),
        isTrackedByExpiry: t.Optional(t.Boolean()),
        notes: t.Optional(t.String({ maxLength: 10000 })),
      }),
      detail: { summary: "Create an inventory item" },
    }
  )

  .patch(
    "/:householdId/items/:itemId",
    async ({ request, set, params, body }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      if (body.categoryId) {
        const category = await db.query.inventoryCategories.findFirst({
          where: eq(inventoryCategories.id, body.categoryId),
        });
        if (!requireAllowedCategoryForHousehold(category, params.householdId, set)) {
          return { error: "Invalid category for household" };
        }
      }

      await db
        .update(inventoryItems)
        .set({
          name: body.name,
          categoryId: body.categoryId,
          description: body.description,
          unit: body.unit,
          location: body.location,
          targetQty: body.targetQty != null ? String(body.targetQty) : undefined,
          lowStockThreshold:
            body.lowStockThreshold != null ? String(body.lowStockThreshold) : undefined,
          defaultReplaceDays: body.defaultReplaceDays,
          isTrackedByExpiry: body.isTrackedByExpiry,
          notes: body.notes,
        })
        .where(
          and(
            eq(inventoryItems.id, params.itemId),
            eq(inventoryItems.householdId, params.householdId),
            isNull(inventoryItems.archivedAtUTC)
          )
        );
      return db.query.inventoryItems.findFirst({
        where: and(
          eq(inventoryItems.id, params.itemId),
          eq(inventoryItems.householdId, params.householdId),
          isNull(inventoryItems.archivedAtUTC)
        ),
      });
    },
    {
      body: t.Partial(
        t.Object({
          name: t.String({ minLength: 1, maxLength: 500 }),
          categoryId: t.String({ minLength: 36, maxLength: 36 }),
          description: t.String({ maxLength: 10000 }),
          unit: t.String({ maxLength: 50 }),
          location: t.String({ maxLength: 255 }),
          targetQty: t.Number({ minimum: 0, maximum: 1000000000 }),
          lowStockThreshold: t.Number({ minimum: 0, maximum: 1000000000 }),
          defaultReplaceDays: t.Number({ minimum: 1, maximum: 36500 }),
          isTrackedByExpiry: t.Boolean(),
          notes: t.String({ maxLength: 10000 }),
        })
      ),
      detail: { summary: "Update an inventory item" },
    }
  )

  .delete(
    "/:householdId/items/:itemId",
    async ({ request, set, params }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      const archivedAt = new Date();
      const archived = await db.transaction(async (tx) => {
        const itemResult = await tx
          .update(inventoryItems)
          .set({ archivedAtUTC: archivedAt })
          .where(
            and(
              eq(inventoryItems.id, params.itemId),
              eq(inventoryItems.householdId, params.householdId),
              isNull(inventoryItems.archivedAtUTC)
            )
          );
        if (mysqlAffectedRows(itemResult) === 0) return false;
        await tx
          .update(inventoryLots)
          .set({ archivedAtUTC: archivedAt })
          .where(
            and(
              eq(inventoryLots.itemId, params.itemId),
              eq(inventoryLots.householdId, params.householdId),
              isNull(inventoryLots.archivedAtUTC)
            )
          );
        return true;
      });
      if (!archived) {
        set.status = 404;
        return { error: "Item not found" };
      }
      return { archived: true };
    },
    { detail: { summary: "Archive an inventory item" } }
  )

  // Lots (batches)
  .post(
    "/:householdId/items/:itemId/lots",
    async ({ request, set, params, body }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      // Validate date strings before any DB work
      let acquiredAt: Date | undefined;
      let expiresAt: Date | undefined;
      try {
        if (body.acquiredAt) acquiredAt = parseISODate(body.acquiredAt, "acquiredAt");
        if (body.expiresAt) expiresAt = parseISODate(body.expiresAt, "expiresAt");
      } catch (err: any) {
        set.status = 400;
        return { error: err.message };
      }

      const item = await db.query.inventoryItems.findFirst({
        where: and(
          eq(inventoryItems.id, params.itemId),
          eq(inventoryItems.householdId, params.householdId),
          isNull(inventoryItems.archivedAtUTC)
        ),
      });
      if (!item) {
        set.status = 404;
        return { error: "Inventory item not found" };
      }

      const id = randomUUID();
      const replaceDays = body.replaceDays ?? undefined;
      const nextReplaceAt =
        replaceDays && acquiredAt
          ? new Date(acquiredAt.getTime() + replaceDays * 86400000)
          : undefined;
      await db.insert(inventoryLots).values({
        id,
        itemId: params.itemId,
        householdId: params.householdId,
        qty: String(body.qty),
        acquiredAt,
        expiresAt,
        replaceDays: body.replaceDays,
        nextReplaceAt,
        batchRef: body.batchRef,
        notes: body.notes,
      });
      return db.query.inventoryLots.findFirst({ where: eq(inventoryLots.id, id) });
    },
    {
      body: t.Object({
        qty: t.Number({ minimum: 0, maximum: 1000000000 }),
        acquiredAt: t.Optional(t.String({ maxLength: 64 })),
        expiresAt: t.Optional(t.String({ maxLength: 64 })),
        replaceDays: t.Optional(t.Number({ minimum: 1, maximum: 36500 })),
        batchRef: t.Optional(t.String({ maxLength: 255 })),
        notes: t.Optional(t.String({ maxLength: 10000 })),
      }),
      detail: { summary: "Add a lot (batch) to an inventory item" },
    }
  )

  .delete(
    "/:householdId/items/:itemId/lots/:lotId",
    async ({ request, set, params }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      await db
        .update(inventoryLots)
        .set({ archivedAtUTC: new Date() })
        .where(
          and(
            eq(inventoryLots.id, params.lotId),
            eq(inventoryLots.itemId, params.itemId),
            eq(inventoryLots.householdId, params.householdId),
            isNull(inventoryLots.archivedAtUTC)
          )
        );
      return { archived: true };
    },
    { detail: { summary: "Archive (consume/dispose) a lot" } }
  )

  .patch(
    "/:householdId/items/:itemId/lots/:lotId",
    async ({ request, set, params, body }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      // Validate date strings before any DB work
      let acquiredAt: Date | undefined;
      let expiresAt: Date | undefined;
      let parsedNextReplaceAt: Date | undefined;
      try {
        if (body.acquiredAt) acquiredAt = parseISODate(body.acquiredAt, "acquiredAt");
        if (body.expiresAt) expiresAt = parseISODate(body.expiresAt, "expiresAt");
        if (body.nextReplaceAt)
          parsedNextReplaceAt = parseISODate(body.nextReplaceAt, "nextReplaceAt");
      } catch (err: any) {
        set.status = 400;
        return { error: err.message };
      }

      const replaceDays = body.replaceDays ?? undefined;
      const nextReplaceAt =
        replaceDays && acquiredAt
          ? new Date(acquiredAt.getTime() + replaceDays * 86400000)
          : parsedNextReplaceAt;

      await db
        .update(inventoryLots)
        .set({
          qty: body.qty != null ? String(body.qty) : undefined,
          acquiredAt,
          expiresAt,
          replaceDays,
          nextReplaceAt,
          batchRef: body.batchRef,
          notes: body.notes,
        })
        .where(
          and(
            eq(inventoryLots.id, params.lotId),
            eq(inventoryLots.itemId, params.itemId),
            eq(inventoryLots.householdId, params.householdId),
            isNull(inventoryLots.archivedAtUTC)
          )
        );

      return db.query.inventoryLots.findFirst({
        where: and(
          eq(inventoryLots.id, params.lotId),
          eq(inventoryLots.itemId, params.itemId),
          eq(inventoryLots.householdId, params.householdId),
          isNull(inventoryLots.archivedAtUTC)
        ),
      });
    },
    {
      body: t.Partial(
        t.Object({
          qty: t.Number({ minimum: 0, maximum: 1000000000 }),
          acquiredAt: t.String({ maxLength: 64 }),
          expiresAt: t.String({ maxLength: 64 }),
          replaceDays: t.Number({ minimum: 1, maximum: 36500 }),
          nextReplaceAt: t.String({ maxLength: 64 }),
          batchRef: t.String({ maxLength: 255 }),
          notes: t.String({ maxLength: 10000 }),
        })
      ),
      detail: { summary: "Update a lot (batch)" },
    }
  )

  // Expiry summary — lots expiring within N days
  .get(
    "/:householdId/expiring",
    async ({ request, set, params, query }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      const days = Number(query.days ?? 30);
      const cutoff = addUTCDays(new Date(), days);
      // Date only (UTC midnight): with the time of day, a lot expiring today
      // compared as '2026-12-04' < '2026-12-04 15:00' and was left out.
      const today = new Date(new Date().toISOString().slice(0, 10));
      const lots = await db.query.inventoryLots.findMany({
        where: and(
          eq(inventoryLots.householdId, params.householdId),
          isNull(inventoryLots.archivedAtUTC),
          lte(inventoryLots.expiresAt, cutoff),
          gte(inventoryLots.expiresAt, today)
        ),
        limit: DEFAULT_LIST_LIMIT,
      });
      markTruncated(set, lots.length);
      return lots;
    },
    {
      query: t.Object({ days: t.Optional(t.Number({ minimum: 1, maximum: 3650 })) }),
      detail: { summary: "Get lots expiring within N days" },
    }
  );
