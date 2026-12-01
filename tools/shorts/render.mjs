// Renders real gameplay frame-by-frame from the running game.
//
// The VM has no GPU: the game's own loop runs at ~1 fps here. So the loop is
// stopped and the frame is driven by hand with __sbw.step(1/30). Simulation
// time therefore advances exactly one video frame per step, which gives real
// gameplay at real speed no matter how slow the software renderer is.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const ARGS = [
  '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required',
  '--disable-gpu-sandbox', '--mute-audio'
];
const W = Number(process.env.W || 800);
const H = Number(process.env.H || 450);
const FPS = 30;
const OUT = process.env.OUT_DIR || 'tools/shorts/frames';
const GAME = process.env.GAME_URL || 'http://127.0.0.1:5199/';

function log(...a) { console.log(new Date().toISOString().slice(11, 19), ...a); }

export async function renderClip(browser, clip) {
  const dir = path.join(OUT, clip.id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));
  try {
    await page.goto(`${GAME}?debug&map=${clip.map || 'arena'}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForFunction(() => !!window.__sbw, null, { timeout: 150000 });

    // Let the boot finish on its own frames before taking the loop over.
    await page.waitForTimeout(2500);

    // Host a match. Bots fill every open slot, so there is always a fight.
    await page.evaluate((mode) => {
      if (mode && window.__sbw.setMode) window.__sbw.setMode(mode);
      window.__sbw.startRide();
    }, clip.mode || null);
    await page.waitForFunction(() => !!window.__sbw.G.session, null, { timeout: 150000 });

    // Quality knobs that keep the look but make the software renderer viable.
    await page.evaluate(() => {
      const s = window.__sbw;
      s.forceInput = true;
      s.renderer.setPixelRatio(1);
      s.renderer.setSize(innerWidth, innerHeight, false);
      s.G.lowFx = true;
      try { s.renderer.shadowMap.enabled = false; } catch {}
      const btn = [...document.querySelectorAll('button')].find((b) => /START MATCH|RESUME/i.test(b.textContent || ''));
      btn?.click();
      s.G.mode = 'playing';
    });

    // Skip the 4.5 s countdown card: jump straight into the live round.
    await page.evaluate(() => {
      const s = window.__sbw;
      s.G.phase = 'live';
      s.G.phaseEnds = 0;
      s.G.mode = 'playing';
      s.G.roundTime = 120000;
      for (let i = 0; i < 8; i++) s.step(1 / 30);
    });

    // Freeze the built-in loop: from here on every rendered frame is ours.
    await page.evaluate(() => { window.requestAnimationFrame = () => 0; });

    const frames = clip.seconds * FPS;
    let captured = 0;
    while (captured < frames) {
      const chunk = Math.min(20, frames - captured);
      const batch = await page.evaluate(({ n, fps, w, q, style }) => {
        const s = window.__sbw;
        const canvas = document.querySelector('#game');
        const out = [];
        for (let k = 0; k < n; k++) {
          const t = (window.__f = (window.__f || 0) + 1) / fps;
          const G = s.G;
          // Chase camera: keep the player a few metres off the nearest enemy so
          // the frame always holds action instead of empty snow.
          let best = null, bd = 1e9;
          for (const [id, pl] of G.session.sim.players) {
            if (id === G.selfId || pl.dead) continue;
            const d = Math.hypot(pl.pos.x - G.pos.x, pl.pos.z - G.pos.z);
            if (d < bd) { bd = d; best = pl; }
          }
          if (best) {
            if (bd > 16) {
              // drift along behind the enemy instead of teleporting
              const ang = Math.atan2(G.pos.x - best.pos.x, G.pos.z - best.pos.z);
              const want = 11;
              G.pos.x = best.pos.x + Math.sin(ang) * want;
              G.pos.z = best.pos.z + Math.cos(ang) * want;
            }
            const aim = Math.atan2(best.pos.x - G.pos.x, best.pos.z - G.pos.z);
            G.yaw = aim + Math.PI + Math.sin(t * 0.9) * 0.22;
            G.pitch = Math.sin(t * 0.6) * 0.05;
          }
          G.keys.clear();
          if (style !== 'still') G.keys.add('KeyW');
          if (Math.floor(t * 2) % 6 === 0) G.keys.add('KeyA');
          if (Math.floor(t * 2) % 6 === 3) G.keys.add('KeyD');
          // Throw every couple of seconds: real snowballs, real splats.
          if (Math.abs(t % 2.1) < 1 / fps) {
            canvas?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
          } else if (Math.abs(t % 2.1 - 0.55) < 1 / fps) {
            canvas?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
          }
          s.step(1 / fps);
          out.push(s.__cap ? s.__cap(w, q) : window.__capture(w, q));
        }
        return out;
      }, { n: chunk, fps: FPS, w: W, q: 0.85, style: clip.style || 'run' });

      for (const dataUrl of batch) {
        const b64 = dataUrl.split(',')[1];
        fs.writeFileSync(path.join(dir, `f_${String(captured).padStart(4, '0')}.jpg`), Buffer.from(b64, 'base64'));
        captured++;
      }
      if (captured % 60 === 0 || captured === frames) log(clip.id, captured + '/' + frames);
    }
    log('done', clip.id, frames, 'frames', errors.length ? 'errors: ' + errors[0] : '');
    return { id: clip.id, dir, frames };
  } finally {
    await page.close().catch(() => {});
  }
}

// Worker pool: one browser per core slot, clips handed out as they free up.
const clips = JSON.parse(process.env.CLIPS || '[]');
const WORKERS = Math.max(1, Math.min(Number(process.env.WORKERS || 3), clips.length || 1));
if (clips.length) {
  const queue = [...clips];
  const done = [];
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    const browser = await chromium.launch({ args: ARGS });
    while (queue.length) {
      const clip = queue.shift();
      try { done.push(await renderClip(browser, clip)); }
      catch (e) { log('FAILED', clip.id, String(e).slice(0, 240)); }
    }
    await browser.close();
  }));
  log('rendered', done.length, 'of', clips.length);
  fs.writeFileSync('tools/shorts/rendered.json', JSON.stringify(done, null, 2));
}
