import { lookupVariable } from './expression';

export const BUILTIN_VARIABLE_PREFIXES = ['user.', 'run.'];
const TEMPLATE_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\s*\}\}/g;

export function formatValue(v: unknown): string {
  if (v == null) return '';
  if (Array.isArray(v)) return v.map(formatValue).join(', ');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** Replaces `{{key}}` placeholders. Output is plain text; callers must escape for their render target. */
export function renderTemplate(text: string, vars: Record<string, unknown>): string {
  return text.replace(TEMPLATE_RE, (_, key: string) => formatValue(lookupVariable(vars, key)));
}

export function templateKeys(text: string): string[] {
  return [...text.matchAll(TEMPLATE_RE)].map((m) => m[1]);
}

export function isBuiltinVariable(name: string): boolean {
  return BUILTIN_VARIABLE_PREFIXES.some((p) => name.startsWith(p));
}
