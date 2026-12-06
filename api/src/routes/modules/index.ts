import { Elysia, t } from "elysia";
import { db } from "../../db/client";
import { modules, sections, guidanceDocs } from "../../db/schema";
import { eq, isNull, and, inArray } from "drizzle-orm";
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

// ---------------------------------------------------------------------------
// Shared reorder body shape
// ---------------------------------------------------------------------------
const ReorderItem = t.Object({
  id: t.String(),
  sortOrder: t.Integer({ minimum: 0, maximum: 100000 }),
});

export const modulesRoute = new Elysia({ prefix: "/modules", tags: ["modules"] })
  .onTransform(trimNameFields)
  .onBeforeHandle(rejectNulBytes)

  // =========================================================================
  // READ
  // =========================================================================

  .get(
    "/",
    async ({ request, set }) => {
      const claims = requireAuth(request, set);
      if (!claims) return { error: "Unauthorized" };

      const moduleRows = await db
        .select()
        .from(modules)
        .where(isNull(modules.archivedAtUTC))
        .orderBy(modules.sortOrder);

      if (moduleRows.length === 0) return [];

      const moduleIds = moduleRows.map((m) => m.id);

      const sectionRows = await db
        .select()
        .from(sections)
        .where(and(isNull(sections.archivedAtUTC), inArray(sections.moduleId, moduleIds)))
        .orderBy(sections.sortOrder);

      const sectionsByModule = new Map<string, typeof sectionRows>();
      for (const s of sectionRows) {
        const list = sectionsByModule.get(s.moduleId) ?? [];
        list.push(s);
        sectionsByModule.set(s.moduleId, list);
      }

      return moduleRows.map((m) => ({
        ...m,
        sections: sectionsByModule.get(m.id) ?? [],
      }));
    },
    { detail: { summary: "List all modules with sections" } }
  )

  .get(
    "/:slug",
    async ({ request, set, params }) => {
      const claims = requireAuth(request, set);
      if (!claims) return { error: "Unauthorized" };

      const moduleRows = await db
        .select()
        .from(modules)
        .where(and(eq(modules.slug, params.slug), isNull(modules.archivedAtUTC)))
        .limit(1);

      const row = moduleRows[0];
      if (!row) {
        set.status = 404;
        return { error: "Module not found" };
      }

      const sectionRows = await db
        .select()
        .from(sections)
        .where(and(eq(sections.moduleId, row.id), isNull(sections.archivedAtUTC)))
        .orderBy(sections.sortOrder);

      const sectionIds = sectionRows.map((s) => s.id);
      const docRows = sectionIds.length
        ? await db
            .select()
            .from(guidanceDocs)
            .where(
              and(isNull(guidanceDocs.archivedAtUTC), inArray(guidanceDocs.sectionId, sectionIds))
            )
            .orderBy(guidanceDocs.sortOrder)
        : [];

      const docsBySection = new Map<string, typeof docRows>();
      for (const d of docRows) {
        const list = docsBySection.get(d.sectionId) ?? [];
        list.push(d);
        docsBySection.set(d.sectionId, list);
      }

      return {
        ...row,
        sections: sectionRows.map((s) => ({
          ...s,
          guidanceDocs: docsBySection.get(s.id) ?? [],
        })),
      };
    },
    { detail: { summary: "Get a module with all sections and docs by slug" } }
  )

  // =========================================================================
  // MODULES — create / update / archive / reorder
  // =========================================================================

  .post(
    "/",
    async ({ request, set, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      const id = randomUUID();
      await db.insert(modules).values({
        id,
        slug: body.slug,
        title: body.title,
        description: body.description,
        iconName: body.iconName,
        sortOrder: body.sortOrder ?? 0,
        categoryId: body.categoryId,
      });
      return db.query.modules.findFirst({ where: eq(modules.id, id) });
    },
    {
      body: t.Object({
        slug: slugSchema(),
        title: t.String({ minLength: 1, maxLength: 255 }),
        categoryId: t.String({ minLength: 1, maxLength: 36 }),
        description: t.Optional(t.String({ maxLength: 10000 })),
        iconName: t.Optional(t.String({ maxLength: 100 })),
        sortOrder: t.Optional(t.Integer({ minimum: 0, maximum: 100000 })),
      }),
      detail: { summary: "Create a module" },
    }
  )

  .patch(
    "/:moduleId",
    async ({ request, set, params, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };
      const empty = rejectEmptyPatch(body, set);
      if (empty) return empty;

      if (body.slug !== undefined) {
        const current = await db.query.modules.findFirst({
          where: and(eq(modules.id, params.moduleId), isNull(modules.archivedAtUTC)),
        });
        const slugError = slugPatchError(body.slug, current?.slug);
        if (current && slugError) {
          set.status = 400;
          return { error: slugError };
        }
      }

      const updates: Partial<typeof modules.$inferInsert> = {};
      if (body.slug !== undefined) updates.slug = body.slug;
      if (body.title !== undefined) updates.title = body.title;
      if (body.description !== undefined) updates.description = body.description;
      if (body.iconName !== undefined) updates.iconName = body.iconName;
      if (body.sortOrder !== undefined) updates.sortOrder = body.sortOrder;
      if (body.categoryId !== undefined) updates.categoryId = body.categoryId;

      await db
        .update(modules)
        .set(updates)
        .where(and(eq(modules.id, params.moduleId), isNull(modules.archivedAtUTC)));
      const row = await db.query.modules.findFirst({
        where: and(eq(modules.id, params.moduleId), isNull(modules.archivedAtUTC)),
      });
      if (!row) {
        set.status = 404;
        return { error: "Module not found" };
      }
      return row;
    },
    {
      body: t.Partial(
        t.Object({
          slug: existingSlugSchema(),
          title: t.String({ minLength: 1, maxLength: 255 }),
          description: t.String({ maxLength: 10000 }),
          iconName: t.String({ maxLength: 100 }),
          sortOrder: t.Integer({ minimum: 0, maximum: 100000 }),
          categoryId: t.String({ minLength: 1, maxLength: 36 }),
        })
      ),
      detail: { summary: "Update a module" },
    }
  )

  .delete(
    "/:moduleId",
    async ({ request, set, params }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      const existing = await db.query.modules.findFirst({
        where: and(eq(modules.id, params.moduleId), isNull(modules.archivedAtUTC)),
      });
      if (!existing) {
        set.status = 404;
        return { error: "Module not found" };
      }

      const now = new Date();

      // 1. Find all non-archived sections
      const sectionRows = await db
        .select({ id: sections.id })
        .from(sections)
        .where(and(eq(sections.moduleId, params.moduleId), isNull(sections.archivedAtUTC)));

      const sectionIds = sectionRows.map((s) => s.id);

      // 2. Cascade-archive guidance docs
      if (sectionIds.length) {
        await db
          .update(guidanceDocs)
          .set({ archivedAtUTC: now })
          .where(
            and(isNull(guidanceDocs.archivedAtUTC), inArray(guidanceDocs.sectionId, sectionIds))
          );
      }

      // 3. Archive sections
      await db
        .update(sections)
        .set({ archivedAtUTC: now })
        .where(and(eq(sections.moduleId, params.moduleId), isNull(sections.archivedAtUTC)));

      // 4. Archive module
      await db.update(modules).set({ archivedAtUTC: now }).where(eq(modules.id, params.moduleId));

      return { ok: true };
    },
    { detail: { summary: "Archive a module (cascades to sections and docs)" } }
  )

  .put(
    "/reorder",
    async ({ request, set, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      for (const item of body.items) {
        await db.update(modules).set({ sortOrder: item.sortOrder }).where(eq(modules.id, item.id));
      }
      return { ok: true };
    },
    {
      body: t.Object({ items: t.Array(ReorderItem) }),
      detail: { summary: "Reorder modules" },
    }
  )

  // =========================================================================
  // SECTIONS — create / update / archive / reorder
  // =========================================================================

  .post(
    "/:moduleId/sections",
    async ({ request, set, params, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      const id = randomUUID();
      await db.insert(sections).values({ id, moduleId: params.moduleId, ...body });
      return db.query.sections.findFirst({ where: eq(sections.id, id) });
    },
    {
      body: t.Object({
        slug: slugSchema(),
        title: t.String({ minLength: 1, maxLength: 255 }),
        sortOrder: t.Optional(t.Integer({ minimum: 0, maximum: 100000 })),
      }),
      detail: { summary: "Create a section within a module" },
    }
  )

  .patch(
    "/:moduleId/sections/:sectionId",
    async ({ request, set, params, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };
      const empty = rejectEmptyPatch(body, set);
      if (empty) return empty;

      const sectionWhere = and(
        eq(sections.id, params.sectionId),
        eq(sections.moduleId, params.moduleId),
        isNull(sections.archivedAtUTC)
      );
      const existing = await db.query.sections.findFirst({ where: sectionWhere });
      if (!existing) {
        set.status = 404;
        return { error: "Section not found" };
      }

      const slugError = slugPatchError(body.slug, existing.slug);
      if (slugError) {
        set.status = 400;
        return { error: slugError };
      }

      const updates: Partial<typeof sections.$inferInsert> = {};
      if (body.slug !== undefined) updates.slug = body.slug;
      if (body.title !== undefined) updates.title = body.title;
      if (body.sortOrder !== undefined) updates.sortOrder = body.sortOrder;

      await db.update(sections).set(updates).where(sectionWhere);
      return db.query.sections.findFirst({ where: sectionWhere });
    },
    {
      body: t.Partial(
        t.Object({
          slug: existingSlugSchema(),
          title: t.String({ minLength: 1, maxLength: 255 }),
          sortOrder: t.Integer({ minimum: 0, maximum: 100000 }),
        })
      ),
      detail: { summary: "Update a section" },
    }
  )

  .delete(
    "/:moduleId/sections/:sectionId",
    async ({ request, set, params }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      const existing = await db.query.sections.findFirst({
        where: and(
          eq(sections.id, params.sectionId),
          eq(sections.moduleId, params.moduleId),
          isNull(sections.archivedAtUTC)
        ),
      });
      if (!existing) {
        set.status = 404;
        return { error: "Section not found" };
      }

      const now = new Date();

      // Cascade-archive docs first
      await db
        .update(guidanceDocs)
        .set({ archivedAtUTC: now })
        .where(
          and(isNull(guidanceDocs.archivedAtUTC), eq(guidanceDocs.sectionId, params.sectionId))
        );

      // Archive section
      await db
        .update(sections)
        .set({ archivedAtUTC: now })
        .where(eq(sections.id, params.sectionId));

      return { ok: true };
    },
    { detail: { summary: "Archive a section (cascades to guidance docs)" } }
  )

  .put(
    "/:moduleId/sections/reorder",
    async ({ request, set, params, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      for (const item of body.items) {
        await db
          .update(sections)
          .set({ sortOrder: item.sortOrder })
          .where(and(eq(sections.id, item.id), eq(sections.moduleId, params.moduleId)));
      }
      return { ok: true };
    },
    {
      body: t.Object({ items: t.Array(ReorderItem) }),
      detail: { summary: "Reorder sections within a module" },
    }
  )

  // =========================================================================
  // GUIDANCE DOCS — create / update / archive / reorder
  // =========================================================================

  .post(
    "/:moduleId/sections/:sectionId/docs",
    async ({ request, set, params, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      const id = randomUUID();
      await db.insert(guidanceDocs).values({ id, sectionId: params.sectionId, ...body });
      return db.query.guidanceDocs.findFirst({ where: eq(guidanceDocs.id, id) });
    },
    {
      body: t.Object({
        title: t.String({ minLength: 1, maxLength: 255 }),
        body: t.String({ minLength: 1, maxLength: 50000 }),
        sortOrder: t.Optional(t.Integer({ minimum: 0, maximum: 100000 })),
        badgeJson: t.Optional(t.String({ maxLength: 10000 })),
      }),
      detail: { summary: "Create a guidance doc within a section" },
    }
  )

  .patch(
    "/:moduleId/sections/:sectionId/docs/:docId",
    async ({ request, set, params, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };
      const empty = rejectEmptyPatch(body, set);
      if (empty) return empty;

      const docWhere = and(
        eq(guidanceDocs.id, params.docId),
        eq(guidanceDocs.sectionId, params.sectionId),
        isNull(guidanceDocs.archivedAtUTC)
      );
      const existing = await db.query.guidanceDocs.findFirst({ where: docWhere });
      if (!existing) {
        set.status = 404;
        return { error: "Guidance doc not found" };
      }

      const updates: Partial<typeof guidanceDocs.$inferInsert> = {};
      if (body.title !== undefined) updates.title = body.title;
      if (body.body !== undefined) updates.body = body.body;
      if (body.sortOrder !== undefined) updates.sortOrder = body.sortOrder;
      if (body.badgeJson !== undefined) updates.badgeJson = body.badgeJson;

      await db.update(guidanceDocs).set(updates).where(docWhere);
      return db.query.guidanceDocs.findFirst({ where: docWhere });
    },
    {
      body: t.Partial(
        t.Object({
          title: t.String({ minLength: 1, maxLength: 255 }),
          body: t.String({ minLength: 1, maxLength: 50000 }),
          sortOrder: t.Integer({ minimum: 0, maximum: 100000 }),
          badgeJson: t.String({ maxLength: 10000 }),
        })
      ),
      detail: { summary: "Update a guidance doc" },
    }
  )

  .delete(
    "/:moduleId/sections/:sectionId/docs/:docId",
    async ({ request, set, params }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      const result = await db
        .update(guidanceDocs)
        .set({ archivedAtUTC: new Date() })
        .where(
          and(
            eq(guidanceDocs.id, params.docId),
            eq(guidanceDocs.sectionId, params.sectionId),
            isNull(guidanceDocs.archivedAtUTC)
          )
        );
      if (mysqlAffectedRows(result) === 0) {
        set.status = 404;
        return { error: "Guidance doc not found" };
      }
      return { ok: true };
    },
    { detail: { summary: "Archive a guidance doc" } }
  )

  .put(
    "/:moduleId/sections/:sectionId/docs/reorder",
    async ({ request, set, params, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      for (const item of body.items) {
        await db
          .update(guidanceDocs)
          .set({ sortOrder: item.sortOrder })
          .where(and(eq(guidanceDocs.id, item.id), eq(guidanceDocs.sectionId, params.sectionId)));
      }
      return { ok: true };
    },
    {
      body: t.Object({ items: t.Array(ReorderItem) }),
      detail: { summary: "Reorder guidance docs within a section" },
    }
  );
