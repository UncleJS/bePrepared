import { Elysia, t } from "elysia";
import { db } from "../../db/client";
import { moduleCategories } from "../../db/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import { randomUUID } from "crypto";
import { requireAdmin, requireAuth } from "../../lib/routeAuth";
import { mysqlAffectedRows } from "../../lib/listLimits";
import {
  rejectEmptyPatch,
  rejectNulBytes,
  slugSchema,
  existingSlugSchema,
  slugPatchError,
  trimNameFields,
} from "../_shared/validation";

const ReorderItem = t.Object({
  id: t.String(),
  sortOrder: t.Integer({ minimum: 0, maximum: 100000 }),
});

export const moduleCategoriesRoute = new Elysia({
  prefix: "/module-categories",
  tags: ["modules"],
})
  .onTransform(trimNameFields)
  .onBeforeHandle(rejectNulBytes)
  // -----------------------------------------------------------------------
  // GET /module-categories — list all non-archived categories
  // -----------------------------------------------------------------------
  .get(
    "/",
    async ({ request, set }) => {
      const claims = requireAuth(request, set);
      if (!claims) return { error: "Unauthorized" };
      return db
        .select()
        .from(moduleCategories)
        .where(isNull(moduleCategories.archivedAtUTC))
        .orderBy(moduleCategories.sortOrder);
    },
    { detail: { summary: "List all module categories" } }
  )

  // -----------------------------------------------------------------------
  // POST /module-categories — create
  // -----------------------------------------------------------------------
  .post(
    "/",
    async ({ request, set, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      const id = randomUUID();
      await db.insert(moduleCategories).values({ id, ...body });
      return db.query.moduleCategories.findFirst({ where: eq(moduleCategories.id, id) });
    },
    {
      body: t.Object({
        slug: slugSchema(),
        title: t.String({ minLength: 1, maxLength: 255 }),
        sortOrder: t.Optional(t.Integer({ minimum: 0, maximum: 100000 })),
      }),
      detail: { summary: "Create a module category" },
    }
  )

  // -----------------------------------------------------------------------
  // PUT /module-categories/reorder — bulk sort order update
  // -----------------------------------------------------------------------
  .put(
    "/reorder",
    async ({ request, set, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      for (const item of body.items) {
        await db
          .update(moduleCategories)
          .set({ sortOrder: item.sortOrder })
          .where(eq(moduleCategories.id, item.id));
      }
      return { ok: true };
    },
    {
      body: t.Object({ items: t.Array(ReorderItem) }),
      detail: { summary: "Reorder module categories" },
    }
  )

  // -----------------------------------------------------------------------
  // PATCH /module-categories/:id — update
  // -----------------------------------------------------------------------
  .patch(
    "/:id",
    async ({ request, set, params, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };
      const empty = rejectEmptyPatch(body, set);
      if (empty) return empty;

      if (body.slug !== undefined) {
        const current = await db.query.moduleCategories.findFirst({
          where: and(eq(moduleCategories.id, params.id), isNull(moduleCategories.archivedAtUTC)),
        });
        const slugError = slugPatchError(body.slug, current?.slug);
        if (current && slugError) {
          set.status = 400;
          return { error: slugError };
        }
      }

      await db
        .update(moduleCategories)
        .set(body)
        .where(and(eq(moduleCategories.id, params.id), isNull(moduleCategories.archivedAtUTC)));
      const row = await db.query.moduleCategories.findFirst({
        where: and(eq(moduleCategories.id, params.id), isNull(moduleCategories.archivedAtUTC)),
      });
      if (!row) {
        set.status = 404;
        return { error: "Module category not found" };
      }
      return row;
    },
    {
      body: t.Partial(
        t.Object({
          slug: existingSlugSchema(),
          title: t.String({ minLength: 1, maxLength: 255 }),
          sortOrder: t.Integer({ minimum: 0, maximum: 100000 }),
        })
      ),
      detail: { summary: "Update a module category" },
    }
  )

  // -----------------------------------------------------------------------
  // DELETE /module-categories/:id — soft-archive
  // -----------------------------------------------------------------------
  .delete(
    "/:id",
    async ({ request, set, params }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      const result = await db
        .update(moduleCategories)
        .set({ archivedAtUTC: sql`UTC_TIMESTAMP()` })
        .where(and(eq(moduleCategories.id, params.id), isNull(moduleCategories.archivedAtUTC)));
      if (mysqlAffectedRows(result) === 0) {
        set.status = 404;
        return { error: "Module category not found" };
      }
      return { ok: true };
    },
    { detail: { summary: "Archive a module category" } }
  );
