// Minimal static file server for local development.
// Usage: npm start  →  http://localhost:5173
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { handleStats, handleTrack } from './lib/stats-api.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 5173;

// The two stats endpoints normally live as Vercel functions in api/. Locally
// they run here too, counting into a JSON file and answering to the throwaway
// key "dev", so the page can be used without any account.
process.env.STATS_LOCAL_FILE ||= path.join(__dirname, '.stats', 'local.json');
process.env.STATS_KEY ||= 'dev';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const API = { '/api/track': handleTrack, '/api/stats': handleStats };

const server = http.createServer((req, res) => {
  let pathname = '/';
  try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch {}
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    const route = API[pathname];
    if (!route) { res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' }); res.end('{"error":"not_found"}'); return; }
    route(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end('{"error":"server"}');
    });
    return;
  }
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.normalize(path.join(ROOT, pathname));
  if (!filePath.startsWith(ROOT)) { res.writeHead(403); res.end('Forbidden'); return; }

  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(data);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n  ❄  SNOWDOWN — local');
  console.log(`  →  http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) console.log(`  →  http://${i.address}:${PORT}`);
    }
  }
  console.log(`  →  stats: http://localhost:${PORT}/stats.html  (key: ${process.env.STATS_KEY})`);
  console.log('');
});
