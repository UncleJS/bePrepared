import { Elysia, t } from "elysia";
import { db } from "../../db/client";
import { households, householdPeopleProfiles } from "../../db/schema";
import { eq, isNull, and, ne } from "drizzle-orm";
import { randomUUID } from "crypto";
import { requireAdmin, requireAuth, requireHouseholdScope } from "../../lib/routeAuth";
import { mysqlAffectedRows } from "../../lib/listLimits";
import { rejectEmptyPatch, rejectNulBytes, trimNameFields } from "../_shared/validation";

export const householdsRoute = new Elysia({ prefix: "/households", tags: ["households"] })
  .onTransform(trimNameFields)
  .onBeforeHandle(rejectNulBytes)

  .get(
    "/",
    async ({ request, set }) => {
      const claims = requireAuth(request, set);
      if (!claims) return { error: "Unauthorized" };
      if (claims?.isAdmin) {
        return db.query.households.findMany({ where: isNull(households.archivedAtUTC) });
      }
      return db.query.households.findMany({
        where: and(eq(households.id, claims!.householdId), isNull(households.archivedAtUTC)),
      });
    },
    { detail: { summary: "List all active households" } }
  )

  .post(
    "/",
    async ({ request, set, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      const id = randomUUID();
      await db.insert(households).values({ id, ...body });
      return db.query.households.findFirst({ where: eq(households.id, id) });
    },
    {
      body: t.Object({
        name: t.String({ minLength: 1, maxLength: 255 }),
        targetPeople: t.Optional(t.Integer({ minimum: 1, maximum: 1000 })),
        notes: t.Optional(t.String({ maxLength: 10000 })),
      }),
      detail: { summary: "Create a new household" },
    }
  )

  .get(
    "/:id",
    async ({ request, set, params }) => {
      const claims = await requireHouseholdScope(request, set, params.id);
      if (!claims) return { error: "Forbidden" };

      const row = await db.query.households.findFirst({
        where: and(eq(households.id, params.id), isNull(households.archivedAtUTC)),
      });
      if (!row) {
        set.status = 404;
        return { error: "Household not found" };
      }
      return row;
    },
    { detail: { summary: "Get household by ID" } }
  )

  .patch(
    "/:id",
    async ({ request, set, params, body }) => {
      const claims = await requireHouseholdScope(request, set, params.id);
      if (!claims) return { error: "Forbidden" };
      const empty = rejectEmptyPatch(body, set);
      if (empty) return empty;

      if (body.activeProfileId) {
        const profile = await db.query.householdPeopleProfiles.findFirst({
          where: and(
            eq(householdPeopleProfiles.id, body.activeProfileId),
            eq(householdPeopleProfiles.householdId, params.id),
            isNull(householdPeopleProfiles.archivedAtUTC)
          ),
        });
        if (!profile) {
          set.status = 400;
          return { error: "activeProfileId does not belong to this household" };
        }
      }

      await db
        .update(households)
        .set(body)
        .where(and(eq(households.id, params.id), isNull(households.archivedAtUTC)));
      const row = await db.query.households.findFirst({
        where: and(eq(households.id, params.id), isNull(households.archivedAtUTC)),
      });
      if (!row) {
        set.status = 404;
        return { error: "Household not found" };
      }
      return row;
    },
    {
      body: t.Partial(
        t.Object({
          name: t.String({ minLength: 1, maxLength: 255 }),
          targetPeople: t.Integer({ minimum: 1, maximum: 1000 }),
          activeProfileId: t.String({ minLength: 36, maxLength: 36 }),
          notes: t.String({ maxLength: 10000 }),
        })
      ),
      detail: { summary: "Update household" },
    }
  )

  .delete(
    "/:id",
    async ({ request, set, params }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      const result = await db
        .update(households)
        .set({ archivedAtUTC: new Date() })
        .where(and(eq(households.id, params.id), isNull(households.archivedAtUTC)));
      if (mysqlAffectedRows(result) === 0) {
        set.status = 404;
        return { error: "Household not found" };
      }
      return { archived: true };
    },
    { detail: { summary: "Archive (soft-delete) a household" } }
  )

  // People profiles
  .get(
    "/:id/profiles",
    async ({ request, set, params }) => {
      const claims = await requireHouseholdScope(request, set, params.id);
      if (!claims) return { error: "Forbidden" };

      return db.query.householdPeopleProfiles.findMany({
        where: and(
          eq(householdPeopleProfiles.householdId, params.id),
          isNull(householdPeopleProfiles.archivedAtUTC)
        ),
      });
    },
    { detail: { summary: "List people profiles for a household" } }
  )

  .post(
    "/:id/profiles",
    async ({ request, set, params, body }) => {
      const claims = await requireHouseholdScope(request, set, params.id);
      if (!claims) return { error: "Forbidden" };

      if (body.scenarioBound) {
        const conflict = await db.query.householdPeopleProfiles.findFirst({
          where: and(
            eq(householdPeopleProfiles.householdId, params.id),
            eq(householdPeopleProfiles.scenarioBound, body.scenarioBound),
            isNull(householdPeopleProfiles.archivedAtUTC)
          ),
        });
        if (conflict) {
          set.status = 409;
          return { error: "A profile is already bound to this scenario" };
        }
      }

      const id = randomUUID();
      // One default profile per household: setting isDefault clears it on the others.
      await db.transaction(async (tx) => {
        if (body.isDefault) {
          await tx
            .update(householdPeopleProfiles)
            .set({ isDefault: false })
            .where(
              and(
                eq(householdPeopleProfiles.householdId, params.id),
                eq(householdPeopleProfiles.isDefault, true)
              )
            );
        }
        await tx.insert(householdPeopleProfiles).values({
          id,
          householdId: params.id,
          ...body,
        });
      });
      return db.query.householdPeopleProfiles.findFirst({
        where: eq(householdPeopleProfiles.id, id),
      });
    },
    {
      body: t.Object({
        name: t.String({ minLength: 1, maxLength: 255 }),
        peopleCount: t.Integer({ minimum: 1, maximum: 1000 }),
        isDefault: t.Optional(t.Boolean()),
        scenarioBound: t.Optional(
          t.Union([t.Literal("shelter_in_place"), t.Literal("evacuation")])
        ),
        notes: t.Optional(t.String({ maxLength: 10000 })),
      }),
      detail: { summary: "Create a people profile" },
    }
  )

  .patch(
    "/:id/profiles/:profileId",
    async ({ request, set, params, body }) => {
      const claims = await requireHouseholdScope(request, set, params.id);
      if (!claims) return { error: "Forbidden" };
      const empty = rejectEmptyPatch(body, set);
      if (empty) return empty;

      const profileWhere = and(
        eq(householdPeopleProfiles.id, params.profileId),
        eq(householdPeopleProfiles.householdId, params.id),
        isNull(householdPeopleProfiles.archivedAtUTC)
      );
      const existing = await db.query.householdPeopleProfiles.findFirst({ where: profileWhere });
      if (!existing) {
        set.status = 404;
        return { error: "Profile not found" };
      }

      if (body.scenarioBound) {
        const conflict = await db.query.householdPeopleProfiles.findFirst({
          where: and(
            eq(householdPeopleProfiles.householdId, params.id),
            eq(householdPeopleProfiles.scenarioBound, body.scenarioBound),
            isNull(householdPeopleProfiles.archivedAtUTC),
            ne(householdPeopleProfiles.id, params.profileId)
          ),
        });
        if (conflict) {
          set.status = 409;
          return { error: "A profile is already bound to this scenario" };
        }
      }

      // One default profile per household: setting isDefault clears it on the others.
      await db.transaction(async (tx) => {
        if (body.isDefault) {
          await tx
            .update(householdPeopleProfiles)
            .set({ isDefault: false })
            .where(
              and(
                eq(householdPeopleProfiles.householdId, params.id),
                eq(householdPeopleProfiles.isDefault, true),
                ne(householdPeopleProfiles.id, params.profileId)
              )
            );
        }
        await tx.update(householdPeopleProfiles).set(body).where(profileWhere);
      });
      return db.query.householdPeopleProfiles.findFirst({ where: profileWhere });
    },
    {
      body: t.Partial(
        t.Object({
          name: t.String({ minLength: 1, maxLength: 255 }),
          peopleCount: t.Integer({ minimum: 1, maximum: 1000 }),
          isDefault: t.Boolean(),
          scenarioBound: t.Union([t.Literal("shelter_in_place"), t.Literal("evacuation")]),
          notes: t.String({ maxLength: 10000 }),
        })
      ),
      detail: { summary: "Update a people profile" },
    }
  )

  .delete(
    "/:id/profiles/:profileId",
    async ({ request, set, params }) => {
      const claims = await requireHouseholdScope(request, set, params.id);
      if (!claims) return { error: "Forbidden" };

      const archived = await db.transaction(async (tx) => {
        const result = await tx
          .update(householdPeopleProfiles)
          .set({ archivedAtUTC: new Date() })
          .where(
            and(
              eq(householdPeopleProfiles.id, params.profileId),
              eq(householdPeopleProfiles.householdId, params.id),
              isNull(householdPeopleProfiles.archivedAtUTC)
            )
          );
        if (mysqlAffectedRows(result) === 0) return false;
        await tx
          .update(households)
          .set({ activeProfileId: null })
          .where(
            and(eq(households.id, params.id), eq(households.activeProfileId, params.profileId))
          );
        return true;
      });
      if (!archived) {
        set.status = 404;
        return { error: "Profile not found" };
      }
      return { archived: true };
    },
    { detail: { summary: "Archive a people profile" } }
  );
