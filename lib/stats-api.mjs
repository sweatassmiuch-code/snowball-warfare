// The two endpoints behind the owner-only stats page, written once and used by
// both the Vercel functions in api/ and the local dev server in serve.mjs.
import crypto from 'node:crypto';
import { dayKey, recentDays } from './stats-day.mjs';
import { EVENTS, bump, readDays, readPlayerCount, storeKind } from './stats-store.mjs';

const NAV_DAYS = 7;

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text)
  });
  res.end(text);
}

async function rawBody(req, limit = 2048) {
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body);
  if (typeof req.body === 'string') return req.body;
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('payload too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function keyMatches(given) {
  const expected = String(process.env.STATS_KEY || '');
  if (!expected) return false;
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// The store must never answer 500 with a stack trace, but it also should not
// swallow what went wrong: the dashboard shows this line when it cannot count.
function reason(err) {
  return String((err && err.message) || err || 'unknown').slice(0, 200);
}

// The address a request came from, as Vercel reports it. It is only ever
// compared against STATS_SKIP_IPS and then dropped -- no address is stored.
function clientIp(req) {
  const raw = req.headers['x-vercel-forwarded-for'] || req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || '';
  return String(Array.isArray(raw) ? raw[0] : raw).split(',')[0].trim();
}

// STATS_SKIP_IPS is a comma separated list; an entry ending in * covers a whole
// range (handy for the rotating tail of an IPv6 address).
function isSkipped(ip) {
  if (!ip) return false;
  const list = String(process.env.STATS_SKIP_IPS || '').split(',').map((entry) => entry.trim()).filter(Boolean);
  return list.some((entry) => entry === ip || (entry.endsWith('*') && ip.startsWith(entry.slice(0, -1))));
}

// Anything that announces itself as a script or an automated browser is not one
// of the random people the page is counting -- that covers the dashboard's own
// tests, headless browsers and crawlers. Phone names such as CUBOT keep counting
// because the word alone is not a match.
const AUTOMATION = /headless|playwright|puppeteer|selenium|lighthouse|phantomjs|curl\/|wget\/|python-requests|go-http-client|axios\/|node-fetch|undici|(^|[^a-z])(bot|spider|crawler)([^a-z]|$)/i;

function isIgnored(req) {
  if (isSkipped(clientIp(req))) return true;
  return AUTOMATION.test(String(req.headers['user-agent'] || ''));
}

// POST { e: 'visit' | 'account' | 'round', id: <anonymous browser id> }
export async function handleTrack(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'post_only' });
  let payload;
  try {
    payload = JSON.parse(await rawBody(req));
  } catch {
    return json(res, 400, { error: 'bad_json' });
  }
  const event = String(payload?.e || '');
  if (!EVENTS.has(event)) return json(res, 400, { error: 'unknown_event' });
  const id = String(payload?.id || '');
  if (!/^[a-z0-9]{10,40}$/.test(id)) return json(res, 400, { error: 'bad_id' });
  // One of your own visits is not one of your visitors, and neither is a bot.
  if (isIgnored(req)) return json(res, 202, { ok: true, skipped: true });
  if (storeKind() === 'none') return json(res, 503, { error: 'store_not_configured' });
  try {
    await bump(dayKey(), event, id);
  } catch (err) {
    return json(res, 503, { error: 'store_unavailable', detail: reason(err) });
  }
  return json(res, 202, { ok: true });
}

// GET with the owner key in x-stats-key (the page sends it) or ?key= (a bookmark).
export async function handleStats(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'get_only' });
  if (!process.env.STATS_KEY) return json(res, 503, { error: 'stats_key_missing' });
  let given = req.headers['x-stats-key'];
  if (Array.isArray(given)) given = given[0];
  if (!given) {
    try { given = new URL(req.url, 'http://x').searchParams.get('key'); } catch { given = ''; }
  }
  if (!keyMatches(given)) return json(res, 401, { error: 'unauthorized' });

  const days = recentDays(NAV_DAYS);
  const today = days[days.length - 1];
  let rows;
  let players = null;
  try {
    rows = await readDays(days);
    if (rows !== null) players = await readPlayerCount();
  } catch (err) {
    return json(res, 502, { error: 'store_unavailable', detail: reason(err) });
  }
  const empty = rows === null;
  return json(res, 200, {
    today,
    store: storeKind(),
    configured: !empty,
    allTime: { players },
    days: empty ? days.map((day) => ({ day, visitors: 0, rounds: 0, accounts: 0 })) : rows
  });
}
