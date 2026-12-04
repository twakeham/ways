// Starts a dedicated embedded Postgres for API tests (separate port and data dir from development),
// recreates a clean database, and applies migrations.
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestProject } from 'vitest/node';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const port = Number(process.env.TEST_PG_PORT ?? 54330);
const dataDir = path.join(root, '.data', 'pg-test');
const dbName = 'ways_test';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    storageDir: string;
  }
}

export default async function setup(project: TestProject) {
  const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'postgres', port, persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
  if (!existsSync(path.join(dataDir, 'PG_VERSION'))) await pg.initialise();
  await pg.start();
  const client = pg.getPgClient();
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  // Always UTF-8 (on Windows, initdb's default follows the system code page).
  await client.query(`CREATE DATABASE ${dbName} TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`);
  await client.end();

  const databaseUrl = `postgresql://postgres:postgres@localhost:${port}/${dbName}`;
  const migrate = spawnSync('npx prisma migrate deploy', {
    cwd: path.join(root, 'apps', 'api'),
    env: { ...process.env, DATABASE_URL: databaseUrl },
    shell: true,
    encoding: 'utf8',
  });
  if (migrate.status !== 0) {
    await pg.stop();
    throw new Error(`Migration failed:\n${migrate.stdout}\n${migrate.stderr}`);
  }

  const storageDir = mkdtempSync(path.join(tmpdir(), 'ways-test-assets-'));
  project.provide('databaseUrl', databaseUrl);
  project.provide('storageDir', storageDir);

  return async () => {
    await pg.stop();
    rmSync(storageDir, { recursive: true, force: true });
  };
}
