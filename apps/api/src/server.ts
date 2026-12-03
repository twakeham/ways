import { env } from './env';
import { prisma } from './db';
import { buildApp } from './app';
import { scheduleMaintenance } from './jobs';

async function waitForDatabase() {
  for (let i = 0; ; i++) {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return;
    } catch (e) {
      if (i >= 60) throw e;
      if (i === 0) console.log('[api] Waiting for database…');
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

await waitForDatabase();
const app = await buildApp();
await app.listen({ port: env.port, host: '0.0.0.0' });
console.log(`[api] Listening on http://localhost:${env.port}`);
const timer = scheduleMaintenance((m) => app.log.info(m));

const shutdown = async () => {
  clearInterval(timer);
  await app.close();
  await prisma.$disconnect();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
