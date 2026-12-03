export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public details?: any,
  ) {
    super(message);
  }
}

function csrf(): string {
  return document.cookie.match(/(?:^|;\s*)ways_csrf=([^;]+)/)?.[1] ?? '';
}

export async function api<T = any>(method: string, path: string, body?: unknown, opts: { keepalive?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { 'x-csrf-token': decodeURIComponent(csrf()) };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const r = await fetch(`/api/v1${path}`, { method, headers, body: payload, credentials: 'same-origin', keepalive: opts.keepalive });
  const isJson = r.headers.get('content-type')?.includes('application/json');
  const data = isJson ? await r.json() : await r.text();
  if (!r.ok) throw new ApiError(r.status, (isJson && data?.error) || r.statusText, isJson ? data?.code : undefined, isJson ? data?.details : undefined);
  return data as T;
}

export const get = <T = any>(path: string) => api<T>('GET', path);
export const post = <T = any>(path: string, body?: unknown) => api<T>('POST', path, body ?? {});
export const put = <T = any>(path: string, body?: unknown) => api<T>('PUT', path, body);
export const patch = <T = any>(path: string, body?: unknown) => api<T>('PATCH', path, body);
export const del = <T = any>(path: string) => api<T>('DELETE', path);

export async function upload(path: string, file: File) {
  const fd = new FormData();
  fd.append('file', file, file.name);
  return api<{ id: string; filename: string; mimeType: string; size: number; url: string }>('POST', path, fd);
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
