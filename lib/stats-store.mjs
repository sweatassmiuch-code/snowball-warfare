// Counters for the owner-only stats page.
//
// Three backends behind one interface:
//   redis -- Upstash Redis over its REST API. No TCP connection to pool, so it
//            is safe inside a serverless function that may cold-start.
//   blob  -- Vercel Blob: one small JSON document per day, which is what the
//            deployed site uses because the store hands its token to the
//            project by itself.
//   file  -- a JSON file, used by `npm start` so the page can be tried without
//            any account at all.
// With none configured the API still answers, quietly reporting zeros, and the
// page says the counter is not connected yet.
import fs from 'node:fs/promises';
import path from 'node:path';

export const EVENTS = new Set(['visit', 'account', 'round']);
// The one place where an event name becomes its counter name.
const FIELD = { visit: 'visitors', round: 'rounds', account: 'accounts' };
const KEEP_SECONDS = 60 * 60 * 24 * 120; // daily visitor sets expire after 120 days

const visitSet = (day) => `sbw:visit:${day}`;
const dayHash = (day) => `sbw:day:${day}`;
const dayDoc = (day) => `stats/d-${day}.json`;

function redis() {
  const url = String(process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
  const token = String(process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  return url && token ? { url, token } : null;
}

function hasBlob() {
  return Boolean(String(process.env.BLOB_READ_WRITE_TOKEN || '').trim());
}

export function storeKind() {
  if (redis()) return 'redis';
  if (hasBlob()) return 'blob';
  if (process.env.STATS_LOCAL_FILE) return 'file';
  return 'none';
}

async function pipeline(config, commands) {
  const res = await fetch(`${config.url}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands),
    cache: 'no-store'
  });
  if (!res.ok) throw new Error(`stats store answered ${res.status}`);
  const rows = await res.json();
  const failed = rows.find((row) => row && row.error);
  if (failed) throw new Error(failed.error);
  return rows.map((row) => (row ? row.result : null));
}

// ---------------------------------------------------------------------------
// Blob: a day is one document, read and written whole. Two beacons landing at
// the same instant could overwrite each other, so the write is retried once
// with a fresh read; at this scale that is enough.
// ---------------------------------------------------------------------------
const emptyBucket = () => ({ visitors: [], rounds: 0, accounts: 0 });

function normalizeBucket(raw) {
  const bucket = emptyBucket();
  if (!raw || typeof raw !== 'object') return bucket;
  if (Array.isArray(raw.visitors)) bucket.visitors = raw.visitors.filter((id) => typeof id === 'string');
  bucket.rounds = Number(raw.rounds) || 0;
  bucket.accounts = Number(raw.accounts) || 0;
  return bucket;
}

async function blobModule() {
  if (!hasBlob()) return null;
  try {
    return await import('@vercel/blob');
  } catch {
    return null;
  }
}

// "Not there yet" arrives as a BlobNotFoundError, sometimes as a bare 404 and
// sometimes only in the message, so all three count as an empty day.
function missingDoc(err) {
  const name = String((err && err.name) || '');
  const message = String((err && err.message) || '');
  if (Number(err && (err.status || err.statusCode)) === 404) return true;
  return /not\s*found|does not exist|no such/i.test(`${name} ${message}`);
}

async function readBlobDay(mod, day) {
  let meta;
  try {
    meta = await mod.head(dayDoc(day));
  } catch (err) {
    if (missingDoc(err)) return emptyBucket();
    throw err;
  }
  const res = await fetch(meta.url, { cache: 'no-store' });
  if (res.status === 404) return emptyBucket();
  if (!res.ok) throw new Error(`blob answered ${res.status}`);
  return normalizeBucket(await res.json());
}

async function writeBlobDay(mod, day, bucket) {
  await mod.put(dayDoc(day), JSON.stringify(bucket), {
    access: 'public',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'application/json',
    cacheControlMaxAge: 0
  });
}

// ---------------------------------------------------------------------------
// File backend: only ever hit by one dev server, but two requests can still
// overlap; chain the read-modify-write so a counter never loses a hit.
// ---------------------------------------------------------------------------
let queue = Promise.resolve();
function locked(task) {
  const run = queue.then(task, task);
  queue = run.then(() => {}, () => {});
  return run;
}

async function readFile(file) {
  try {
    const data = JSON.parse(await fs.readFile(file, 'utf8'));
    return data && typeof data === 'object' && data.days ? data : { days: {} };
  } catch {
    return { days: {} };
  }
}

async function writeFile(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data));
  await fs.rename(tmp, file);
}

export async function bump(day, event, visitorId) {
  const config = redis();
  if (config) {
    await pipeline(config, event === 'visit'
      ? [['SADD', visitSet(day), visitorId], ['EXPIRE', visitSet(day), KEEP_SECONDS]]
      : [['HINCRBY', dayHash(day), FIELD[event], 1]]);
    return;
  }

  if (hasBlob()) {
    const mod = await blobModule();
    if (!mod) throw new Error('blob store is not available');
    for (let attempt = 0; attempt < 2; attempt++) {
      const bucket = await readBlobDay(mod, day);
      if (event === 'visit') {
        if (bucket.visitors.includes(visitorId)) return;
        bucket.visitors.push(visitorId);
      } else {
        const field = FIELD[event];
        bucket[field] = (Number(bucket[field]) || 0) + 1;
      }
      try {
        await writeBlobDay(mod, day, bucket);
        return;
      } catch (err) {
        if (attempt === 1) throw err;
      }
    }
    return;
  }

  const file = process.env.STATS_LOCAL_FILE;
  if (!file) throw new Error('stats store is not configured');
  await locked(async () => {
    const data = await readFile(file);
    const bucket = data.days[day] || (data.days[day] = emptyBucket());
    if (event === 'visit') {
      if (!Array.isArray(bucket.visitors)) bucket.visitors = [];
      if (!bucket.visitors.includes(visitorId)) bucket.visitors.push(visitorId);
    } else {
      const field = FIELD[event];
      bucket[field] = (Number(bucket[field]) || 0) + 1;
    }
    await writeFile(file, data);
  });
}

// One row per requested day. Returns null when no backend is configured.
export async function readDays(days) {
  const config = redis();
  if (config) {
    const commands = days.flatMap((day) => [
      ['SCARD', visitSet(day)],
      ['HMGET', dayHash(day), 'rounds', 'accounts']
    ]);
    const results = await pipeline(config, commands);
    return days.map((day, i) => {
      const fields = results[i * 2 + 1];
      const [rounds, accounts] = Array.isArray(fields) ? fields : [];
      return {
        day,
        visitors: Number(results[i * 2]) || 0,
        rounds: Number(rounds) || 0,
        accounts: Number(accounts) || 0
      };
    });
  }

  if (hasBlob()) {
    const mod = await blobModule();
    if (!mod) throw new Error('blob store is not available');
    return Promise.all(days.map(async (day) => {
      const bucket = await readBlobDay(mod, day);
      return { day, visitors: bucket.visitors.length, rounds: bucket.rounds, accounts: bucket.accounts };
    }));
  }

  const file = process.env.STATS_LOCAL_FILE;
  if (!file) return null;
  const data = await readFile(file);
  return days.map((day) => {
    const bucket = data.days[day] || {};
    return {
      day,
      visitors: Array.isArray(bucket.visitors) ? bucket.visitors.length : 0,
      rounds: Number(bucket.rounds) || 0,
      accounts: Number(bucket.accounts) || 0
    };
  });
}
