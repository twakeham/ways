import type { FastifyInstance } from 'fastify';
import type { FlowGraph } from '@ways/schema';
import { buildApp } from '../src/app';
import { prisma } from '../src/db';

export const PASSWORD = 'password1234';

export interface Response<T = any> {
  status: number;
  data: T;
  headers: Record<string, unknown>;
}

/** A user agent with its own cookie jar and CSRF handling, talking to the app in-process. */
export class Client {
  private jar = new Map<string, string>();
  constructor(private app: FastifyInstance) {}

  async request<T = any>(method: string, url: string, body?: unknown, opts: { csrf?: boolean; headers?: Record<string, string>; payload?: Buffer } = {}): Promise<Response<T>> {
    const headers: Record<string, string> = { ...opts.headers };
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (opts.csrf !== false && this.jar.has('ways_csrf')) headers['x-csrf-token'] = decodeURIComponent(this.jar.get('ways_csrf')!);
    const res = await this.app.inject({ method: method as any, url: `/api/v1${url}`, headers, ...(opts.payload ? { payload: opts.payload } : body !== undefined ? { payload: body as any } : {}) });
    for (const c of res.cookies) {
      if (c.value === '' || (c.expires && c.expires.getTime() < Date.now())) this.jar.delete(c.name);
      else this.jar.set(c.name, c.value);
    }
    let data: any = res.body;
    if (String(res.headers['content-type'] ?? '').includes('application/json')) data = res.json();
    return { status: res.statusCode, data, headers: res.headers };
  }
  get = <T = any>(url: string) => this.request<T>('GET', url);
  post = <T = any>(url: string, body: unknown = {}, opts?: { csrf?: boolean }) => this.request<T>('POST', url, body, opts);
  put = <T = any>(url: string, body: unknown) => this.request<T>('PUT', url, body);
  patch = <T = any>(url: string, body: unknown) => this.request<T>('PATCH', url, body);
  del = <T = any>(url: string) => this.request<T>('DELETE', url);

  async login(email: string, password = PASSWORD) {
    const r = await this.post('/auth/login', { email, password });
    if (r.status !== 200) throw new Error(`Login failed for ${email}: ${r.status} ${JSON.stringify(r.data)}`);
    return this;
  }

  /** Uploads a file as multipart/form-data. */
  async upload(url: string, filename: string, mimeType: string, content: Buffer) {
    const boundary = '----ways' + Math.random().toString(16).slice(2);
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mimeType}\r\n\r\n`),
      content,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return this.request('POST', url, undefined, { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } });
  }
}

let appPromise: Promise<FastifyInstance> | null = null;
export const getApp = () => (appPromise ??= buildApp().then(async (a) => (await a.ready(), a)));

let seq = 0;
// Test files run in parallel workers, each with its own `seq`, so add randomness to avoid clashes.
export const unique = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${++seq}`;

/** Returns an admin client, completing first-run setup if needed. */
export async function adminClient(): Promise<Client> {
  const app = await getApp();
  const c = new Client(app);
  const status = await c.get('/setup/status');
  if (status.data.needsSetup) {
    const r = await c.post('/setup', { name: 'Admin', email: 'admin@test.local', password: PASSWORD });
    if (r.status === 200) return c;
    // Another test file completed setup concurrently.
    if (r.status !== 409) throw new Error(`Setup failed: ${JSON.stringify(r.data)}`);
  }
  return c.login('admin@test.local');
}

/** Creates a user with the given roles (via admin) and returns a logged-in client for them. */
export async function userClient(admin: Client, roles: string[], name = roles.join('+')): Promise<{ client: Client; id: string; email: string }> {
  const email = `${unique(name.toLowerCase().replace(/[^a-z0-9]+/g, '-'))}@test.local`;
  const r = await admin.post('/users', { email, name, roles, password: PASSWORD });
  if (r.status !== 200) throw new Error(`Create user failed: ${JSON.stringify(r.data)}`);
  const client = await new Client(await getApp()).login(email);
  return { client, id: r.data.user.id, email };
}

const doc = (...content: unknown[]) => ({ type: 'doc', content });
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

/** Start → Input(os) → automatic decision → Windows step (required checklist) | Mac step → End. */
export function sampleGraph(): FlowGraph {
  return {
    schemaVersion: 1,
    nodes: [
      { id: 'start', type: 'start', title: 'Start', position: { x: 0, y: 0 }, content: doc(p('Hello {{user.name}}')) as any },
      {
        id: 'ask',
        type: 'input',
        title: 'Which OS?',
        position: { x: 0, y: 0 },
        content: doc({ type: 'inputField', attrs: { key: 'os', label: 'OS', type: 'select', options: ['Windows', 'Mac'], required: true } }) as any,
      },
      { id: 'route', type: 'decision', title: 'Route', decision: { mode: 'automatic' }, position: { x: 0, y: 0 } },
      {
        id: 'win',
        type: 'step',
        title: 'Windows steps',
        position: { x: 0, y: 0 },
        content: doc(p('On {{os}}'), { type: 'checklist', attrs: { items: [{ id: 'c1', text: 'Rebooted', required: true }] } }) as any,
      },
      { id: 'mac', type: 'step', title: 'Mac steps', position: { x: 0, y: 0 }, content: doc(p('Open System Settings')) as any },
      { id: 'ok', type: 'end', title: 'Resolved', end: { outcome: 'Resolved' }, position: { x: 0, y: 0 } },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'ask' },
      { id: 'e2', source: 'ask', target: 'route' },
      { id: 'e3', source: 'route', target: 'win', condition: 'os == "Windows"' },
      { id: 'e4', source: 'route', target: 'mac', isDefault: true },
      { id: 'e5', source: 'win', target: 'ok' },
      { id: 'e6', source: 'mac', target: 'ok' },
    ],
  };
}

/** Creates a Way in a folder, saves the given graph to its draft, and returns its id. */
export async function createWay(author: Client, folderId: string, graph: FlowGraph = sampleGraph(), title = unique('Way')) {
  const w = await author.post('/ways', { folderId, title, tags: ['test'] });
  if (w.status !== 200) throw new Error(`Create way failed: ${JSON.stringify(w.data)}`);
  await author.post(`/ways/${w.data.id}/draft/lock`);
  const s = await author.put(`/ways/${w.data.id}/draft`, { graph });
  if (s.status !== 200) throw new Error(`Save draft failed: ${JSON.stringify(s.data)}`);
  return w.data.id as string;
}

/** Submits the current draft and approves it as `approver`; returns the published version number. */
export async function publish(author: Client, approver: Client, wayId: string): Promise<number> {
  const sub = await author.post(`/ways/${wayId}/reviews`, {});
  if (sub.status !== 200) throw new Error(`Submit failed: ${JSON.stringify(sub.data)}`);
  const ok = await approver.post(`/reviews/${sub.data.id}/approve`, {});
  if (ok.status !== 200) throw new Error(`Approve failed: ${JSON.stringify(ok.data)}`);
  return ok.data.version;
}

export { prisma };
