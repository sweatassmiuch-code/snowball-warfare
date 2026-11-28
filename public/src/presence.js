// Presence without a server: one browser per site claims a fixed PeerJS id and
// relays who is playing on which map. The public peerjs signalling service is
// already used for matches, so this adds no new backend or account.
//
// Protocol (registry ← clients):
//   { t: 'presence', session, map, players }   map = null while in the menu
//   { t: 'counts', counts: { mapId: n } }      broadcast by the registry
const PeerCtor = (...args) => new window.Peer(...args);
const BEAT_MS = 4000;
const STALE_MS = 15000;
const SOFT_LIMIT = 16;

function registryId() {
  let h = 2166136261;
  for (const ch of location.hostname) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return 'sd-presence-v1-' + (h >>> 0).toString(36);
}

export function createPresence({ onCounts, onMode } = {}) {
  const REG = registryId();
  const session = Math.random().toString(36).slice(2, 10);
  const jitter = () => 700 + Math.floor(Math.random() * 900);

  let mapId = null;
  let players = 0;
  let mode = 'starting';
  let lastError = '';
  let closed = false;
  let peer = null;
  let conn = null;
  let beatTimer = null;
  let staleTimer = null;
  let countsAt = 0;
  let retryTimer = null;
  let publishTimer = null;
  let counts = {};
  const entries = new Map();   // registry only: session -> { map, players, at }
  const regConns = new Set();  // registry only

  function setMode(next) {
    if (mode === next) return;
    mode = next;
    onMode?.(mode);
  }

  function emit(next) {
    counts = next && typeof next === 'object' ? next : {};
    onCounts?.(counts);
  }

  function send() {
    if (mode !== 'client' || !conn?.open) return;
    try { conn.send({ t: 'presence', session, map: mapId, players }); } catch {}
  }

  function localEntry() {
    return { map: mapId, players, at: Date.now() };
  }

  function computeCounts() {
    const out = {};
    const now = Date.now();
    for (const [key, e] of entries) {
      if (now - e.at > STALE_MS) { entries.delete(key); continue; }
      if (!e.map) continue;
      out[e.map] = Math.min(SOFT_LIMIT, (out[e.map] || 0) + Math.max(0, e.players | 0));
    }
    return out;
  }

  function publish() {
    if (mode !== 'registry') return;
    entries.set('local:' + session, localEntry());
    const next = computeCounts();
    emit(next);
    for (const c of regConns) {
      if (c.open) { try { c.send({ t: 'counts', counts: next }); } catch {} }
    }
  }

  function clearTimers() {
    clearInterval(beatTimer); beatTimer = null;
    clearInterval(staleTimer); staleTimer = null;
    clearInterval(publishTimer); publishTimer = null;
    clearTimeout(retryTimer); retryTimer = null;
  }

  function dropPeer() {
    try { conn?.close(); } catch {}
    conn = null;
    try { peer?.destroy(); } catch {}
    peer = null;
    regConns.clear();
    entries.clear();
    clearTimers();
  }

  function retry(ms, claimNext = false) {
    if (closed) return;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      if (closed) return;
      if (claimNext) claim();
      else startClient();
    }, ms);
  }

  function accept(connIn) {
    regConns.add(connIn);
    let key = null;
    connIn.on('data', (msg) => {
      if (!msg || msg.t !== 'presence') return;
      key = String(msg.session || '').slice(0, 24);
      if (!key) return;
      entries.set(key, {
        map: typeof msg.map === 'string' ? msg.map : null,
        players: Math.max(0, Math.min(8, msg.players | 0)),
        at: Date.now()
      });
      publish();
    });
    const drop = () => {
      regConns.delete(connIn);
      if (key) entries.delete(key);
      publish();
    };
    connIn.on('close', drop);
    connIn.on('error', drop);
  }

  function claim() {
    if (closed) return;
    dropPeer();
    setMode('starting');
    let p;
    try { p = PeerCtor(REG, { debug: 0 }); } catch (e) { lastError = 'claim-ctor:' + e.message; setMode('offline'); retry(3000); return; }
    peer = p;
    let opened = false;
    const timeout = setTimeout(() => {
      if (opened || closed) return;
      lastError = 'claim-timeout';
      try { p.destroy(); } catch {}
      setMode('offline');
      retry(jitter());
    }, 8000);

    p.on('open', () => {
      opened = true;
      clearTimeout(timeout);
      if (closed) return;
      setMode('registry');
      p.on('connection', accept);
      entries.set('local:' + session, localEntry());
      publish();
      publishTimer = setInterval(publish, 3000);
    });
    p.on('error', (err) => {
      clearTimeout(timeout);
      if (closed) return;
      lastError = 'claim:' + (err?.type || 'error') + ':' + (err?.message || '');
      if (err?.type === 'unavailable-id') {
        dropPeer();
        startClient();
      } else if (err?.type === 'network' || err?.type === 'server-error' || err?.type === 'socket-error') {
        setMode('offline');
        retry(2500, true);
      }
    });
    p.on('disconnected', () => { try { p.reconnect(); } catch {} });
  }

  function connect() {
    if (closed || !peer?.open) return;
    let c;
    try { c = peer.connect(REG, { reliable: true }); } catch { retry(jitter(), true); return; }
    conn = c;
    let opened = false;
    const timeout = setTimeout(() => {
      if (opened || closed) return;
      lastError = 'connect-timeout';
      try { c.close(); } catch {}
      retry(jitter(), true);
    }, 9000);

    c.on('open', () => {
      opened = true;
      clearTimeout(timeout);
      if (closed) return;
      setMode('client');
      send();
      clearInterval(beatTimer);
      beatTimer = setInterval(send, BEAT_MS);
      clearInterval(staleTimer);
      staleTimer = setInterval(() => {
        if (closed) return;
        if (mode === 'client' && countsAt && Date.now() - countsAt > 12000) {
          countsAt = 0;
          emit({});
          // The registry may have vanished without closing our data channel.
          // Try to take over; if its id is still held we simply reconnect.
          retry(1500, true);
        }
      }, 3000);
    });
    c.on('data', (msg) => {
      if (msg && msg.t === 'counts') { countsAt = Date.now(); emit(msg.counts); }
    });
    const lost = () => {
      if (closed) return;
      lastError = 'connection-lost';
      clearInterval(beatTimer); beatTimer = null;
      clearInterval(staleTimer); staleTimer = null;
      countsAt = 0;
      conn = null;
      emit({});
      setMode('offline');
      retry(jitter(), true);
    };
    c.on('close', lost);
    c.on('error', lost);
  }

  function startClient() {
    if (closed) return;
    dropPeer();
    setMode('starting');
    let p;
    try { p = PeerCtor({ debug: 0 }); } catch (e) { lastError = 'client-ctor:' + e.message; setMode('offline'); retry(3000); return; }
    peer = p;
    p.on('open', () => { if (!closed) connect(); });
    p.on('error', (err) => {
      if (closed) return;
      const type = err?.type || '';
      lastError = 'client:' + type + ':' + (err?.message || '');
      if (type === 'peer-unavailable') { setMode('offline'); retry(jitter(), true); }
      else if (type === 'network' || type === 'server-error' || type === 'socket-error') {
        setMode('offline');
        retry(2500, true);
      }
    });
    p.on('disconnected', () => { try { p.reconnect(); } catch {} });
  }

  function start() {
    if (!closed) claim();
  }

  function setState(nextMap, nextPlayers) {
    const map = typeof nextMap === 'string' && nextMap ? nextMap : null;
    const n = Math.max(0, Math.min(8, Math.round(Number(nextPlayers) || 0)));
    if (map === mapId && n === players) return;
    mapId = map;
    players = n;
    if (mode === 'registry') publish();
    else send();
  }

  function stop() {
    if (closed) return;
    closed = true;
    dropPeer();
    setMode('offline');
  }

  return {
    start,
    stop,
    setState,
    get mode() { return mode; },
    get counts() { return counts; },
    get lastError() { return lastError; }
  };
}
