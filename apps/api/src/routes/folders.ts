import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PERMISSION_LEVELS } from '@ways/schema';
import { prisma } from '../db';
import { requireAuthor, requireUser } from '../lib/auth';
import { badRequest, notFound } from '../lib/errors';
import { audit } from '../lib/events';
import { atLeast, folderLevels, requireFolder } from '../lib/permissions';
import { parse } from '../lib/validate';

export async function folderRoutes(app: FastifyInstance) {
  /** Flat list of folders the user can see, with their effective permission level. */
  app.get('/folders', async (req) => {
    const user = requireUser(req);
    const [folders, levels] = await Promise.all([
      prisma.folder.findMany({ orderBy: { name: 'asc' }, select: { id: true, parentId: true, name: true, inheritPermissions: true } }),
      folderLevels(user),
    ]);
    const visible = folders.filter((f) => levels.get(f.id));
    const visibleIds = new Set(visible.map((f) => f.id));
    // Re-parent folders whose parent is hidden so the tree stays navigable.
    const byId = new Map(folders.map((f) => [f.id, f]));
    return visible.map((f) => {
      let parentId = f.parentId;
      while (parentId && !visibleIds.has(parentId)) parentId = byId.get(parentId)?.parentId ?? null;
      return { ...f, parentId, level: levels.get(f.id) };
    });
  });

  app.post('/folders', async (req) => {
    const user = requireAuthor(req);
    const body = parse(z.object({ name: z.string().trim().min(1).max(120), parentId: z.string().nullable().optional() }), req.body);
    if (body.parentId) await requireFolder(user, body.parentId, 'manage');
    else if (!user.roles.includes('admin')) throw badRequest('Only admins can create top-level folders');
    const f = await prisma.folder.create({ data: { name: body.name, parentId: body.parentId ?? null } });
    await audit(user.id, 'folder.created', 'folder', f.id, { name: f.name });
    return f;
  });

  app.patch('/folders/:id', async (req) => {
    const user = requireAuthor(req);
    const { id } = req.params as { id: string };
    await requireFolder(user, id, 'manage');
    const body = parse(z.object({ name: z.string().trim().min(1).max(120).optional(), parentId: z.string().nullable().optional() }), req.body);
    if (body.parentId !== undefined) {
      if (body.parentId) {
        await requireFolder(user, body.parentId, 'manage');
        // Prevent cycles
        let cur: string | null = body.parentId;
        while (cur) {
          if (cur === id) throw badRequest('A folder cannot be moved inside itself');
          cur = (await prisma.folder.findUnique({ where: { id: cur }, select: { parentId: true } }))?.parentId ?? null;
        }
      } else if (!user.roles.includes('admin')) throw badRequest('Only admins can create top-level folders');
    }
    const f = await prisma.folder.update({ where: { id }, data: { name: body.name, parentId: body.parentId } });
    await audit(user.id, 'folder.updated', 'folder', id, body);
    return f;
  });

  app.delete('/folders/:id', async (req) => {
    const user = requireAuthor(req);
    const { id } = req.params as { id: string };
    await requireFolder(user, id, 'manage');
    const [children, ways] = await Promise.all([prisma.folder.count({ where: { parentId: id } }), prisma.way.count({ where: { folderId: id } })]);
    if (children || ways) throw badRequest('Only empty folders can be deleted');
    await prisma.folder.delete({ where: { id } });
    await audit(user.id, 'folder.deleted', 'folder', id);
    return { ok: true };
  });

  app.get('/folders/:id/permissions', async (req) => {
    const user = requireAuthor(req);
    const { id } = req.params as { id: string };
    await requireFolder(user, id, 'manage');
    const f = await prisma.folder.findUnique({ where: { id }, include: { permissions: true } });
    if (!f) throw notFound();
    return { inheritPermissions: f.inheritPermissions, permissions: f.permissions };
  });

  app.put('/folders/:id/permissions', async (req) => {
    const user = requireAuthor(req);
    const { id } = req.params as { id: string };
    await requireFolder(user, id, 'manage');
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
    const seen = new Set<string>();
    const perms = body.permissions
      .map((p) => ({ ...p, principalId: p.principalType === 'everyone' ? '' : p.principalId }))
      .filter((p) => {
        const k = `${p.principalType}:${p.principalId}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    await prisma.$transaction([
      prisma.folderPermission.deleteMany({ where: { folderId: id } }),
      prisma.folderPermission.createMany({ data: perms.map((p) => ({ ...p, folderId: id })) }),
      prisma.folder.update({ where: { id }, data: { inheritPermissions: body.inheritPermissions } }),
    ]);
    // Guard against locking yourself out (admins can never be locked out).
    const after = (await folderLevels(user)).get(id) ?? null;
    if (!atLeast(after, 'manage')) {
      await audit(user.id, 'folder.permissions', 'folder', id, body);
      return { ok: true, warning: 'You no longer manage this folder' };
    }
    await audit(user.id, 'folder.permissions', 'folder', id, body);
    return { ok: true };
  });
}
