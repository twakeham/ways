import { hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Role } from '@ways/schema';
import { prisma } from '../db';
import { env } from '../env';
import { forbidden, unauthorized } from './errors';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  roles: Role[];
  groupIds: string[];
  theme: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null;
    sessionId: string | null;
  }
}

export const SESSION_COOKIE = 'ways_sid';
export const CSRF_COOKIE = 'ways_csrf';
const SESSION_DAYS = 30;

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

export const hashPassword = (pw: string) => hash(pw);
export async function verifyPassword(hashStr: string, pw: string) {
  try {
    return await verify(hashStr, pw);
  } catch {
    return false;
  }
}

export function validatePasswordStrength(pw: string): string | null {
  if (pw.length < 10) return 'Password must be at least 10 characters';
  return null;
}

const cookieOpts = { path: '/', sameSite: 'lax' as const, secure: env.isProd, maxAge: SESSION_DAYS * 86400 };

export async function createSession(reply: FastifyReply, userId: string) {
  const token = randomToken();
  const csrf = randomToken(18);
  await prisma.session.create({
    data: { id: sha256(token), userId, csrf, expiresAt: new Date(Date.now() + SESSION_DAYS * 86400_000) },
  });
  reply.setCookie(SESSION_COOKIE, token, { ...cookieOpts, httpOnly: true });
  reply.setCookie(CSRF_COOKIE, csrf, { ...cookieOpts, httpOnly: false });
}

export async function destroySession(req: FastifyRequest, reply: FastifyReply) {
  if (req.sessionId) await prisma.session.deleteMany({ where: { id: req.sessionId } });
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
  reply.clearCookie(CSRF_COOKIE, { path: '/' });
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function registerAuth(app: FastifyInstance) {
  app.decorateRequest('user', null);
  app.decorateRequest('sessionId', null);
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return;
    const id = sha256(token);
    const session = await prisma.session.findUnique({
      where: { id },
      include: { user: { include: { groups: true } } },
    });
    if (!session || session.expiresAt < new Date() || session.user.disabledAt) return;
    if (!SAFE_METHODS.has(req.method)) {
      const header = req.headers['x-csrf-token'];
      if (typeof header !== 'string' || !safeEqual(header, session.csrf)) throw forbidden('Invalid CSRF token — please reload the page');
    }
    req.sessionId = id;
    const u = session.user;
    req.user = { id: u.id, email: u.email, name: u.name, roles: u.roles as Role[], groupIds: u.groups.map((g) => g.groupId), theme: u.theme };
  });
}

export function requireUser(req: FastifyRequest): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

export const isAdmin = (u: AuthUser) => u.roles.includes('admin');
export const isAuthor = (u: AuthUser) => isAdmin(u) || u.roles.includes('author');
export const isApprover = (u: AuthUser) => isAdmin(u) || u.roles.includes('approver');

export function requireAdmin(req: FastifyRequest): AuthUser {
  const u = requireUser(req);
  if (!isAdmin(u)) throw forbidden();
  return u;
}

export function requireAuthor(req: FastifyRequest): AuthUser {
  const u = requireUser(req);
  if (!isAuthor(u)) throw forbidden();
  return u;
}

export function requireApprover(req: FastifyRequest): AuthUser {
  const u = requireUser(req);
  if (!isApprover(u)) throw forbidden();
  return u;
}
