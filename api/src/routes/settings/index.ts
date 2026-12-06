import { Elysia, t } from "elysia";
import { db } from "../../db/client";
import { policyDefaults, householdPolicies, scenarioPolicies, auditLog } from "../../db/schema";
import { eq, and, isNull, desc } from "drizzle-orm";
import { randomUUID } from "crypto";
import { requireAuth, requireHouseholdScope } from "../../lib/routeAuth";
import { DEFAULT_LIST_LIMIT, markTruncated } from "../../lib/listLimits";
import {
  DECIMAL_10_4_MAX,
  decimalFieldsError,
  rejectNulBytes,
  trimNameFields,
} from "../_shared/validation";

const scenarioParamSchema = t.Union([t.Literal("shelter_in_place"), t.Literal("evacuation")]);

// value_decimal is DECIMAL(10,4) and value_int is INT in every policy table.
const policyValueBody = t.Object({
  unit: t.String({ minLength: 1, maxLength: 50 }),
  valueDecimal: t.Optional(t.Number({ minimum: 0, maximum: DECIMAL_10_4_MAX })),
  valueInt: t.Optional(t.Integer({ minimum: 0, maximum: 1000000000 })),
});

/**
 * Overrides may only exist for keys that have a system default; anything else
 * (typos, injection probes) is a 404. Returns the error body, or null when the
 * key is known. Also rejects valueDecimal with more than 4 decimal places.
 */
async function policyInputError(
  key: string,
  valueDecimal: number | undefined,
  set: { status?: number | string }
): Promise<{ error: string } | null> {
  const known = await db.query.policyDefaults.findFirst({ where: eq(policyDefaults.key, key) });
  if (!known) {
    set.status = 404;
    return { error: "Unknown policy key" };
  }
  const decimalError = decimalFieldsError({ valueDecimal: [valueDecimal, 10, 4] });
  if (decimalError) {
    set.status = 400;
    return { error: decimalError };
  }
  return null;
}

