import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PERMISSION_LEVELS } from '@ways/schema';
import { prisma } from '../db';
import { isAdmin, requireUser, type AuthUser } from '../lib/auth';
import { badRequest, notFound } from '../lib/errors';
import { audit } from '../lib/events';
import { atLeast, folderAccess, folderLevels, requireFolder } from '../lib/permissions';
import { parse } from '../lib/validate';
import { assertNameFree, folderPaths, loadFolderPaths, rememberPath } from '../lib/paths';
import { deleteAsset, receiveFile } from './assets';

const reviewMonths = z.number().int().min(0).max(120).nullable();

/** Top-level folders can only be created or moved to by admins; otherwise you must manage the parent. */
async function requireParent(user: AuthUser, parentId: string | null | undefined) {
  if (parentId) await requireFolder(user, parentId, 'manage');
  else if (!isAdmin(user)) throw badRequest('Only admins can create top-level folders');
}

async function assertUser(id: string | null | undefined) {
  if (id && !(await prisma.user.count({ where: { id, disabledAt: null } }))) throw badRequest('Owner not found');
}

export async function folderRoutes(app: FastifyInstance) {
  /**
   * Flat list of folders the user can see, with their effective permission level. Archived folders
   * (and their subfolders) are omitted unless `includeArchived=1`, and then only shown to managers.
   */
  app.get('/folders', async (req) => {
    const user = requireUser(req);
    const includeArchived = (req.query as { includeArchived?: string }).includeArchived === '1';
    const [folders, { levels, archived }] = await Promise.all([
      prisma.folder.findMany({
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        include: { owner: { select: { name: true } }, _count: { select: { ways: true } } },
      }),
      folderAccess(user),
    ]);
    const visible = folders.filter((f) => {
      const level = levels.get(f.id);
      if (!level) return false;
      return !archived.has(f.id) || (includeArchived && atLeast(level, 'manage'));
    });
    const visibleIds = new Set(visible.map((f) => f.id));
    // Re-parent folders whose parent is hidden so the tree stays navigable.
    const byId = new Map(folders.map((f) => [f.id, f]));
    const paths = folderPaths(folders);
    return visible.map((f) => {
      let parentId = f.parentId;
      while (parentId && !visibleIds.has(parentId)) parentId = byId.get(parentId)?.parentId ?? null;
      return {
        id: f.id,
        parentId,
        name: f.name,
        path: paths.get(f.id),
        description: f.description,
        ownerId: f.ownerId,
        ownerName: f.owner?.name ?? null,
        iconUrl: f.iconAssetId ? `/api/v1/assets/${f.iconAssetId}` : null,
        sortOrder: f.sortOrder,
        reviewIntervalMonths: f.reviewIntervalMonths,
        inheritPermissions: f.inheritPermissions,
        archived: archived.has(f.id),
        archivedAt: f.archivedAt,
        wayCount: f._count.ways,
        level: levels.get(f.id),
      };
    });
  });

  app.post('/folders', async (req) => {
    const user = requireUser(req);
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(120),
        parentId: z.string().nullable().optional(),
        description: z.string().max(1000).default(''),
        ownerId: z.string().nullable().optional(),
        reviewIntervalMonths: reviewMonths.optional(),
      }),
      req.body,
    );
    await requireParent(user, body.parentId);
    await assertUser(body.ownerId);
    await assertNameFree(body.parentId ?? null, body.name);
    const last = await prisma.folder.findFirst({ where: { parentId: body.parentId ?? null }, orderBy: { sortOrder: 'desc' }, select: { sortOrder: true } });
    const f = await prisma.folder.create({
      data: {
        name: body.name,
        parentId: body.parentId ?? null,
        description: body.description,
        // The creator owns a new folder unless someone else is named.
        ownerId: body.ownerId === undefined ? user.id : body.ownerId,
        reviewIntervalMonths: body.reviewIntervalMonths ?? null,
        sortOrder: (last?.sortOrder ?? -1) + 1,
      },
    });
    await audit(user.id, 'folder.created', 'folder', f.id, { name: f.name, parentId: f.parentId });
    return f;
  });

  app.patch('/folders/:id', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await requireFolder(user, id, 'manage', { allowArchived: true });
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(120).optional(),
        description: z.string().max(1000).optional(),
        ownerId: z.string().nullable().optional(),
        reviewIntervalMonths: reviewMonths.optional(),
        parentId: z.string().nullable().optional(),
      }),
      req.body,
    );
    if (body.parentId !== undefined) {
      await requireParent(user, body.parentId);
      // Prevent cycles.
      for (let cur: string | null = body.parentId; cur; ) {
        if (cur === id) throw badRequest('A folder cannot be moved inside itself');
        cur = (await prisma.folder.findUnique({ where: { id: cur }, select: { parentId: true } }))?.parentId ?? null;
      }
    }
    await assertUser(body.ownerId);
    const current = (await prisma.folder.findUnique({ where: { id }, select: { name: true, parentId: true } }))!;
    const next = { name: body.name ?? current.name, parentId: body.parentId !== undefined ? body.parentId : current.parentId };
    const moved = next.name !== current.name || next.parentId !== current.parentId;
    if (moved) await assertNameFree(next.parentId, next.name, { folderId: id });
    const oldPath = moved ? (await loadFolderPaths()).get(id)! : '';
    const data: Record<string, unknown> = { ...body };
    if (body.parentId !== undefined) {
      const last = await prisma.folder.findFirst({ where: { parentId: body.parentId, id: { not: id } }, orderBy: { sortOrder: 'desc' }, select: { sortOrder: true } });
      data.sortOrder = (last?.sortOrder ?? -1) + 1;
    }
    const f = await prisma.folder.update({ where: { id }, data });
    if (moved) await rememberPath('folder', id, oldPath, (await loadFolderPaths()).get(id)!);
    await audit(user.id, 'folder.updated', 'folder', id, body);
    return f;
  });

  /** Sets the order of a folder's children (or of the top-level folders when parentId is null). */
  app.post('/folders/reorder', async (req) => {
    const user = requireUser(req);
    const body = parse(z.object({ parentId: z.string().nullable(), orderedIds: z.array(z.string()).min(1) }), req.body);
    await requireParent(user, body.parentId);
    const siblings = await prisma.folder.findMany({ where: { parentId: body.parentId }, select: { id: true } });
    const ids = new Set(siblings.map((s) => s.id));
    if (body.orderedIds.some((i) => !ids.has(i))) throw badRequest('Folders must share the same parent');
    await prisma.$transaction(body.orderedIds.map((fid, i) => prisma.folder.update({ where: { id: fid }, data: { sortOrder: i } })));
    await audit(user.id, 'folder.reordered', 'folder', body.parentId ?? 'root', { orderedIds: body.orderedIds });
    return { ok: true };
  });

  app.post('/folders/:id/archive', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await requireFolder(user, id, 'manage', { allowArchived: true });
    await prisma.folder.update({ where: { id }, data: { archivedAt: new Date() } });
    await audit(user.id, 'folder.archived', 'folder', id);
    return { ok: true };
  });

  app.post('/folders/:id/restore', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await requireFolder(user, id, 'manage', { allowArchived: true });
    await prisma.folder.update({ where: { id }, data: { archivedAt: null } });
    await audit(user.id, 'folder.restored', 'folder', id);
    return { ok: true };
  });

  /** Only empty folders can be deleted (archive is the normal way to retire a folder). */
  app.delete('/folders/:id', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await requireFolder(user, id, 'manage', { allowArchived: true });
    const [children, ways] = await Promise.all([prisma.folder.count({ where: { parentId: id } }), prisma.way.count({ where: { folderId: id } })]);
    if (children || ways) throw badRequest('Only empty folders can be deleted');
    const f = await prisma.folder.delete({ where: { id } });
    if (f.iconAssetId) await deleteAsset(f.iconAssetId);
    await audit(user.id, 'folder.deleted', 'folder', id);
    return { ok: true };
  });

  app.post('/folders/:id/icon', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await requireFolder(user, id, 'manage', { allowArchived: true });
    const asset = await receiveFile(req, null, user.id, true, 'Folder icon');
    const old = await prisma.folder.findUnique({ where: { id }, select: { iconAssetId: true } });
    await prisma.folder.update({ where: { id }, data: { iconAssetId: asset.id } });
    if (old?.iconAssetId) await deleteAsset(old.iconAssetId);
    await audit(user.id, 'folder.icon', 'folder', id);
    return { iconUrl: `/api/v1/assets/${asset.id}` };
  });

  app.delete('/folders/:id/icon', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await requireFolder(user, id, 'manage', { allowArchived: true });
    const old = await prisma.folder.findUnique({ where: { id }, select: { iconAssetId: true } });
    await prisma.folder.update({ where: { id }, data: { iconAssetId: null } });
    if (old?.iconAssetId) await deleteAsset(old.iconAssetId);
    await audit(user.id, 'folder.icon_removed', 'folder', id);
    return { ok: true };
  });

  app.get('/folders/:id/permissions', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await requireFolder(user, id, 'manage', { allowArchived: true });
    const f = await prisma.folder.findUnique({ where: { id }, include: { permissions: true } });
    if (!f) throw notFound();
    return { inheritPermissions: f.inheritPermissions, permissions: f.permissions };
  });

  app.put('/folders/:id/permissions', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await requireFolder(user, id, 'manage', { allowArchived: true });
    const body = parse(
      z.object({
        inheritPermissions: z.boolean(),
        permissions: z.array(
          z.object({
            principalType: z.enum(['user', 'group', 'everyone']),
            principalId: z.string().default(''),
            level: z.enum(PERMISSION_LEVELS),
          }),
        ),
      }),
      req.body,
    );
    // One grant per principal: the highest level wins.
    const rank = { view: 1, edit: 2, manage: 3 } as const;
    const best = new Map<string, (typeof body.permissions)[number]>();
    for (const p of body.permissions) {
      const norm = { ...p, principalId: p.principalType === 'everyone' ? '' : p.principalId };
      const k = `${norm.principalType}:${norm.principalId}`;
      const cur = best.get(k);
      if (!cur || rank[norm.level] > rank[cur.level]) best.set(k, norm);
    }
    const perms = [...best.values()];
    await prisma.$transaction([
      prisma.folderPermission.deleteMany({ where: { folderId: id } }),
      prisma.folderPermission.createMany({ data: perms.map((p) => ({ ...p, folderId: id })) }),
      prisma.folder.update({ where: { id }, data: { inheritPermissions: body.inheritPermissions } }),
    ]);
    await audit(user.id, 'folder.permissions', 'folder', id, body);
    // Warn if you've just removed your own ability to manage it (admins can never be locked out).
    const after = (await folderLevels(user)).get(id) ?? null;
    return atLeast(after, 'manage') ? { ok: true } : { ok: true, warning: 'You no longer manage this folder' };
  });
}
