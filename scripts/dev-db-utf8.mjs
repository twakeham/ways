// Converts the development database to UTF-8 (older Windows setups created it with the system code page,
// e.g. WIN1252, which can't store characters such as → or emoji). Copies every table into a new UTF-8
// database, then swaps names; the old database is kept as "ways_<encoding>_backup".
//
//   npm run db            (in one terminal: the dev database must be running, the API stopped)
//   npm run db:utf8
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.DEV_PG_PORT ?? 54329);
const conn = (database) => new pg.Client({ host: 'localhost', port, user: 'postgres', password: 'postgres', database });

const admin = conn('postgres');
await admin.connect();
const enc = (await admin.query("SELECT pg_encoding_to_char(encoding) AS enc FROM pg_database WHERE datname = 'ways'")).rows[0]?.enc;
if (!enc) throw new Error('No "ways" database found — start it with `npm run db`.');
if (enc === 'UTF8') {
  console.log('Database "ways" is already UTF-8; nothing to do.');
  process.exit(0);
}
console.log(`Converting "ways" from ${enc} to UTF-8…`);
await admin.query('DROP DATABASE IF EXISTS ways_utf8');
await admin.query("CREATE DATABASE ways_utf8 TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'");

const migrate = spawnSync('npx prisma migrate deploy', {
  cwd: path.join(root, 'apps', 'api'),
  env: { ...process.env, DATABASE_URL: `postgresql://postgres:postgres@localhost:${port}/ways_utf8` },
  stdio: 'inherit',
  shell: true,
});
if (migrate.status !== 0) throw new Error('Migrating the new database failed');

const from = conn('ways');
const to = conn('ways_utf8');
await from.connect();
await from.query("SET client_encoding = 'UTF8'");
await to.connect();
// Skip foreign-key checks while copying tables in any order.
await to.query("SET session_replication_role = 'replica'");

const tables = (await from.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY tablename")).rows.map((r) => r.tablename);
for (const table of tables) {
  const cols = (await from.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position", [table])).rows;
  const json = new Set(cols.filter((c) => c.data_type === 'json' || c.data_type === 'jsonb').map((c) => c.column_name));
  const names = cols.map((c) => `"${c.column_name}"`).join(', ');
  const rows = (await from.query(`SELECT ${names} FROM "${table}"`)).rows;
  await to.query(`DELETE FROM "${table}"`);
  for (const row of rows) {
    const values = cols.map((c) => (json.has(c.column_name) && row[c.column_name] != null ? JSON.stringify(row[c.column_name]) : row[c.column_name]));
    await to.query(`INSERT INTO "${table}" (${names}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, values);
  }
  console.log(`  ${table}: ${rows.length}`);
}
await from.end();
await to.end();

const backup = `ways_${enc.toLowerCase()}_backup`;
await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('ways', 'ways_utf8') AND pid <> pg_backend_pid()");
await admin.query(`DROP DATABASE IF EXISTS ${backup}`);
await admin.query(`ALTER DATABASE ways RENAME TO ${backup}`);
await admin.query('ALTER DATABASE ways_utf8 RENAME TO ways');
await admin.end();
console.log(`Done. "ways" is now UTF-8; the old database is kept as "${backup}".`);
