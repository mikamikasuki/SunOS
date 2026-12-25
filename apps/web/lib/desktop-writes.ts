'use client';
import { isDesktopWorkspace } from './desktop-fetch';

const storageKey = 'sunos.desktop.pending-writes';
const pending = new Map<string, Record<string, unknown>>();
const records = new Map<string, Record<string, unknown>>();
let loaded = false;
function persist() { try { sessionStorage.setItem(storageKey, JSON.stringify([...pending])); } catch { /* Native outbox remains durable. */ } }
function load() {
  if (loaded) return; loaded = true;
  try { for (const [key, value] of JSON.parse(sessionStorage.getItem(storageKey) ?? '[]')) if (typeof key === 'string' && value && typeof value === 'object') pending.set(key, value); } catch { /* Keep malformed browser state out of requests. */ }
  window.addEventListener('sunos-desktop-operation-states', (event) => {
    const states = (event as CustomEvent<{ opId: string; state: string }[]>).detail;
    const confirmed = new Set(states.filter((item) => item.state === 'succeeded').map((item) => item.opId));
    for (const [key, value] of pending) if (confirmed.has(String(value.opId))) pending.delete(key);
    persist();
  });
  window.addEventListener('sunos-desktop-profile', () => { pending.clear(); records.clear(); persist(); });
}
export function rememberDesktopRecords(data: unknown) {
  if (!isDesktopWorkspace()) return;
  if (Array.isArray(data)) { for (const item of data) rememberDesktopRecords(item); return; }
  if (!data || typeof data !== 'object') return;
  const row = data as Record<string, unknown>;
  const type = typeof row.id === 'string' && 'dueDate' in row && 'status' in row ? 'tasks' : typeof row.id === 'string' && 'date' in row && 'kind' in row && 'body' in row ? 'journal' : null;
  if (type) records.set(`/${type}/${row.id}`, row);
  else for (const value of Object.values(row)) if (value && typeof value === 'object') rememberDesktopRecords(value);
}
export function prepareDesktopWrite(path: string, method: string, body: unknown) {
  if (!isDesktopWorkspace() || !body || typeof body !== 'object' || Array.isArray(body) || !(method === 'POST' && /^\/(journal|tasks)$/.test(path) || method === 'PATCH' && /^\/(journal|tasks)\/[\da-f-]+$/i.test(path))) return body;
  load();
  const key = JSON.stringify([path, method, body]);
  const previous = pending.get(key); if (previous) return previous;
  const result: Record<string, unknown> = { ...body, opId: crypto.randomUUID() };
  if (method === 'PATCH') {
    const record = records.get(path);
    const fields = path.startsWith('/tasks/') ? ['title', 'notes', 'priority', 'dueDate', 'status', 'repeat', 'kind', 'mapId', 'meta'] : ['date', 'kind', 'title', 'body', 'data'];
    if (record) result._base = Object.fromEntries(fields.filter((field) => field in record).map((field) => [field, record[field]]));
  }
  pending.set(key, result); persist(); return result;
}
export function confirmDesktopWrite(body: unknown) {
  if (!isDesktopWorkspace() || !body || typeof body !== 'object') return;
  const opId = (body as Record<string, unknown>).opId;
  if (!opId) return;
  for (const [key, value] of pending) if (value.opId === opId) pending.delete(key);
  persist();
}

if (isDesktopWorkspace()) load();
