// Records real gameplay from the running game in headless Chromium.
// The canvas is captured in-page with captureStream + MediaRecorder, so no
// frame ever crosses the CDP bridge: the only transfer is the finished clip.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const URL_BASE = process.env.GAME_URL || 'http://127.0.0.1:5199/';
const OUT = process.env.OUT_DIR || 'tools/shorts/takes';

const ARGS = [
  '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required',
  '--disable-gpu-sandbox', '--mute-audio'
];

// Every take is one bot match on one map, filmed from the player's shoulder
// with a scripted run of inputs so the footage has movement, aiming and throws.
const TAKES = JSON.parse(process.env.TAKES || '[]');

function log(...a) { console.log(new Date().toISOString().slice(11, 19), ...a); }

const browser = await chromium.launch({ args: ARGS });
fs.mkdirSync(OUT, { recursive: true });

for (const take of TAKES) {
  const t0 = Date.now();
  const page = await browser.newPage({ viewport: { width: take.w || 960, height: take.h || 540 } });
  page.on('pageerror', (e) => log('PAGEERROR', String(e).slice(0, 160)));
  try {
    await page.goto(`${URL_BASE}?debug&map=${take.map || 'arena'}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForFunction(() => !!window.__sbw, null, { timeout: 120000 });
    log('loaded', take.id, Date.now() - t0, 'ms');

    // Enter a hosted match: bots fill every open slot on both teams.
    await page.evaluate(() => window.__sbw.startRide());
    await page.waitForFunction(() => !!window.__sbw.G.session, null, { timeout: 120000 });

    // Debug builds only take input without a real pointer lock; this flag is
    // exactly for captures like this one.
    await page.evaluate(() => { window.__sbw.forceInput = true; });

    // The hosted match opens on the READY card; that button starts the round.
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => /START MATCH|RESUME/i.test(b.textContent || ''));
      btn?.click();
      window.__sbw.G.mode = 'playing';
    });

    // Wait for a live round - the countdown runs 4.5 s.
    await page.waitForFunction(() => window.__sbw.G.phase === 'live', null, { timeout: 90000 }).catch(() => {});
    log('live', take.id, Date.now() - t0, 'ms');

    // Start the in-page recorder.
    await page.evaluate(({ fps, mbps }) => {
      const canvas = window.__sbw.renderer.domElement;
      const stream = canvas.captureStream(fps);
      const types = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
      const mimeType = types.find((t) => MediaRecorder.isTypeSupported(t)) || '';
      const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: mbps });
      const chunks = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      window.__rec = {
        rec,
        stop: () => new Promise((resolve) => {
          rec.onstop = async () => {
            const blob = new Blob(chunks, { type: 'video/webm' });
            const buf = new Uint8Array(await blob.arrayBuffer());
            let s = '';
            for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode.apply(null, buf.subarray(i, i + 8192));
            resolve({ b64: btoa(s), type: mimeType, frames: rec.videoBitsPerSecond });
          };
          rec.stop();
        })
      };
      rec.start(1000);
    }, { fps: take.fps || 30, mbps: take.mbps || 8000000 });

    // Scripted performance: run, strafe, aim around, charge and throw.
    const script = take.script || 'runthrow';
    const seconds = take.seconds || 8;
    const started = Date.now();
    if (script === 'runthrow') {
      await page.evaluate(() => { const G = window.__sbw.G; G.keys.add('KeyW'); G.sprintToggle = true; });
      for (let i = 0; i < seconds * 2; i++) {
        const t = (Date.now() - started) / 1000;
        await page.evaluate((t) => {
          const G = window.__sbw.G;
          // sweep the view so the camera pans over the fight instead of staring
          G.yaw = Math.sin(t * 0.9) * 0.55;
          G.pitch = Math.sin(t * 0.5) * 0.08;
          G.keys.delete('KeyA'); G.keys.delete('KeyD');
          if (Math.floor(t) % 4 === 1) G.keys.add('KeyA');
          if (Math.floor(t) % 4 === 3) G.keys.add('KeyD');
        }, t);
        await page.waitForTimeout(500);
      }
      await page.evaluate(() => { window.__sbw.G.keys.clear(); });
    }

    const res = await page.evaluate(() => window.__rec.stop());
    const file = path.join(OUT, `${take.id}.webm`);
    fs.writeFileSync(file, Buffer.from(res.b64, 'base64'));
    log('saved', file, (fs.statSync(file).size / 1e6).toFixed(2) + 'MB', res.type, ((Date.now() - t0) / 1000).toFixed(0) + 's');
  } catch (err) {
    log('FAILED', take.id, String(err).slice(0, 300));
  } finally {
    await page.close().catch(() => {});
  }
}
await browser.close();
