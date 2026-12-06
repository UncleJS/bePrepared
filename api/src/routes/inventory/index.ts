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
import { addUTCDays, assertDateInRange, optionalISODate } from "../_shared/dates";
import {
  DECIMAL_10_2_MAX,
  decimalFieldsError,
  rejectEmptyPatch,
  rejectNulBytes,
  slugSchema,
  existingSlugSchema,
  slugPatchError,
  trimNameFields,
} from "../_shared/validation";
import { DEFAULT_LIST_LIMIT, markTruncated, mysqlAffectedRows } from "../../lib/listLimits";

/** DATE columns come back as Date or "YYYY-MM-DD" depending on the driver mode. */
function storedDate(value: Date | string | null | undefined): Date | null {
  if (value == null) return null;
  return value instanceof Date ? value : new Date(`${String(value).slice(0, 10)}T00:00:00.000Z`);
}

/** Compared by UTC calendar day: a lot may expire on the day it was acquired. */
export function lotDateOrderError(
  acquiredAt: Date | null | undefined,
  expiresAt: Date | null | undefined
): string | null {
  if (!acquiredAt || !expiresAt) return null;
  const acquiredDay = acquiredAt.toISOString().slice(0, 10);
  const expiresDay = expiresAt.toISOString().slice(0, 10);
  return expiresDay < acquiredDay ? "expiresAt must not be before acquiredAt" : null;
}

