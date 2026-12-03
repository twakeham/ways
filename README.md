# Ways

Ways is a web app for building and following guided process flows. Authors draw a flowchart (steps, decisions, groups, labelled connections) and attach rich content to each step. Followers are walked through it: the flowchart on the left highlights where they are, and the step content (text, screenshots, callouts, checklists, inputs, decision buttons) is on the right.

See [SPEC.md](SPEC.md) for the full product and technical specification.

## Requirements

- Node.js 20+ (tested with 24)
- No Docker or containers. Development uses an embedded PostgreSQL that npm downloads for you.

## Development

```powershell
npm install
npm run dev
```

`npm run dev` starts three processes:

| Process | What it does |
|---|---|
| `db` | Embedded PostgreSQL on port 54329 (data in `.data/pg`); applies migrations |
| `api` | Fastify API on http://localhost:3000 (auto-reloads) |
| `web` | Vite dev server on http://localhost:5173 (proxies `/api` to the API) |

Open http://localhost:5173. On first run you are asked to create the administrator account.

Emails (password resets, invites) are printed to the API console unless SMTP is configured.

### Useful commands

```powershell
npm test            # engine unit tests (Vitest)
npm run typecheck   # TypeScript across engine, api and web
npm run db:migrate  # apply Prisma migrations to DATABASE_URL
```

To change the database schema, edit `apps/api/prisma/schema.prisma`, then (with `npm run db` running):

```powershell
cd apps/api
npx prisma migrate dev --name <change-name>
```

## Production

Ways runs as a single Node.js process that serves both the API and the built web app.

1. Install PostgreSQL 16+ (native install or a managed service) and create a database.
2. Copy `.env.example` to `.env` and set at least `DATABASE_URL`, `SESSION_SECRET`, `APP_URL` and `PORT`. Set `NODE_ENV=production`.
3. Build and migrate:
   ```powershell
   npm ci
   npm run build
   npm run db:migrate
   ```
4. Start it with `npm start`, under a process manager (a Windows Service via NSSM, systemd, or PM2). Put a TLS-terminating reverse proxy in front of it.

File uploads go to `STORAGE_LOCAL_DIR` (default `.data/assets`). Set `STORAGE_DRIVER=s3` and the `S3_*` variables to use S3-compatible storage instead.

**Backups:** `pg_dump` the database, and copy the asset directory (or the S3 bucket).

## Repository layout

```
apps/api        Fastify + Prisma API (also serves the built SPA)
apps/web        React + Vite SPA (editor, runner, review, admin)
packages/schema Shared types and Zod schemas (flow graph, content)
packages/engine Pure TS: expressions, templating, validation, run engine, diff, Mermaid
scripts/        dev-db (embedded Postgres)
```
