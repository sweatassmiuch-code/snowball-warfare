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
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const EVENTS = new Set(['visit', 'account', 'round', 'player']);
// The one place where an event name becomes its counter name.
const FIELD = { visit: 'visitors', round: 'rounds', account: 'accounts' };
const KEEP_SECONDS = 60 * 60 * 24 * 120; // daily visitor sets expire after 120 days

const visitSet = (day) => `sbw:visit:${day}`;
const dayHash = (day) => `sbw:day:${day}`;
const dayPrefix = (day) => `stats/${day}/`;
// A player is one browser, counted once and never again: the game keeps its
// save on the device, so a device is a player.
const PLAYERS_KEY = 'sbw:players';
const PLAYERS_PREFIX = 'stats/players/';
const playerDoc = (id) => `${PLAYERS_PREFIX}${id}.json`;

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
// Blob: one tiny document per event, never rewritten, and a day is the sum of
// its documents. Blob reads are served by a CDN that caches for at least a
// minute, so a day kept in a single document would silently lose counts --
// reading and writing the same object is simply not safe here. Appending keeps
// every hit and gives the same answer to every reader straight away.
// ---------------------------------------------------------------------------
const emptyBucket = () => ({ visitors: [], rounds: 0, accounts: 0 });

async function blobModule() {
  if (!hasBlob()) return null;
  try {
    return await import('@vercel/blob');
  } catch {
    return null;
  }
}

async function appendBlobEvent(mod, day, event, visitorId) {
  const name = `${dayPrefix(day)}${Date.now().toString(36)}-${randomBytes(4).toString('hex')}.json`;
  await mod.put(name, JSON.stringify({ e: event, id: visitorId }), {
    access: 'public',
    addRandomSuffix: false,
    contentType: 'application/json',
    cacheControlMaxAge: 31536000
  });
}

function addEvent(bucket, part) {
  if (!part || typeof part !== 'object') return;
  if (part.e === 'visit') {
    if (typeof part.id === 'string' && !bucket.visitors.includes(part.id)) bucket.visitors.push(part.id);
  } else if (part.e === 'round') {
    bucket.rounds += 1;
  } else if (part.e === 'account') {
    bucket.accounts += 1;
  }
}

async function readBlobDay(mod, day) {
  const bucket = emptyBucket();
  let cursor;
  for (let page = 0; page < 12; page++) {
    const listing = await mod.list({ prefix: dayPrefix(day), limit: 1000, cursor });
    const blobs = listing.blobs || [];
    const parts = await Promise.all(blobs.map(async (blob) => {
      const res = await fetch(blob.url, { cache: 'no-store' });
      return res.ok ? res.json() : null;
    }));
    for (const part of parts) addEvent(bucket, part);
    if (!listing.hasMore || !listing.cursor) break;
    cursor = listing.cursor;
  }
  return bucket;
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
    if (!data || typeof data !== 'object') return { days: {}, players: [] };
    return { days: data.days || {}, players: Array.isArray(data.players) ? data.players : [] };
  } catch {
    return { days: {}, players: [] };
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
    if (event === 'player') {
      await pipeline(config, [['SADD', PLAYERS_KEY, visitorId]]);
      return;
    }
    await pipeline(config, event === 'visit'
      ? [['SADD', visitSet(day), visitorId], ['EXPIRE', visitSet(day), KEEP_SECONDS]]
      : [['HINCRBY', dayHash(day), FIELD[event], 1]]);
    return;
  }

  if (hasBlob()) {
    const mod = await blobModule();
    if (!mod) throw new Error('blob store is not available');
    if (event === 'player') {
      await mod.put(playerDoc(visitorId), JSON.stringify({ first: day }), {
        access: 'public',
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: 'application/json',
        cacheControlMaxAge: 31536000
      });
      return;
    }
    await appendBlobEvent(mod, day, event, visitorId);
    return;
  }

  const file = process.env.STATS_LOCAL_FILE;
  if (!file) throw new Error('stats store is not configured');
  await locked(async () => {
    const data = await readFile(file);
    if (event === 'player') {
      if (!data.players.includes(visitorId)) data.players.push(visitorId);
      await writeFile(file, data);
      return;
    }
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

// How many devices have ever played. Returns null when nothing is configured.
export async function readPlayerCount() {
  const config = redis();
  if (config) {
    const [count] = await pipeline(config, [['SCARD', PLAYERS_KEY]]);
    return Number(count) || 0;
  }

  if (hasBlob()) {
    const mod = await blobModule();
    if (!mod) throw new Error('blob store is not available');
    let total = 0;
    let cursor;
    for (let page = 0; page < 50; page++) {
      const listing = await mod.list({ prefix: PLAYERS_PREFIX, limit: 1000, cursor });
      total += (listing.blobs || []).length;
      if (!listing.hasMore || !listing.cursor) break;
      cursor = listing.cursor;
    }
    return total;
  }

  const file = process.env.STATS_LOCAL_FILE;
  if (!file) return null;
  const data = await readFile(file);
  return data.players.length;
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
