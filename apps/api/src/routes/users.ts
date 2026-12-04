import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ROLES } from '@ways/schema';
import { prisma } from '../db';
import { hashPassword, isAuthor, requireAdmin, requireUser, validatePasswordStrength } from '../lib/auth';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { audit, sendMail } from '../lib/events';
import { folderLevels } from '../lib/permissions';
import { parse } from '../lib/validate';
import { createResetLink } from './auth';

const userOut = { id: true, email: true, name: true, roles: true, createdAt: true, disabledAt: true, groups: { select: { groupId: true } } } as const;

async function assertAdminRemains(excludingUserId: string) {
  const admins = await prisma.user.count({ where: { roles: { has: 'admin' }, disabledAt: null, NOT: { id: excludingUserId } } });
  if (admins === 0) throw badRequest('There must be at least one active admin');
}

export async function userRoutes(app: FastifyInstance) {
  app.get('/users', async (req) => {
    requireAdmin(req);
    const users = await prisma.user.findMany({ select: userOut, orderBy: { name: 'asc' } });
    return users.map((u) => ({ ...u, groupIds: u.groups.map((g) => g.groupId), groups: undefined }));
  });

  /** Minimal directory for permission pickers. */
  app.get('/users/directory', async (req) => {
    const user = requireUser(req);
    // Needed by anyone who can author or administer folders (owner/permission pickers).
    if (!isAuthor(user)) {
      const levels = await folderLevels(user);
      if (![...levels.values()].some((l) => l === 'edit' || l === 'manage')) throw forbidden();
    }
    const [users, groups] = await Promise.all([
      prisma.user.findMany({ where: { disabledAt: null }, select: { id: true, name: true, email: true }, orderBy: { name: 'asc' } }),
      prisma.userGroup.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);
    return { users, groups };
  });

  app.post('/users', async (req) => {
    const admin = requireAdmin(req);
    const body = parse(
      z.object({
        email: z.string().trim().toLowerCase().email(),
        name: z.string().trim().min(1),
        roles: z.array(z.enum(ROLES)).min(1),
        password: z.string().optional(),
      }),
      req.body,
    );
    if (await prisma.user.findUnique({ where: { email: body.email } })) throw badRequest('A user with that email already exists');
    if (body.password) {
      const weak = validatePasswordStrength(body.password);
      if (weak) throw badRequest(weak);
    }
    const user = await prisma.user.create({
      data: { email: body.email, name: body.name, roles: body.roles, passwordHash: await hashPassword(body.password || crypto.randomUUID()) },
      select: userOut,
    });
    let inviteUrl: string | undefined;
    if (!body.password) {
      inviteUrl = await createResetLink(user.id, 7 * 24 * 60);
      await sendMail(user.email, 'You have been invited to Ways', `Set your password to get started (link valid for 7 days):\n${inviteUrl}`);
    }
    await audit(admin.id, 'user.created', 'user', user.id, { roles: body.roles });
    return { user, inviteUrl };
  });

  app.patch('/users/:id', async (req) => {
    const admin = requireAdmin(req);
    const { id } = req.params as { id: string };
    const body = parse(
      z.object({
        name: z.string().trim().min(1).optional(),
        roles: z.array(z.enum(ROLES)).min(1).optional(),
        disabled: z.boolean().optional(),
        password: z.string().optional(),
      }),
      req.body,
    );
    const existing = await prisma.user.findUnique({ where: { id } });
    if (!existing) throw notFound();
    if ((body.roles && !body.roles.includes('admin')) || body.disabled) {
      if (existing.roles.includes('admin')) await assertAdminRemains(id);
    }
    const data: Record<string, unknown> = {};
    if (body.name) data.name = body.name;
    if (body.roles) data.roles = body.roles;
    if (body.disabled !== undefined) data.disabledAt = body.disabled ? new Date() : null;
    if (body.password) {
      const weak = validatePasswordStrength(body.password);
      if (weak) throw badRequest(weak);
      data.passwordHash = await hashPassword(body.password);
    }
    const user = await prisma.user.update({ where: { id }, data, select: userOut });
    if (body.disabled || body.password) await prisma.session.deleteMany({ where: { userId: id } });
    await audit(admin.id, 'user.updated', 'user', id, { ...body, password: body.password ? '***' : undefined });
    return user;
  });

  app.post('/users/:id/invite', async (req) => {
    requireAdmin(req);
    const { id } = req.params as { id: string };
    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) throw notFound();
    const inviteUrl = await createResetLink(user.id, 7 * 24 * 60);
    await sendMail(user.email, 'Set your Ways password', `Set your password (link valid for 7 days):\n${inviteUrl}`);
    return { inviteUrl };
  });

  app.get('/groups', async (req) => {
    requireAdmin(req);
    const groups = await prisma.userGroup.findMany({ include: { members: { select: { userId: true } } }, orderBy: { name: 'asc' } });
    return groups.map((g) => ({ id: g.id, name: g.name, memberIds: g.members.map((m) => m.userId) }));
  });

  const groupBody = z.object({ name: z.string().trim().min(1), memberIds: z.array(z.string()).default([]) });

  app.post('/groups', async (req) => {
    const admin = requireAdmin(req);
    const body = parse(groupBody, req.body);
    const g = await prisma.userGroup.create({ data: { name: body.name, members: { create: body.memberIds.map((userId) => ({ userId })) } } });
    await audit(admin.id, 'group.created', 'group', g.id);
    return { id: g.id };
  });

  app.put('/groups/:id', async (req) => {
    const admin = requireAdmin(req);
    const { id } = req.params as { id: string };
    const body = parse(groupBody, req.body);
    await prisma.$transaction([
      prisma.userGroupMember.deleteMany({ where: { groupId: id } }),
      prisma.userGroup.update({ where: { id }, data: { name: body.name, members: { create: body.memberIds.map((userId) => ({ userId })) } } }),
    ]);
    await audit(admin.id, 'group.updated', 'group', id);
    return { ok: true };
  });

  app.delete('/groups/:id', async (req) => {
    const admin = requireAdmin(req);
    const { id } = req.params as { id: string };
    await prisma.folderPermission.deleteMany({ where: { principalType: 'group', principalId: id } });
    await prisma.userGroup.delete({ where: { id } });
    await audit(admin.id, 'group.deleted', 'group', id);
    return { ok: true };
  });

  app.get('/audit', async (req) => {
    requireAdmin(req);
    const q = req.query as { entityType?: string; entityId?: string; take?: string };
    return prisma.auditLog.findMany({
      where: { entityType: q.entityType || undefined, entityId: q.entityId || undefined },
      orderBy: { at: 'desc' },
      take: Math.min(Number(q.take) || 200, 1000),
    });
  });
}
