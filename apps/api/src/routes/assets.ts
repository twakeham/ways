import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { FlowGraph } from '@ways/schema';
import { graphAssetIds } from '@ways/engine';
import { prisma } from '../db';
import { env } from '../env';
import { requireAdmin, requireUser } from '../lib/auth';
import { badRequest, notFound } from '../lib/errors';
import { audit } from '../lib/events';
import { atLeast, loadWay } from '../lib/permissions';
import { storage } from '../lib/storage';
import { parse } from '../lib/validate';

const INLINE_TYPES = /^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm)|application\/pdf)$/;

const assetOut = (a: { id: string; filename: string; mimeType: string; size: number }) => ({
  id: a.id,
  filename: a.filename,
  mimeType: a.mimeType,
  size: a.size,
  url: `/api/v1/assets/${a.id}`,
});

export async function receiveFile(req: any, wayId: string | null, userId: string, imagesOnly = false, what = 'Logo') {
  const file = await req.file({ limits: { fileSize: env.maxUploadBytes } });
  if (!file) throw badRequest('No file uploaded');
  const mimeType: string = file.mimetype || 'application/octet-stream';
  if (imagesOnly && !/^image\/(png|jpeg|gif|webp)$/.test(mimeType)) throw badRequest(`${what} must be a PNG, JPEG, GIF or WebP image`);
  const filename = String(file.filename || 'file').replace(/[\\/\r\n"]/g, '_').slice(0, 200);
  const key = `${wayId ?? '_system'}/${crypto.randomUUID()}`;
  const buf: Buffer = await file.toBuffer();
  if (file.file.truncated) throw badRequest(`File is larger than ${env.maxUploadBytes / 1024 / 1024} MB`);
  await storage.put(key, buf, mimeType);
  return prisma.asset.create({ data: { wayId, key, filename, mimeType, size: buf.length, uploadedById: userId } });
}

async function sendAsset(reply: FastifyReply, a: { key: string; filename: string; mimeType: string; size: number }, download: boolean) {
  const stream = await storage.get(a.key).catch(() => {
    throw notFound('File missing');
  });
  const inline = !download && INLINE_TYPES.test(a.mimeType);
  reply.header('content-type', a.mimeType);
  reply.header('content-length', a.size);
  reply.header('x-content-type-options', 'nosniff');
  reply.header('content-security-policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'");
  reply.header('cache-control', 'private, max-age=86400, immutable');
  reply.header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(a.filename)}"; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
  return reply.send(stream);
}

export async function assetRoutes(app: FastifyInstance) {
  app.post('/ways/:id/assets', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await loadWay(user, id, 'edit');
    const asset = await receiveFile(req, id, user.id);
    return assetOut(asset);
  });

  app.get('/assets/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const download = (req.query as { download?: string }).download === '1';
    const asset = await prisma.asset.findUnique({ where: { id } });
    if (!asset) throw notFound();
    if (!asset.wayId) {
      // System assets: the app logo is public; folder icons are visible to any signed-in user.
      const settings = await prisma.settings.findUnique({ where: { id: 1 } });
      if (settings?.logoAssetId !== asset.id) {
        const isFolderIcon = await prisma.folder.count({ where: { iconAssetId: asset.id } });
        if (isFolderIcon) requireUser(req);
        else requireAdmin(req);
      }
      return sendAsset(reply, asset, download);
    }
    const user = requireUser(req);
    const { level } = await loadWay(user, asset.wayId).catch(() => {
      throw notFound();
    });
    if (!atLeast(level, 'edit')) {
      // Followers may only fetch assets that are part of a published version.
      const versions = await prisma.version.findMany({ where: { wayId: asset.wayId }, select: { graph: true } });
      if (!versions.some((v) => graphAssetIds(v.graph as unknown as FlowGraph).includes(asset.id))) throw notFound();
    }
    return sendAsset(reply, asset, download);
  });

  // ---------- Settings ----------

  const publicSettings = async () => {
    const s = await prisma.settings.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
    return { appName: s.appName, accentColor: s.accentColor, logoUrl: s.logoAssetId ? `/api/v1/assets/${s.logoAssetId}` : null };
  };

  app.get('/settings/public', publicSettings);

  app.get('/settings', async (req) => {
    requireAdmin(req);
    const s = await prisma.settings.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
    return { ...s, logoUrl: s.logoAssetId ? `/api/v1/assets/${s.logoAssetId}` : null };
  });

  app.patch('/settings', async (req) => {
    const admin = requireAdmin(req);
    const body = parse(
      z.object({
        appName: z.string().trim().min(1).max(60).optional(),
        accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour like #4f46e5').optional(),
        runRetentionDays: z.number().int().min(1).max(36500).nullable().optional(),
        reviewLeadDays: z.number().int().min(1).max(365).optional(),
      }),
      req.body,
    );
    await prisma.settings.upsert({ where: { id: 1 }, create: { id: 1, ...body }, update: body });
    await audit(admin.id, 'settings.updated', 'settings', '1', body);
    return publicSettings();
  });

  app.post('/settings/logo', async (req) => {
    const admin = requireAdmin(req);
    const asset = await receiveFile(req, null, admin.id, true);
    const old = await prisma.settings.findUnique({ where: { id: 1 } });
    await prisma.settings.upsert({ where: { id: 1 }, create: { id: 1, logoAssetId: asset.id }, update: { logoAssetId: asset.id } });
    if (old?.logoAssetId) await deleteAsset(old.logoAssetId);
    await audit(admin.id, 'settings.logo', 'settings', '1');
    return publicSettings();
  });

  app.delete('/settings/logo', async (req) => {
    const admin = requireAdmin(req);
    const old = await prisma.settings.findUnique({ where: { id: 1 } });
    await prisma.settings.update({ where: { id: 1 }, data: { logoAssetId: null } });
    if (old?.logoAssetId) await deleteAsset(old.logoAssetId);
    await audit(admin.id, 'settings.logo_removed', 'settings', '1');
    return publicSettings();
  });

  // ---------- Notifications ----------

  app.get('/notifications', async (req) => {
    const user = requireUser(req);
    const [items, unread] = await Promise.all([
      prisma.notification.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' }, take: 50 }),
      prisma.notification.count({ where: { userId: user.id, readAt: null } }),
    ]);
    return { items, unread };
  });

  app.post('/notifications/:id/read', async (req) => {
    const user = requireUser(req);
    const { id } = req.params as { id: string };
    await prisma.notification.updateMany({ where: { id, userId: user.id }, data: { readAt: new Date() } });
    return { ok: true };
  });

  app.post('/notifications/read-all', async (req) => {
    const user = requireUser(req);
    await prisma.notification.updateMany({ where: { userId: user.id, readAt: null }, data: { readAt: new Date() } });
    return { ok: true };
  });
}

export async function deleteAsset(id: string) {
  const a = await prisma.asset.findUnique({ where: { id } });
  if (!a) return;
  await storage.delete(a.key).catch(() => {});
  await prisma.asset.delete({ where: { id } });
}
