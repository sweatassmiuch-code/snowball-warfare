// ---------------------------------------------------------------------------
// Instant replay.
//
// Every live frame pushes a compact snapshot of the match into a ring buffer.
// Replay then stops the simulation and re-applies those snapshots to a set of
// ghost characters, so the same moment can be watched again from any angle:
// the recorded first-person view, a chase cam, a slow orbit or a side track.
//
// Controls:  R toggle   C camera   SPACE pause   ←/→ scrub   X speed
// ---------------------------------------------------------------------------
import { createCharacter } from './character.js';

const REC_FPS = 30;
const MAX_SECONDS = 22;
const MAX_FRAMES = REC_FPS * MAX_SECONDS;
const VIEWS = ['POV', 'CHASE', 'ORBIT', 'SIDE'];
const SPEEDS = [0.25, 0.5, 1];

export function createReplay({ scene, camera, G, effects, viewmodel, teamColorIdx, teamLook, getSelfLook, getSelfTeam, canUse }) {
  // Gated feature: only the build's owner account gets the recorder and keys.
  const permitted = () => (typeof canUse === 'function' ? canUse() === true : true);
  const frames = [];
  const ghosts = new Map();
  const balls = new Map();
  let recT = 0;
  let acc = 0;
  let open = false;

  const st = {
    active: false,
    playing: true,
    t: 0,
    speed: 0.5,
    view: 2,
    ready: false
  };

  // ---- UI ---------------------------------------------------------------
  const style = document.createElement('style');
  style.textContent = `
    body.replay-on #topbar, body.replay-on #bottomBar, body.replay-on #chargeWrap,
    body.replay-on #radio, body.replay-on #teamHud, body.replay-on #toast,
    body.replay-on #scoreboard, body.replay-on #crosshair { opacity: 0 !important; pointer-events: none !important; }
    #replayBar { position: fixed; left: 50%; bottom: 26px; transform: translateX(-50%); display: none;
      width: max-content; max-width: 94vw;
      align-items: center; gap: 16px; padding: 12px 22px; border-radius: 999px;
      background: rgba(8,17,32,.74); border: 1px solid rgba(120,190,255,.32);
      color: #cfe2ff; font: 600 13px/1 "Barlow Condensed", system-ui, sans-serif;
      letter-spacing: 2.4px; z-index: 60; white-space: nowrap; }
    body.replay-on #replayBar { display: flex; }
    #replayBar b { color: #fff; font-weight: 700; }
    #replayBar i { color: #4FC3F7; font-style: normal; font-weight: 700; }
    #replayBar em { color: #7f97b8; font-style: normal; }
    #replayBar .on { color: #E0584C; }
  `;
  document.head.appendChild(style);

  const bar = document.createElement('div');
  bar.id = 'replayBar';
  document.body.appendChild(bar);

  function paintBar() {
    const keys = 'C CAM · SPACE PAUSE · ←/→ SCRUB · X SPEED · R EXIT';
    bar.textContent = '● REPLAY  ' + VIEWS[st.view] + '  ' + st.speed + '×'
      + (st.playing ? '' : '  PAUSED') + '  ·  ' + keys;
  }

  // ---- recording --------------------------------------------------------
  function snapshot() {
    const me = {
      x: +G.pos.x.toFixed(2), y: +G.pos.y.toFixed(2), z: +G.pos.z.toFixed(2),
      y: +G.yaw.toFixed(3), p: +G.pitch.toFixed(3), d: G.dead ? 1 : 0
    };
    const r = [];
    for (const [id, rm] of G.remotes) {
      const p = rm.ch && rm.ch.root.position;
      if (!p) continue;
      const anim = rm.ch && rm.ch.lastAnim != null ? rm.ch.lastAnim : 0;
      r.push({
        id, x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2),
        y: +rm.yaw.toFixed(3), p: +rm.pitch.toFixed(3),
        a: anim | 0, d: rm.dead ? 1 : 0
      });
    }
    const b = [];
    for (const [id, pr] of G.projectiles) {
      b.push({ id, x: +pr.p.x.toFixed(2), y: +pr.p.y.toFixed(2), z: +pr.p.z.toFixed(2) });
    }
    return { t: recT, me, r, b };
  }

  function record(dt) {
    if (!permitted() || !G.session) return;
    recT += dt;
    acc += dt;
    const step = 1 / REC_FPS;
    while (acc >= step) {
      acc -= step;
      frames.push(snapshot());
      if (frames.length > MAX_FRAMES) frames.shift();
    }
    open = frames.length > 1;
  }

  // ---- ghosts -----------------------------------------------------------
  function ghostFor(id) {
    let g = ghosts.get(id);
    if (g) return g;
    const isMe = id === '__me';
    const info = isMe ? null : (G.roster.get(id) || {});
    const team = isMe ? (getSelfTeam() || '') : (info.team || '');
    const look = isMe ? getSelfLook() : info.look;
    const ch = createCharacter(teamColorIdx(team, id), teamLook(team, look));
    ch.root.visible = false;
    scene.add(ch.root);
    g = { ch };
    ghosts.set(id, g);
    return g;
  }

  function pose(g, s, dt) {
    g.ch.root.position.set(s.x, s.y, s.z);
    g.ch.update(dt, {
      yaw: s.y, pitch: s.p,
      moving: s.a === 1 || s.a === 2 || s.a === 4,
      sprinting: s.a === 2,
      crouching: s.a === 3 || s.a === 4,
      sliding: s.a === 5,
      dead: !!s.d
    });
  }

  function ballMesh(id) {
    let m = balls.get(id);
    if (!m) {
      m = effects.createBallMesh();
      m.visible = false;
      scene.add(m);
      balls.set(id, m);
    }
    return m;
  }

  function clearGhosts() {
    for (const [, g] of ghosts) { scene.remove(g.ch.root); }
    ghosts.clear();
    for (const [, m] of balls) scene.remove(m);
    balls.clear();
  }

  // ---- playback ---------------------------------------------------------
  function duration() {
    if (frames.length < 2) return 0;
    return frames[frames.length - 1].t - frames[0].t;
  }

  function sample(t) {
    const f0 = frames[0];
    const rel = t - (f0 ? f0.t : 0);
    const idx = Math.max(0, Math.min(frames.length - 1, Math.round(rel * REC_FPS)));
    return { a: frames[idx], b: frames[Math.min(idx + 1, frames.length - 1)], k: 0 };
  }

  function lerp(a, b, k) { return a + (b - a) * k; }
  function lerpAng(a, b, k) {
    let d = b - a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return a + d * k;
  }

  function blendState(a, b, k) {
    const out = [];
    const map = new Map();
    for (const s of a.r) map.set(s.id, { ...s });
    for (const s of b.r) {
      const prev = map.get(s.id);
      if (prev) {
        prev.x = lerp(prev.x, s.x, k); prev.y = lerp(prev.y, s.y, k); prev.z = lerp(prev.z, s.z, k);
        prev.y = lerpAng(prev.y === undefined ? s.y : prev.y, s.y, k);
        prev.p = lerp(prev.p, s.p, k); prev.d = s.d; prev.a = k > 0.5 ? s.a : prev.a;
      } else map.set(s.id, { ...s });
    }
    for (const s of map.values()) out.push(s);
    const me = {
      x: lerp(a.me.x, b.me.x, k), y: lerp(a.me.y, b.me.y, k), z: lerp(a.me.z, b.me.z, k),
      y: lerpAng(a.me.y, b.me.y, k), p: lerp(a.me.p, b.me.p, k), d: b.me.d
    };
    const bmap = new Map();
    for (const s of a.b) bmap.set(s.id, { ...s });
    for (const s of b.b) {
      const prev = bmap.get(s.id);
      if (prev) { prev.x = lerp(prev.x, s.x, k); prev.y = lerp(prev.y, s.y, k); prev.z = lerp(prev.z, s.z, k); }
      else bmap.set(s.id, { ...s });
    }
    return { me, r: out, b: [...bmap.values()] };
  }

  function applyFrame(dt) {
    const { a, b, k } = sample(st.t);
    const s = blendState(a, b, k);

    const seen = new Set();
    for (const r of s.r) {
      const g = ghostFor(r.id);
      pose(g, r, dt);
      g.ch.root.visible = true;
      seen.add(r.id);
    }
    for (const [id, g] of ghosts) {
      if (id !== '__me' && !seen.has(id)) g.ch.root.visible = false;
    }

    const me = ghostFor('__me');
    pose(me, s.me, dt);
    me.ch.root.visible = st.view !== 0 && !s.me.d;

    const live = new Set();
    for (const b of s.b) {
      const m = ballMesh(b.id);
      m.position.set(b.x, b.y, b.z);
      m.visible = true;
      live.add(b.id);
    }
    for (const [id, m] of balls) if (!live.has(id)) m.visible = false;

    updateCamera(s, dt);
  }

  function updateCamera(s, dt) {
    const me = s.me;
    let enemy = null, best = 1e9;
    for (const r of s.r) {
      const d = Math.hypot(r.x - me.x, r.z - me.z);
      if (d < best) { best = d; enemy = r; }
    }
    const tgt = enemy ? { x: enemy.x, y: enemy.y, z: enemy.z } : { x: me.x, y: me.y, z: me.z };

    if (st.view === 0) {
      camera.position.set(me.x, me.y + 1.62, me.z);
      camera.rotation.set(me.p, me.y, 0, 'YXZ');
      camera.fov = 78;
      camera.updateProjectionMatrix();
      return;
    }

    const mx = (me.x + tgt.x) / 2;
    const my = (me.y + tgt.y) / 2 + 1.1;
    const mz = (me.z + tgt.z) / 2;
    let px, py, pz, tx, ty, tz;

    if (st.view === 1) {
      const fx = -Math.sin(me.y), fz = -Math.cos(me.y);
      px = me.x - fx * 4.6; py = me.y + 2.25; pz = me.z - fz * 4.6;
      tx = me.x + fx * 1.2; ty = me.y + 1.35; tz = me.z + fz * 1.2;
    } else if (st.view === 2) {
      const ang = 0.7 + st.t * 0.55;
      px = mx + Math.cos(ang) * 9.6;
      pz = mz + Math.sin(ang) * 9.6;
      py = my + 2.3 + Math.sin(st.t * 0.4) * 0.5;
      tx = mx; ty = my; tz = mz;
    } else {
      let dx = tgt.x - me.x, dz = tgt.z - me.z;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len; dz /= len;
      px = mx - dz * 8.2; py = my + 0.35; pz = mz + dx * 8.2;
      tx = mx; ty = my; tz = mz;
    }

    camera.position.set(px, py, pz);
    camera.lookAt(tx, ty, tz);
    camera.fov = st.view === 2 ? 52 : 62;
    camera.updateProjectionMatrix();
  }

  // ---- public -----------------------------------------------------------
  function start(at = null) {
    if (!permitted() || !open || st.active) return false;
    st.active = true;
    st.playing = true;
    st.t = at == null ? Math.max(0, duration() - 4) : at;
    st.t = Math.max(0, Math.min(duration(), st.t));
    document.body.classList.add('replay-on');
    for (const [, r] of G.remotes) if (r.ch) r.ch.root.visible = false;
    for (const [, pr] of G.projectiles) pr.mesh.visible = false;
    if (viewmodel) viewmodel.setVisible(false);
    G.keys.clear();
    paintBar();
    return true;
  }

  function stop() {
    if (!st.active) return false;
    st.active = false;
    document.body.classList.remove('replay-on');
    for (const [, r] of G.remotes) if (r.ch) r.ch.root.visible = !r.dead;
    for (const [, pr] of G.projectiles) pr.mesh.visible = true;
    clearGhosts();
    if (viewmodel) viewmodel.setVisible(true);
    camera.fov = gameFov;
    camera.updateProjectionMatrix();
    return true;
  }

  const gameFov = camera.fov;

  function update(dt) {
    if (!st.active) return;
    if (st.playing) {
      st.t += dt * st.speed;
      const d = duration();
      if (st.t >= d) st.t = 0;
    }
    applyFrame(dt);
  }

  function setView(i) {
    st.view = ((i % VIEWS.length) + VIEWS.length) % VIEWS.length;
    paintBar();
  }

  function cycleSpeed() {
    const i = SPEEDS.indexOf(st.speed);
    st.speed = SPEEDS[(i + 1) % SPEEDS.length];
    paintBar();
  }

  function seek(d) {
    st.t = Math.max(0, Math.min(duration(), st.t + d));
    paintBar();
  }

  // ---- keys -------------------------------------------------------------
  window.addEventListener('keydown', (e) => {
    if (e.repeat || !permitted()) return;
    const code = e.code;
    if (code === 'KeyR' && !G.session?.isTyping) {
      e.preventDefault();
      if (st.active) stop(); else start();
      return;
    }
    if (!st.active) return;
    if (code === 'KeyC') { e.preventDefault(); setView(st.view + 1); }
    else if (code === 'Space') { e.preventDefault(); st.playing = !st.playing; paintBar(); }
    else if (code === 'ArrowLeft') { e.preventDefault(); seek(-0.2); }
    else if (code === 'ArrowRight') { e.preventDefault(); seek(0.2); }
    else if (code === 'KeyX') { e.preventDefault(); cycleSpeed(); }
    else if (code === 'Escape') { e.preventDefault(); stop(); }
  }, true);

  return {
    record,
    update,
    start,
    stop,
    setView,
    setSpeed: (s) => { st.speed = s; paintBar(); },
    seek,
    setTime: (t) => { st.t = Math.max(0, Math.min(duration(), t)); },
    setPlaying: (v) => { st.playing = !!v; paintBar(); },
    get allowed() { return permitted(); },
    get active() { return st.active; },
    get view() { return st.view; },
    get views() { return VIEWS.slice(); },
    get t() { return st.t; },
    get duration() { return duration(); },
    get frameCount() { return frames.length; },
    get recording() { return open; },
    clear: () => { frames.length = 0; recT = 0; open = false; }
  };
}
