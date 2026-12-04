// Runs the app as in production (single Node process serving API + built SPA, NODE_ENV=production)
// against a fresh embedded Postgres, for end-to-end tests. Started by Playwright's webServer.
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pgPort = Number(process.env.E2E_PG_PORT ?? 54331);
const appPort = Number(process.env.E2E_PORT ?? 3100);
const dataDir = path.join(root, '.data', 'pg-e2e');
const databaseUrl = `postgresql://postgres:postgres@localhost:${pgPort}/ways_e2e`;

const run = (cmd, opts = {}) => {
  const r = spawnSync(cmd, { cwd: root, shell: true, stdio: 'inherit', ...opts });
  if (r.status !== 0) throw new Error(`Command failed: ${cmd}`);
};

const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port: pgPort, persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
if (!existsSync(path.join(dataDir, 'PG_VERSION'))) await pg.initialise();
await pg.start();
const client = pg.getPgClient();
await client.connect();
await client.query('DROP DATABASE IF EXISTS ways_e2e WITH (FORCE)');
// Always UTF-8 (on Windows, initdb's default follows the system code page).
await client.query("CREATE DATABASE ways_e2e TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'");
await client.end();

run('npx prisma migrate deploy', { cwd: path.join(root, 'apps', 'api'), env: { ...process.env, DATABASE_URL: databaseUrl } });
if (process.env.E2E_SKIP_BUILD !== '1' || !existsSync(path.join(root, 'apps', 'web', 'dist', 'index.html'))) run('npm run build -w @ways/web');

const storageDir = mkdtempSync(path.join(tmpdir(), 'ways-e2e-assets-'));
const server = spawn('npx tsx src/server.ts', {
  cwd: path.join(root, 'apps', 'api'),
  shell: true,
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(appPort),
    DATABASE_URL: databaseUrl,
    SESSION_SECRET: 'e2e-secret-not-for-real-use',
    APP_URL: `http://localhost:${appPort}`,
    STORAGE_DRIVER: 'local',
    STORAGE_LOCAL_DIR: storageDir,
    // The journeys sign in as several users many times a minute.
    LOGIN_RATE_LIMIT: '200',
  },
});

const stop = async () => {
  server.kill();
  await pg.stop().catch(() => {});
  rmSync(storageDir, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
server.on('exit', async (code) => {
  await pg.stop().catch(() => {});
  process.exit(code ?? 1);
});