export const inventoryRoute = new Elysia({ prefix: "/inventory", tags: ["inventory"] })
  .onTransform(trimNameFields)
  .onBeforeHandle(rejectNulBytes)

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
        slug: slugSchema(),
        sortOrder: t.Optional(t.Integer({ minimum: -10000, maximum: 10000 })),
      }),
      detail: { summary: "Create custom inventory category" },
    }
  )

  .patch(
    "/:householdId/categories/:categoryId",
    async ({ request, set, params, body }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };
      const empty = rejectEmptyPatch(body, set);
      if (empty) return empty;

      const cat = await db.query.inventoryCategories.findFirst({
        where: eq(inventoryCategories.id, params.categoryId),
      });
      if (!requireCustomCategoryForHousehold(cat, params.householdId, set)) {
        return { error: "Custom category not found" };
      }
      const slugError = slugPatchError(body.slug, cat?.slug);
      if (slugError) {
        set.status = 400;
        return { error: slugError };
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
          slug: existingSlugSchema(),
          sortOrder: t.Integer({ minimum: -10000, maximum: 10000 }),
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

      const decimalError = decimalFieldsError({
        targetQty: [body.targetQty, 10, 2],
        lowStockThreshold: [body.lowStockThreshold, 10, 2],
      });
      if (decimalError) {
        set.status = 400;
        return { error: decimalError };
      }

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
        targetQty: t.Optional(t.Number({ minimum: 0, maximum: DECIMAL_10_2_MAX })),
        lowStockThreshold: t.Optional(t.Number({ minimum: 0, maximum: DECIMAL_10_2_MAX })),
        defaultReplaceDays: t.Optional(t.Integer({ minimum: 1, maximum: 36500 })),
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
      const empty = rejectEmptyPatch(body, set);
      if (empty) return empty;

      const decimalError = decimalFieldsError({
        targetQty: [body.targetQty, 10, 2],
        lowStockThreshold: [body.lowStockThreshold, 10, 2],
      });
      if (decimalError) {
        set.status = 400;
        return { error: decimalError };
      }

      const existing = await db.query.inventoryItems.findFirst({
        where: and(
          eq(inventoryItems.id, params.itemId),
          eq(inventoryItems.householdId, params.householdId),
          isNull(inventoryItems.archivedAtUTC)
        ),
      });
      if (!existing) {
        set.status = 404;
        return { error: "Item not found" };
      }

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
          targetQty: t.Number({ minimum: 0, maximum: DECIMAL_10_2_MAX }),
          lowStockThreshold: t.Number({ minimum: 0, maximum: DECIMAL_10_2_MAX }),
          defaultReplaceDays: t.Integer({ minimum: 1, maximum: 36500 }),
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

      // Validate input before any DB work. "" is an invalid date, not "no date".
      let acquiredAt: Date | undefined;
      let expiresAt: Date | undefined;
      let nextReplaceAt: Date | undefined;
      try {
        acquiredAt = optionalISODate(body.acquiredAt, "acquiredAt");
        expiresAt = optionalISODate(body.expiresAt, "expiresAt");
        if (body.replaceDays && acquiredAt) {
          nextReplaceAt = assertDateInRange(
            addUTCDays(acquiredAt, body.replaceDays),
            "acquiredAt + replaceDays"
          );
        }
      } catch (err: any) {
        set.status = 400;
        return { error: err.message };
      }
      const orderError = lotDateOrderError(acquiredAt, expiresAt);
      const decimalError = decimalFieldsError({ qty: [body.qty, 10, 2] });
      if (orderError || decimalError) {
        set.status = 400;
        return { error: orderError ?? decimalError };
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
        // A new lot must hold something; qty 0 is only reachable by PATCH (used up).
        qty: t.Number({ exclusiveMinimum: 0, maximum: DECIMAL_10_2_MAX }),
        acquiredAt: t.Optional(t.String({ maxLength: 64 })),
        expiresAt: t.Optional(t.String({ maxLength: 64 })),
        replaceDays: t.Optional(t.Integer({ minimum: 1, maximum: 36500 })),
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

      const result = await db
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
      if (mysqlAffectedRows(result) === 0) {
        set.status = 404;
        return { error: "Lot not found" };
      }
      return { archived: true };
    },
    { detail: { summary: "Archive (consume/dispose) a lot" } }
  )

  .patch(
    "/:householdId/items/:itemId/lots/:lotId",
    async ({ request, set, params, body }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };
      const empty = rejectEmptyPatch(body, set);
      if (empty) return empty;

      // Validate input before any DB work. "" is an invalid date, not "clear".
      let acquiredAt: Date | undefined;
      let expiresAt: Date | undefined;
      let parsedNextReplaceAt: Date | undefined;
      try {
        acquiredAt = optionalISODate(body.acquiredAt, "acquiredAt");
        expiresAt = optionalISODate(body.expiresAt, "expiresAt");
        parsedNextReplaceAt = optionalISODate(body.nextReplaceAt, "nextReplaceAt");
      } catch (err: any) {
        set.status = 400;
        return { error: err.message };
      }
      const decimalError = decimalFieldsError({ qty: [body.qty, 10, 2] });
      if (decimalError) {
        set.status = 400;
        return { error: decimalError };
      }

      const lotWhere = and(
        eq(inventoryLots.id, params.lotId),
        eq(inventoryLots.itemId, params.itemId),
        eq(inventoryLots.householdId, params.householdId),
        isNull(inventoryLots.archivedAtUTC)
      );
      const existing = await db.query.inventoryLots.findFirst({ where: lotWhere });
      if (!existing) {
        set.status = 404;
        return { error: "Lot not found" };
      }

      // Compare with the stored value when only one of the two dates changes.
      // Only when a date actually changes: the edit form resends both, and a
      // lot saved out of order before this check must still take a qty edit.
      const effectiveAcquiredAt = acquiredAt ?? storedDate(existing.acquiredAt);
      const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
      const datesChanged =
        (acquiredAt !== undefined && day(acquiredAt) !== day(storedDate(existing.acquiredAt))) ||
        (expiresAt !== undefined && day(expiresAt) !== day(storedDate(existing.expiresAt)));
      const orderError = datesChanged
        ? lotDateOrderError(effectiveAcquiredAt, expiresAt ?? storedDate(existing.expiresAt))
        : null;
      if (orderError) {
        set.status = 400;
        return { error: orderError };
      }

      // Recompute the replacement date when its inputs change; otherwise keep
      // an explicit nextReplaceAt from the body (or leave the stored one).
      let nextReplaceAt = parsedNextReplaceAt;
      const effectiveReplaceDays = body.replaceDays ?? existing.replaceDays;
      if (
        (body.replaceDays !== undefined || acquiredAt !== undefined) &&
        effectiveReplaceDays &&
        effectiveAcquiredAt
      ) {
        try {
          nextReplaceAt = assertDateInRange(
            addUTCDays(effectiveAcquiredAt, effectiveReplaceDays),
            "acquiredAt + replaceDays"
          );
        } catch (err: any) {
          set.status = 400;
          return { error: err.message };
        }
      }

      await db
        .update(inventoryLots)
        .set({
          qty: body.qty != null ? String(body.qty) : undefined,
          acquiredAt,
          expiresAt,
          replaceDays: body.replaceDays,
          nextReplaceAt,
          batchRef: body.batchRef,
          notes: body.notes,
        })
        .where(lotWhere);

      return db.query.inventoryLots.findFirst({ where: lotWhere });
    },
    {
      body: t.Partial(
        t.Object({
          // 0 is allowed here: a lot that has been used up but not yet archived.
          qty: t.Number({ minimum: 0, maximum: DECIMAL_10_2_MAX }),
          acquiredAt: t.String({ maxLength: 64 }),
          expiresAt: t.String({ maxLength: 64 }),
          replaceDays: t.Integer({ minimum: 1, maximum: 36500 }),
          nextReplaceAt: t.String({ maxLength: 64 }),
          batchRef: t.String({ maxLength: 255 }),
          notes: t.String({ maxLength: 10000 }),
        })
      ),
      detail: { summary: "Update a lot (batch)" },
    }
  )

  // Expiry summary — lots expiring within N days, for active items that track expiry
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
      const rows = await db
        .select({ lot: inventoryLots })
        .from(inventoryLots)
        .innerJoin(inventoryItems, eq(inventoryLots.itemId, inventoryItems.id))
        .where(
          and(
            eq(inventoryLots.householdId, params.householdId),
            isNull(inventoryLots.archivedAtUTC),
            isNull(inventoryItems.archivedAtUTC),
            eq(inventoryItems.isTrackedByExpiry, true),
            lte(inventoryLots.expiresAt, cutoff),
            gte(inventoryLots.expiresAt, today)
          )
        )
        .limit(DEFAULT_LIST_LIMIT);
      const lots = rows.map((r) => r.lot);
      markTruncated(set, lots.length);
      return lots;
    },
    {
      query: t.Object({ days: t.Optional(t.Number({ minimum: 1, maximum: 3650 })) }),
      detail: { summary: "Get lots expiring within N days" },
    }
  );
