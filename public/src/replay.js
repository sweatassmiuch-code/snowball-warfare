// ---------------------------------------------------------------------------
// Instant replay.
//
// Every live frame pushes a compact snapshot of the match into a ring buffer
// that starts with the round. Replay freezes the simulation and re-applies the
// snapshots to ghost characters, so the same moment can be watched again from
// any angle: gameplay POV, follow, a long lens or an orbit, plus a video grab.
//
// Keys:  R toggle · SPACE play · ←/→ skip · S slow-mo · C camera · H hide UI
// ---------------------------------------------------------------------------
import { createCharacter } from './character.js';

const REC_FPS = 30;
const MAX_SECONDS = 300;
const MAX_FRAMES = REC_FPS * MAX_SECONDS;
const SPEEDS = [1, 0.5, 0.25];
const VIEWS = ['GAMEPLAY', 'FOLLOW', 'LENS', 'ORBIT', 'AUTO'];

export function createReplay({ getScene, getCanvas, getRenderer, makeThumbTarget, camera, G, effects, viewmodel, teamColorIdx, teamLook, getSelfLook, getSelfTeam, terrainAt, canUse }) {
  // Gated feature: only the build's owner account gets the recorder and keys.
  const permitted = () => (typeof canUse === 'function' ? canUse() === true : true);
  // The park builder swaps THREE.Scene out when a map loads, so always ask for
  // the scene that is actually being rendered right now.
  const scene = () => getScene();
  const frames = [];
  const ghosts = new Map();
  const balls = new Map();
  let recT = 0;
  let acc = 0;
  let open = false;
  const baseFov = camera.fov;

  const st = {
    active: false,
    playing: true,
    t: 0,
    speed: 1,
    view: 4,
    uiHidden: false,
    filming: false
  };

  // ---- UI ---------------------------------------------------------------
  const style = document.createElement('style');
  style.textContent = `
    body.replay-on #topbar, body.replay-on #bottomBar, body.replay-on #chargeWrap,
    body.replay-on #radio, body.replay-on #teamHud, body.replay-on #toast,
    body.replay-on #scoreboard, body.replay-on #crosshair, body.replay-on #whiteoutHud
      { opacity: 0 !important; pointer-events: none !important; }

    #replayChip, #replayHint, #replayPanel { display: none; }
    body.replay-on #replayChip { display: flex; }
    body.replay-on #replayHint { display: block; }
    body.replay-on #replayPanel { display: block; }
    body.replay-on.replay-clean #replayChip,
    body.replay-on.replay-clean #replayHint,
    body.replay-on.replay-clean #replayPanel { display: none; }

    #replayChip { position: fixed; left: 18px; top: 16px; align-items: center; gap: 8px;
      padding: 8px 14px; border-radius: 6px; background: rgba(20,20,20,.92);
      color: #f2f2f2; font: 600 12px/1 ui-monospace, "Barlow Condensed", monospace !important;
      letter-spacing: 2.5px; z-index: 70; }
    #replayChip b { color: #E0584C; font-size: 13px; }

    #replayHint { position: fixed; left: 50%; bottom: 168px; transform: translateX(-50%);
      padding: 9px 16px; border-radius: 5px; background: rgba(16,16,16,.92);
      color: #d6d6d6; font: 500 11px/1 ui-monospace, "Barlow Condensed", monospace !important;
      letter-spacing: 2px; white-space: nowrap; z-index: 70; }

    #replayPanel { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%);
      width: min(1480px, 92vw); padding: 14px 16px 12px; border-radius: 10px;
      background: rgba(26,26,26,.96); border: 1px solid rgba(255,255,255,.07);
      box-shadow: 0 18px 50px rgba(0,0,0,.45); z-index: 71;
      font-family: ui-monospace, SFMono-Regular, Menlo, "Barlow Condensed", monospace !important;
      color: #cfcfcf; font-size: 12px !important; line-height: 1.2 !important; }

    #replayPanel .r1 { display: flex; align-items: center; gap: 16px; }
    #replayPanel .thumb { width: 62px; height: 62px; border-radius: 8px; background: #1b1b1b;
      flex: 0 0 auto; display: block; }
    #replayPanel .track { position: relative; flex: 1 1 auto; height: 34px; display: flex; align-items: center; }
    #replayPanel .track::before { content: ""; position: absolute; left: 0; right: 0; height: 3px; border-radius: 2px; background: #4a4a4a; }
    #replayPanel .fill { position: absolute; left: 0; height: 3px; border-radius: 2px; background: #fff; }
    #replayPanel .knob { position: absolute; top: 50%; width: 13px; height: 13px; margin: -6.5px 0 0 -6.5px;
      border-radius: 50%; background: #fff; box-shadow: 0 0 0 3px rgba(255,255,255,.12); }
    #replayPanel .time { flex: 0 0 auto; font-size: 12px !important; letter-spacing: 1px; color: #bdbdbd !important;
      font-family: inherit !important; white-space: nowrap; }

    #replayPanel .r2 { display: flex; align-items: center; gap: 10px; margin-top: 12px; }
    #replayPanel button { font: 600 11px/1 ui-monospace, "Barlow Condensed", monospace !important; letter-spacing: 1.6px;
      color: #cfcfcf !important; background: transparent !important; border: 0 !important;
      padding: 9px 12px !important; border-radius: 5px; cursor: pointer; text-transform: none !important; }
    #replayPanel button:hover { background: rgba(255,255,255,.08) !important; color: #fff !important; }
    #replayPanel button.on { background: #f2f2f2 !important; color: #111 !important; }
    #replayPanel .speeds, #replayPanel .views, #replayPanel .acts { display: flex; align-items: center; gap: 2px; }
    #replayPanel .views { margin-left: 10px; }
    #replayPanel .acts { margin-left: auto; }
    #replayPanel .acts button { border: 1px solid rgba(255,255,255,.18); }
  `;
  document.head.appendChild(style);

  const chip = document.createElement('div');
  chip.id = 'replayChip';
  chip.innerHTML = '<b>●</b> REPLAY';
  document.body.appendChild(chip);

  const hint = document.createElement('div');
  hint.id = 'replayHint';
  hint.textContent = 'SPACE PLAY · ←→ SKIP · S SLOW-MO · C CAMERA · H HIDE UI · ESC EXIT';
  document.body.appendChild(hint);

  const panel = document.createElement('div');
  panel.id = 'replayPanel';
  panel.innerHTML = `
    <div class="r1">
      <canvas class="thumb" width="124" height="124"></canvas>
      <div class="track"><div class="fill"></div><div class="knob"></div></div>
      <div class="time">0:00 / 0:00</div>
    </div>
    <div class="r2">
      <div class="speeds"></div>
      <div class="views"></div>
      <div class="acts">
        <button data-act="video">↓ VIDEO</button>
        <button data-act="hide">HIDE UI</button>
        <button data-act="exit">EXIT</button>
      </div>
    </div>`;
  document.body.appendChild(panel);

  const elTrack = panel.querySelector('.track');
  const elFill = panel.querySelector('.fill');
  const elKnob = panel.querySelector('.knob');
  const elTime = panel.querySelector('.time');
  const elSpeeds = panel.querySelector('.speeds');
  const elViews = panel.querySelector('.views');
  const thumbCtx = panel.querySelector('.thumb').getContext('2d');
  let thumbAcc = 0;
  let thumbRT = null, thumbBuf = null, thumbImg = null;
  const THUMB = 124;

  SPEEDS.forEach((s) => {
    const b = document.createElement('button');
    b.dataset.speed = String(s);
    b.textContent = (s === 1 ? '1' : String(s)) + '×';
    elSpeeds.appendChild(b);
  });
  // Same order as the reference layout: AUTO first, then the four cameras.
  [4, 0, 1, 2, 3].forEach((i) => {
    const b = document.createElement('button');
    b.dataset.view = String(i);
    b.textContent = VIEWS[i];
    elViews.appendChild(b);
  });

  const fmt = (t) => {
    const s = Math.max(0, Math.floor(t));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };

  function paint() {
    const d = duration() || 0;
    const p = d > 0 ? Math.min(1, st.t / d) : 0;
    elFill.style.width = (p * 100) + '%';
    elKnob.style.left = (p * 100) + '%';
    elTime.textContent = fmt(st.t) + ' / ' + fmt(d);
    for (const b of elSpeeds.children) b.classList.toggle('on', Number(b.dataset.speed) === st.speed);
    for (const b of elViews.children) b.classList.toggle('on', Number(b.dataset.view) === st.view);
  }

  function seekTo(t) {
    st.t = Math.max(0, Math.min(duration(), t));
    paint();
  }

  elTrack.addEventListener('pointerdown', (e) => {
    const move = (ev) => {
      const r = elTrack.getBoundingClientRect();
      seekTo(((ev.clientX - r.left) / r.width) * duration());
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    move(e);
  });

  panel.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.speed != null) { st.speed = Number(b.dataset.speed); paint(); }
    else if (b.dataset.view != null) { st.view = Number(b.dataset.view); paint(); }
    else if (b.dataset.act === 'exit') stop();
    else if (b.dataset.act === 'hide') toggleUi();
    else if (b.dataset.act === 'video') film();
  });

  function toggleUi() {
    st.uiHidden = !st.uiHidden;
    document.body.classList.toggle('replay-clean', st.uiHidden);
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
      r.push({
        id, x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2),
        y: +rm.yaw.toFixed(3), p: +rm.pitch.toFixed(3),
        a: (rm.lastAnim | 0) || 0, d: rm.dead ? 1 : 0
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
    // A freshly built rig carries bind-pose bounds, so three would cull it as
    // soon as it is moved away from the origin. Replays are short; draw them.
    ch.root.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
    scene().add(ch.root);
    g = { ch, yawS: null };
    ghosts.set(id, g);
    return g;
  }

  function pose(g, s, dt) {
    g.ch.root.position.set(s.x, s.y, s.z);
    g.ch.root.updateMatrixWorld(true);
    // The recorded yaw arrives in 30 Hz steps; feeding it raw makes the body
    // whip sideways. Ease it so the gait and the turn lean stay believable.
    if (g.yawS == null) g.yawS = s.y;
    let d = s.y - g.yawS;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    g.yawS += d * 0.45;
    g.ch.update(Math.min(dt, 1 / 30), {
      yaw: g.yawS, pitch: s.p,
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
      scene().add(m);
      balls.set(id, m);
    }
    return m;
  }

  function clearGhosts() {
    for (const [, g] of ghosts) scene().remove(g.ch.root);
    ghosts.clear();
    for (const [, m] of balls) scene().remove(m);
    balls.clear();
  }

  // ---- playback ---------------------------------------------------------
  function duration() {
    if (frames.length < 2) return 0;
    return frames[frames.length - 1].t - frames[0].t;
  }

  function sample(t) {
    const f0 = frames[0];
    const idx = Math.max(0, Math.min(frames.length - 1, Math.round((t - (f0 ? f0.t : 0)) * REC_FPS)));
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
        prev.y = lerpAng(prev.y, s.y, k);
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

  function effectiveView() {
    if (st.view !== 4) return st.view;
    return [3, 2, 1][Math.floor(st.t / 4) % 3];
  }

  function applyFrame(dt) {
    // Sample continuously instead of snapping to the nearest snapshot: the
    // ghosts then move at the speed they did in the match.
    const raw = Math.max(0, st.t * REC_FPS);
    const i0 = Math.min(frames.length - 1, Math.floor(raw));
    const i1 = Math.min(frames.length - 1, i0 + 1);
    const k = Math.max(0, Math.min(1, raw - i0));
    const s = blendState(frames[i0], frames[i1], k);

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
    const view = effectiveView();
    // In first person the recorded player would sit inside the lens, so the
    // body leaves the scene entirely instead of only being flagged invisible.
    const hideMe = view === 0 || !!s.me.d;
    me.ch.root.visible = !hideMe;
    if (hideMe) { if (me.ch.root.parent) scene().remove(me.ch.root); }
    else if (!me.ch.root.parent) scene().add(me.ch.root);
    if (viewmodel) { viewmodel.setVisible(false); if (viewmodel.group) viewmodel.group.visible = false; }

    const live = new Set();
    for (const b of s.b) {
      const m = ballMesh(b.id);
      m.position.set(b.x, b.y, b.z);
      m.visible = true;
      live.add(b.id);
    }
    for (const [id, m] of balls) if (!live.has(id)) m.visible = false;

    updateCamera(s, view);
    paint();
  }

  function updateCamera(s, view) {
    const me = s.me;
    let enemy = null, best = 1e9;
    for (const r of s.r) {
      const d = Math.hypot(r.x - me.x, r.z - me.z);
      if (d < best) { best = d; enemy = r; }
    }

    if (view === 0) {
      camera.position.set(me.x, me.y + 1.62, me.z);
      camera.rotation.set(me.p, me.y, 0, 'YXZ');
      if (camera.fov !== baseFov) { camera.fov = baseFov; camera.updateProjectionMatrix(); }
      return;
    }

    // A pair that has no opponent nearby still needs a stable axis, otherwise
    // the perpendicular offset collapses and the camera ends up in a body.
    let dx = enemy ? enemy.x - me.x : -Math.sin(me.y) * 6;
    let dz = enemy ? enemy.z - me.z : -Math.cos(me.y) * 6;
    let len = Math.hypot(dx, dz);
    if (len < 2.5) { dx = -Math.sin(me.y) * 3; dz = -Math.cos(me.y) * 3; len = 3; }
    dx /= len; dz /= len;

    const mx = (me.x + (enemy ? enemy.x : me.x + dx * 6)) / 2;
    const mz = (me.z + (enemy ? enemy.z : me.z + dz * 6)) / 2;
    const my = Math.max(me.y, enemy ? enemy.y : me.y) + 1.15;

    let px, py, pz, fov = baseFov;

    if (view === 1) {
      const fx = -Math.sin(me.y), fz = -Math.cos(me.y);
      px = me.x - fx * 4.4; py = me.y + 2.1; pz = me.z - fz * 4.4;
      fov = 62;
      const gf = ground(px, pz) + 1.3;
      if (py < gf) py = gf;
      setCam(px, py, pz, me.x + fx * 1.4, me.y + 1.3, me.z + fz * 1.4, fov);
      return;
    }

    if (view === 2) {
      // long lens: far out, tight field of view, framed on the pair
      px = mx - dz * 15 - dx * 4;
      pz = mz + dx * 15 - dz * 4;
      py = my + 4.2;
      fov = 26;
      const g = ground(px, pz) + 1.4;
      if (py < g) py = g;
      setCam(px, py, pz, mx, my, mz, fov);
      return;
    }

    if (view === 3) {
      const ang = 0.6 + st.t * 0.42;
      px = mx + Math.cos(ang) * 8.4;
      pz = mz + Math.sin(ang) * 8.4;
      py = my + 2.4;
      fov = 52;
      const g = ground(px, pz) + 1.4;
      if (py < g) py = g;
      setCam(px, py, pz, mx, my, mz, fov);
      return;
    }
  }

  function ground(x, z) {
    try { return typeof terrainAt === 'function' ? terrainAt(x, z) : 0; } catch { return 0; }
  }

  function setCam(px, py, pz, tx, ty, tz, fov) {
    camera.position.set(px, py, pz);
    camera.lookAt(tx, ty, tz);
    if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
  }

  // ---- public -----------------------------------------------------------
  function start(at = 0) {
    if (!permitted() || !open || st.active) return false;
    st.active = true;
    st.playing = true;
    st.t = Math.max(0, Math.min(duration(), at));
    document.body.classList.add('replay-on');
    document.body.classList.remove('replay-clean');
    st.uiHidden = false;
    for (const [, r] of G.remotes) if (r.ch) r.ch.root.visible = false;
    for (const [, pr] of G.projectiles) pr.mesh.visible = false;
    if (viewmodel) viewmodel.setVisible(false);
    G.keys.clear();
    paint();
    return true;
  }

  function stop() {
    if (!st.active) return false;
    st.active = false;
    stopFilm();
    document.body.classList.remove('replay-on', 'replay-clean');
    for (const [, r] of G.remotes) if (r.ch) r.ch.root.visible = !r.dead;
    for (const [, pr] of G.projectiles) pr.mesh.visible = true;
    clearGhosts();
    if (viewmodel) viewmodel.setVisible(true);
    if (camera.fov !== baseFov) { camera.fov = baseFov; camera.updateProjectionMatrix(); }
    return true;
  }

  function update(dt) {
    if (!st.active) return;
    if (st.playing) {
      st.t += dt * st.speed;
      const d = duration();
      if (st.filming && st.t >= d) { st.t = d; st.playing = false; stopFilm(); }
      else if (st.t > d) st.t = 0;
    }
    applyFrame(dt);
  }

  function setView(i) {
    st.view = ((i % VIEWS.length) + VIEWS.length) % VIEWS.length;
    paint();
  }
  function setSpeed(s) { st.speed = s; paint(); }
  function cycleSpeed() {
    const i = SPEEDS.indexOf(st.speed);
    st.speed = SPEEDS[(i + 1) % SPEEDS.length] || 1;
    paint();
  }
  function seek(d) { seekTo(st.t + d); }

  // ---- video grab -------------------------------------------------------
  let recorder = null;
  function film() {
    if (st.filming) { stopFilm(); return; }
    const canvas = document.querySelector('#game canvas, canvas');
    if (!canvas || !canvas.captureStream || typeof MediaRecorder === 'undefined') {
      hint.textContent = 'VIDEO IS NOT SUPPORTED IN THIS BROWSER';
      setTimeout(() => { hint.textContent = 'SPACE PLAY · ←→ SKIP · S SLOW-MO · C CAMERA · H HIDE UI · ESC EXIT'; }, 2500);
      return;
    }
    try {
      const stream = canvas.captureStream(30);
      const type = MediaRecorder.isTypeSupported?.('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
      recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 12000000 });
      const chunks = [];
      recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      recorder.onstop = () => {
        try {
          const blob = new Blob(chunks, { type: 'video/webm' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'snowdown-replay.webm';
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 8000);
        } catch {}
      };
      st.t = 0;
      st.speed = 1;
      st.playing = true;
      st.filming = true;
      recorder.start();
      paint();
    } catch { st.filming = false; recorder = null; }
  }
  function stopFilm() {
    st.filming = false;
    if (recorder && recorder.state !== 'inactive') {
      try { recorder.stop(); } catch {}
    }
    recorder = null;
  }

  // ---- keys -------------------------------------------------------------
  window.addEventListener('keydown', (e) => {
    if (e.repeat || !permitted()) return;
    const code = e.code;
    if (code === 'KeyR') {
      e.preventDefault();
      if (st.active) stop(); else start(0);
      return;
    }
    if (!st.active) return;
    if (code === 'KeyC') { e.preventDefault(); setView(st.view + 1); }
    else if (code === 'Space') { e.preventDefault(); st.playing = !st.playing; paint(); }
    else if (code === 'ArrowLeft') { e.preventDefault(); seek(-0.5); }
    else if (code === 'ArrowRight') { e.preventDefault(); seek(0.5); }
    else if (code === 'KeyS') { e.preventDefault(); cycleSpeed(); }
    else if (code === 'KeyH') { e.preventDefault(); toggleUi(); }
    else if (code === 'Escape') { e.preventDefault(); stop(); }
  }, true);

  return {
    record,
    update,
    start,
    stop,
    setView,
    setSpeed,
    setTime: seekTo,
    seek,
    setPlaying: (v) => { st.playing = !!v; paint(); },
    toggleUi,
    // Called right after the frame is drawn so the panel thumbnail can show the
    // shot that is on screen.
    afterRender: () => {
      if (!open || st.uiHidden || !thumbCtx) return;
      thumbAcc += 1;
      if (thumbAcc % 12 !== 0) return;
      // The drawing buffer is gone once the frame is presented, so the preview
      // is rendered into a tiny target and copied out of it instead.
      try {
        const r = getRenderer();
        if (!thumbRT) {
          thumbRT = makeThumbTarget(THUMB);
          thumbBuf = new Uint8Array(THUMB * THUMB * 4);
          thumbImg = thumbCtx.createImageData(THUMB, THUMB);
        }
        const prev = r.getRenderTarget();
        r.setRenderTarget(thumbRT);
        r.render(scene(), camera);
        r.readRenderTargetPixels(thumbRT, 0, 0, THUMB, THUMB, thumbBuf);
        r.setRenderTarget(prev);
        const row = THUMB * 4;
        for (let y = 0; y < THUMB; y++) {
          thumbImg.data.set(thumbBuf.subarray((THUMB - 1 - y) * row, (THUMB - 1 - y) * row + row), y * row);
        }
        thumbCtx.putImageData(thumbImg, 0, 0);
      } catch (err) { /* the grab is cosmetic */ }
    },
    get allowed() { return permitted(); },
    get active() { return st.active; },
    get view() { return st.view; },
    get views() { return VIEWS.slice(); },
    get t() { return st.t; },
    get duration() { return duration(); },
    get frameCount() { return frames.length; },
    get recording() { return open; },
    debug: () => {
      const g = ghosts.get('__me');
      const p = g ? g.ch.root.position : null;
      const f = frames.length ? frames[Math.min(frames.length - 1, Math.round(st.t * REC_FPS))] : null;
      return {
        view: effectiveView(), fov: camera.fov,
        meVisible: !!(g && g.ch.root.visible), meInScene: !!(g && g.ch.root.parent),
        cam: [+camera.position.x.toFixed(1), +camera.position.y.toFixed(1), +camera.position.z.toFixed(1)],
        ghost: p ? [+p.x.toFixed(1), +p.y.toFixed(1), +p.z.toFixed(1)] : null,
        frameMe: f ? [f.me.x, f.me.y, f.me.z] : null,
        camToGhost: p ? +camera.position.distanceTo(p).toFixed(2) : null,
        scale: g ? g.ch.root.scale.toArray() : null,
        meshes: g ? (() => { let n = 0, vis = 0, wp = null; const V = camera.position.constructor;
          g.ch.root.traverse((o) => { if (!o.isMesh) return; n++; if (o.visible) vis++;
            if (!wp) { const v = o.getWorldPosition(new V()); wp = [+v.x.toFixed(1), +v.y.toFixed(1), +v.z.toFixed(1)]; } });
          return { n, vis, firstWorld: wp }; })() : null,
        dur: +duration().toFixed(2)
      };
    },
    clear: () => { frames.length = 0; recT = 0; open = false; }
  };
}
