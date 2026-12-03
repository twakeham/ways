// Starts an embedded PostgreSQL for development, applies migrations, and keeps running.
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, '.data', 'pg');
const port = Number(process.env.DEV_PG_PORT ?? 54329);
const url = `postgresql://postgres:postgres@localhost:${port}/ways`;

const portInUse = () =>
  new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });

const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'postgres',
  password: 'postgres',
  port,
  persistent: true,
  onLog: () => {},
});

// Another dev session (or an orphaned server) may already be serving this data directory.
const external = await portInUse();
if (external) {
  console.log(`[db] Postgres is already running on port ${port}; reusing it`);
} else {
  if (!existsSync(path.join(dataDir, 'PG_VERSION'))) {
    console.log('[db] Initialising embedded Postgres in', dataDir);
    await pg.initialise();
  }
  await pg.start();
  try {
    await pg.createDatabase('ways');
    console.log('[db] Created database "ways"');
  } catch {
    /* already exists */
  }
}

const migrate = process.argv.includes('--no-migrate')
  ? { status: 0 }
  : spawnSync('npx prisma migrate deploy', {
      cwd: path.join(root, 'apps', 'api'),
      env: { ...process.env, DATABASE_URL: url },
      stdio: 'inherit',
      shell: true,
    });
if (migrate.status !== 0) console.error('[db] Migration failed');

console.log(`[db] Postgres ready at ${url}`);

const stop = async () => {
  if (!external) {
    console.log('[db] Stopping Postgres');
    await pg.stop();
  }
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
