import { requireIdentity } from '../cursor/identity.js';
import { sql } from './db.js';

const MAX_BODY = 256 * 1024;

function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { 'cache-control': 'private, no-store' },
  });
}

function ownerKey(identity) {
  const stage = identity.stage === 'preview' ? 'preview' : 'production';
  return `${stage}:${identity.sub}`;
}

function cleanPayload(input) {
  const entries = [];
  const staff = [];
  const presets = [];
  if (input && Array.isArray(input.entries)) {
    for (const e of input.entries.slice(0, 5000)) {
      if (!e || typeof e.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.date.slice(0, 10))) continue;
      const amount = typeof e.amount === 'number' ? e.amount : Number(e.amount);
      if (!Number.isFinite(amount) || amount < 0) continue;
      entries.push({
        id: typeof e.id === 'string' && e.id ? e.id.slice(0, 80) : `${Date.now()}-${entries.length}`,
        date: e.date.slice(0, 10),
        amount: Math.round(amount * 100) / 100,
      });
    }
  }
  if (input && Array.isArray(input.staff)) {
    for (const s of input.staff.slice(0, 200)) {
      if (!s || typeof s.name !== 'string' || !s.name.trim()) continue;
      const hours = typeof s.hours === 'number' ? s.hours : Number(s.hours);
      if (!Number.isFinite(hours) || hours < 0) continue;
      staff.push({
        id: typeof s.id === 'string' && s.id ? s.id.slice(0, 80) : `${Date.now()}-${staff.length}`,
        name: s.name.trim().slice(0, 80),
        hours,
      });
    }
  }
  if (input && Array.isArray(input.presets)) {
    for (const name of input.presets.slice(0, 12)) {
      if (typeof name === 'string' && name.trim()) presets.push(name.trim().slice(0, 80));
    }
  }
  const savedAt = typeof input?.savedAt === 'string' && !Number.isNaN(Date.parse(input.savedAt))
    ? input.savedAt
    : new Date().toISOString();
  return { version: 2, savedAt, entries, staff, presets };
}

export async function readLog(request) {
  const identity = await requireIdentity(request);
  if (identity instanceof Response) return identity;
  const rows = await sql('select payload from tip_logs where owner = $1', [ownerKey(identity)]);
  const payload = rows[0]?.payload ?? null;
  return json({ sync: true, ...(payload && typeof payload === 'object' ? payload : { savedAt: null, entries: [], staff: [], presets: [] }) });
}

export async function writeLog(request) {
  const identity = await requireIdentity(request);
  if (identity instanceof Response) return identity;
  const text = await request.text();
  if (text.length > MAX_BODY) return json({ error: 'too_large' }, 413);
  let body;
  try {
    body = JSON.parse(text || '{}');
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  const payload = cleanPayload(body);
  await sql(
    `insert into tip_logs (owner, payload, updated_at)
     values ($1, $2::jsonb, now())
     on conflict (owner) do update set payload = excluded.payload, updated_at = now()`,
    [ownerKey(identity), JSON.stringify(payload)],
  );
  return json({ sync: true, savedAt: payload.savedAt });
}