export const settingsRoute = new Elysia({ prefix: "/settings", tags: ["settings"] })
  .onTransform(trimNameFields)
  .onBeforeHandle(rejectNulBytes)

  // System defaults (read-only for UI, writable for admin)
  .get(
    "/defaults",
    async ({ request, set }) => {
      const claims = requireAuth(request, set);
      if (!claims) return { error: "Unauthorized" };

      return db.query.policyDefaults.findMany();
    },
    { detail: { summary: "Get all system policy defaults" } }
  )

  // Household global policy overrides
  .get(
    "/:householdId/policies",
    async ({ request, set, params }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      return db.query.householdPolicies.findMany({
        where: and(
          eq(householdPolicies.householdId, params.householdId),
          isNull(householdPolicies.archivedAtUTC)
        ),
      });
    },
    { detail: { summary: "Get household global policy overrides" } }
  )

  .put(
    "/:householdId/policies/:key",
    async ({ request, set, params, body }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };
      const inputError = await policyInputError(params.key, body.valueDecimal, set);
      if (inputError) return inputError;

      const id = await db.transaction(async (tx) => {
        const existingRows = await tx
          .select()
          .from(householdPolicies)
          .where(
            and(
              eq(householdPolicies.householdId, params.householdId),
              eq(householdPolicies.key, params.key),
              isNull(householdPolicies.archivedAtUTC)
            )
          )
          .limit(1);
        const existing = existingRows[0];

        if (existing) {
          await tx
            .update(householdPolicies)
            .set({ archivedAtUTC: new Date() })
            .where(eq(householdPolicies.id, existing.id));

          await tx.insert(auditLog).values({
            id: randomUUID(),
            householdId: params.householdId,
            entity: "household_policies",
            entityId: existing.id,
            action: "update",
            changedBy: claims.sub,
            oldValue: String(existing.valueDecimal ?? existing.valueInt),
            newValue: String(body.valueDecimal ?? body.valueInt),
          });
        }

        const nextId = randomUUID();
        await tx.insert(householdPolicies).values({
          id: nextId,
          householdId: params.householdId,
          key: params.key,
          unit: body.unit,
          valueDecimal: body.valueDecimal?.toString(),
          valueInt: body.valueInt,
        });
        return nextId;
      });

      return db.query.householdPolicies.findFirst({ where: eq(householdPolicies.id, id) });
    },
    {
      params: t.Object({
        householdId: t.String({ minLength: 1, maxLength: 36 }),
        key: t.String({ minLength: 1, maxLength: 100 }),
      }),
      body: policyValueBody,
      detail: { summary: "Upsert a household-level policy override (archived-trail)" },
    }
  )

  .delete(
    "/:householdId/policies/:key",
    async ({ request, set, params }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };
      const inputError = await policyInputError(params.key, undefined, set);
      if (inputError) return inputError;

      // Resetting a known key with no active override is a no-op, still 200.
      await db
        .update(householdPolicies)
        .set({ archivedAtUTC: new Date() })
        .where(
          and(
            eq(householdPolicies.householdId, params.householdId),
            eq(householdPolicies.key, params.key),
            isNull(householdPolicies.archivedAtUTC)
          )
        );
      return { reset: true };
    },
    {
      params: t.Object({
        householdId: t.String({ minLength: 1, maxLength: 36 }),
        key: t.String({ minLength: 1, maxLength: 100 }),
      }),
      detail: { summary: "Reset a household policy override (revert to default)" },
    }
  )

  // Scenario-specific overrides
  .get(
    "/:householdId/scenario/:scenario",
    async ({ request, set, params }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      return db.query.scenarioPolicies.findMany({
        where: and(
          eq(scenarioPolicies.householdId, params.householdId),
          eq(scenarioPolicies.scenario, params.scenario),
          isNull(scenarioPolicies.archivedAtUTC)
        ),
      });
    },
    {
      params: t.Object({
        householdId: t.String({ minLength: 1, maxLength: 64 }),
        scenario: scenarioParamSchema,
      }),
      detail: { summary: "Get scenario-specific policy overrides" },
    }
  )

  .put(
    "/:householdId/scenario/:scenario/:key",
    async ({ request, set, params, body }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };
      const inputError = await policyInputError(params.key, body.valueDecimal, set);
      if (inputError) return inputError;

      const id = await db.transaction(async (tx) => {
        const existingRows = await tx
          .select()
          .from(scenarioPolicies)
          .where(
            and(
              eq(scenarioPolicies.householdId, params.householdId),
              eq(scenarioPolicies.scenario, params.scenario),
              eq(scenarioPolicies.key, params.key),
              isNull(scenarioPolicies.archivedAtUTC)
            )
          )
          .limit(1);
        const existing = existingRows[0];

        if (existing) {
          await tx
            .update(scenarioPolicies)
            .set({ archivedAtUTC: new Date() })
            .where(eq(scenarioPolicies.id, existing.id));
        }

        const nextId = randomUUID();
        await tx.insert(scenarioPolicies).values({
          id: nextId,
          householdId: params.householdId,
          scenario: params.scenario,
          key: params.key,
          unit: body.unit,
          valueDecimal: body.valueDecimal?.toString(),
          valueInt: body.valueInt,
        });
        return nextId;
      });

      return db.query.scenarioPolicies.findFirst({ where: eq(scenarioPolicies.id, id) });
    },
    {
      body: policyValueBody,
      params: t.Object({
        householdId: t.String({ minLength: 1, maxLength: 64 }),
        scenario: scenarioParamSchema,
        key: t.String({ minLength: 1, maxLength: 100 }),
      }),
      detail: { summary: "Upsert a scenario-specific policy override" },
    }
  )

  .delete(
    "/:householdId/scenario/:scenario/:key",
    async ({ request, set, params }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };
      const inputError = await policyInputError(params.key, undefined, set);
      if (inputError) return inputError;

      // Resetting a known key with no active override is a no-op, still 200.
      await db
        .update(scenarioPolicies)
        .set({ archivedAtUTC: new Date() })
        .where(
          and(
            eq(scenarioPolicies.householdId, params.householdId),
            eq(scenarioPolicies.scenario, params.scenario),
            eq(scenarioPolicies.key, params.key),
            isNull(scenarioPolicies.archivedAtUTC)
          )
        );
      return { reset: true };
    },
    {
      params: t.Object({
        householdId: t.String({ minLength: 1, maxLength: 64 }),
        scenario: scenarioParamSchema,
        key: t.String({ minLength: 1, maxLength: 100 }),
      }),
      detail: {
        summary: "Reset a scenario-specific policy override (revert to household/default)",
      },
    }
  )

  // Audit log
  .get(
    "/:householdId/audit",
    async ({ request, set, params }) => {
      const claims = await requireHouseholdScope(request, set, params.householdId);
      if (!claims) return { error: "Forbidden" };

      const rows = await db.query.auditLog.findMany({
        where: eq(auditLog.householdId, params.householdId),
        orderBy: desc(auditLog.createdAtUTC),
        limit: DEFAULT_LIST_LIMIT,
      });
      markTruncated(set, rows.length);
      return rows;
    },
    { detail: { summary: "Get policy change audit log for a household" } }
  );
