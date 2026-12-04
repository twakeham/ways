import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../db';
import { env } from '../env';
import {
  createSession,
  destroySession,
  hashPassword,
  isAdmin,
  isAuthor,
  randomToken,
  requireUser,
  sha256,
  validatePasswordStrength,
  verifyPassword,
} from '../lib/auth';
import { badRequest, conflict, unauthorized } from '../lib/errors';
import { audit, sendMail } from '../lib/events';
import { atLeast, folderAccess } from '../lib/permissions';
import { parse } from '../lib/validate';

const email = z.string().trim().toLowerCase().email();

export async function authRoutes(app: FastifyInstance) {
  app.get('/setup/status', async () => ({ needsSetup: (await prisma.user.count()) === 0 }));

  app.post('/setup', async (req, reply) => {
    const body = parse(z.object({ name: z.string().trim().min(1), email, password: z.string(), appName: z.string().trim().optional() }), req.body);
    const weak = validatePasswordStrength(body.password);
    if (weak) throw badRequest(weak);
    const user = await prisma.$transaction(async (tx) => {
      if ((await tx.user.count()) > 0) throw conflict('Setup has already been completed');
      const u = await tx.user.create({
        data: { name: body.name, email: body.email, passwordHash: await hashPassword(body.password), roles: ['admin', 'author', 'approver'] },
      });
      await tx.settings.upsert({ where: { id: 1 }, create: { id: 1, appName: body.appName || 'Ways' }, update: { appName: body.appName || 'Ways' } });
      if ((await tx.folder.count()) === 0) await tx.folder.create({ data: { name: 'General' } });
      return u;
    });
    await audit(user.id, 'setup.completed', 'user', user.id);
    await createSession(reply, user.id);
    return { ok: true };
  });

  app.post(
    '/auth/login',
    { config: { rateLimit: { max: env.loginRateLimit, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const body = parse(z.object({ email, password: z.string() }), req.body);
      const user = await prisma.user.findUnique({ where: { email: body.email } });
      if (!user || user.disabledAt || !(await verifyPassword(user.passwordHash, body.password))) throw unauthorized('Incorrect email or password');
      await createSession(reply, user.id);
      await audit(user.id, 'auth.login', 'user', user.id);
      return { ok: true };
    },
  );

  app.post('/auth/logout', async (req, reply) => {
    await destroySession(req, reply);
    return { ok: true };
  });

  app.get('/auth/me', async (req) => {
    if (!req.user) return { user: null };
    // Editing and folder administration come from folder permissions as well as roles.
    const { levels, archived } = await folderAccess(req.user);
    const usable = [...levels].filter(([id]) => !archived.has(id)).map(([, l]) => l);
    return {
      user: {
        ...req.user,
        canAuthor: isAuthor(req.user) || usable.some((l) => atLeast(l, 'edit')),
        canManageFolders: isAdmin(req.user) || [...levels.values()].some((l) => atLeast(l, 'manage')),
      },
    };
  });

  app.patch('/auth/me', async (req) => {
    const u = requireUser(req);
    const body = parse(
      z.object({
        name: z.string().trim().min(1).optional(),
        theme: z.enum(['system', 'light', 'dark']).optional(),
        currentPassword: z.string().optional(),
        newPassword: z.string().optional(),
      }),
      req.body,
    );
    const data: { name?: string; theme?: string; passwordHash?: string } = {};
    if (body.name) data.name = body.name;
    if (body.theme) data.theme = body.theme;
    if (body.newPassword) {
      const user = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
      if (!(await verifyPassword(user.passwordHash, body.currentPassword ?? ''))) throw badRequest('Current password is incorrect');
      const weak = validatePasswordStrength(body.newPassword);
      if (weak) throw badRequest(weak);
      data.passwordHash = await hashPassword(body.newPassword);
      await prisma.session.deleteMany({ where: { userId: u.id, NOT: { id: req.sessionId! } } });
    }
    await prisma.user.update({ where: { id: u.id }, data });
    return { ok: true };
  });

  app.post(
    '/auth/password-reset',
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (req) => {
      const body = parse(z.object({ email }), req.body);
      const user = await prisma.user.findUnique({ where: { email: body.email } });
      if (user && !user.disabledAt) {
        const url = await createResetLink(user.id, 60);
        await sendMail(user.email, 'Reset your Ways password', `Use this link to reset your password (valid for 1 hour):\n${url}`);
      }
      return { ok: true };
    },
  );

  app.post('/auth/password-reset/confirm', async (req, reply) => {
    const body = parse(z.object({ token: z.string().min(10), password: z.string() }), req.body);
    const weak = validatePasswordStrength(body.password);
    if (weak) throw badRequest(weak);
    const t = await prisma.passwordResetToken.findUnique({ where: { id: sha256(body.token) } });
    if (!t || t.usedAt || t.expiresAt < new Date()) throw badRequest('This link is invalid or has expired');
    await prisma.$transaction([
      prisma.user.update({ where: { id: t.userId }, data: { passwordHash: await hashPassword(body.password) } }),
      prisma.passwordResetToken.update({ where: { id: t.id }, data: { usedAt: new Date() } }),
      prisma.session.deleteMany({ where: { userId: t.userId } }),
    ]);
    await audit(t.userId, 'auth.password_reset', 'user', t.userId);
    await createSession(reply, t.userId);
    return { ok: true };
  });
}

export async function createResetLink(userId: string, minutes: number): Promise<string> {
  const token = randomToken();
  await prisma.passwordResetToken.create({ data: { id: sha256(token), userId, expiresAt: new Date(Date.now() + minutes * 60_000) } });
  return `${env.appUrl}/reset-password?token=${token}`;
}
