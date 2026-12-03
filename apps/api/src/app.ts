import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { Prisma } from '@prisma/client';
import { env } from './env';
import { registerAuth } from './lib/auth';
import { HttpError } from './lib/errors';
import { authRoutes } from './routes/auth';
import { userRoutes } from './routes/users';
import { folderRoutes } from './routes/folders';
import { wayRoutes } from './routes/ways';
import { reviewRoutes } from './routes/reviews';
import { runRoutes } from './routes/runs';
import { assetRoutes } from './routes/assets';

export async function buildApp() {
  const app = Fastify({
    logger: { level: env.isProd ? 'info' : 'warn' },
    bodyLimit: 20 * 1024 * 1024,
    trustProxy: true,
  });

  await app.register(cookie, { secret: env.sessionSecret });
  await app.register(rateLimit, { global: false });
  await app.register(multipart, { limits: { fileSize: env.maxUploadBytes, files: 1 } });
  registerAuth(app);

  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'same-origin');
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send({ error: err.message, code: err.code, details: err.details });
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2025') return reply.status(404).send({ error: 'Not found', code: 'not_found' });
      if (err.code === 'P2002') return reply.status(409).send({ error: 'That already exists', code: 'conflict' });
    }
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.message, code: err.code ?? 'error' });
    req.log.error(err);
    return reply.status(500).send({ error: 'Something went wrong', code: 'internal' });
  });

  await app.register(
    async (api) => {
      await api.register(authRoutes);
      await api.register(userRoutes);
      await api.register(folderRoutes);
      await api.register(wayRoutes);
      await api.register(reviewRoutes);
      await api.register(runRoutes);
      await api.register(assetRoutes);
      api.get('/health', async () => ({ ok: true }));
    },
    { prefix: '/api/v1' },
  );

  // Serve the built SPA in production (single process deployment).
  if (existsSync(env.webDistDir)) {
    await app.register(fastifyStatic, { root: env.webDistDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'Not found', code: 'not_found' });
      return reply.sendFile('index.html');
    });
  }

  return app;
}
