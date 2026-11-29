// Shared, host-authoritative game simulation.
// Runs inside the browser of the host (or any Node server) and produces the
// exact same state stream for every connected player.

import {
  WORLD, PLAYER, BALL, WIND, OBSTACLES, SPAWNS, ROUND_WIN_SCORE, ROUNDS_TO_WIN,
  ROUND_TIME_MS, TEAMS, RESPAWN_MS,
  terrainHeight, pointInObstacle, resolvePlayerCollision, clampToWorld,
  pickSpawn, makePlayerState
} from './world.js';

// Three readable bot archetypes: patient marksman, close-range brawler, mobile skirmisher.
const BOT_DEFS = [
  { name: 'Frost', skill: 0.88, style: 'sniper', range: [20, 34], cadence: [2400, 3800], speed: 4.0 },
  { name: 'Yeti', skill: 0.74, style: 'rusher', range: [7, 14], cadence: [1500, 2500], speed: 5.2 },
  { name: 'Icewolf', skill: 0.81, style: 'skirmisher', range: [12, 22], cadence: [1800, 2900], speed: 4.7 }
];

// The whiteout is the round's pressure valve: a short grace period, then the
// safe ring closes toward the middle and anyone caught outside freezes.
const WHITEOUT_WARMUP_MS = 16000;
const WHITEOUT_SHRINK_MS = 42000;
const WHITEOUT_MIN_RADIUS = 26;
const WHITEOUT_FREEZE_SEC = 4.2;
const ROUND_COUNTDOWN_MS = 4500;
const ROUND_BREAK_MS = 9000;
const MATCH_BREAK_MS = 22000;

// Team size is a match rule: 1 for DUEL, 2 for DUO, 5 for TEAM BATTLE. A human
// takes the slot of a bot; bots fill whatever is left, so the teams always add
// up and nobody ever plays a lopsided round.
const MAX_TEAM_SIZE = 5;
export const POINTS_PER_KILL = 10;
export const POINTS_ROUND_WIN = 40;
export const POINTS_MATCH_WIN = 120;

// Palette slots are small integers; everything else is rejected so a peer
// cannot smuggle junk through the roster.
export function sanitizeLook(look) {
  if (!look || typeof look !== 'object') return null;
  const clamp = (v, n) => (Number.isFinite(v) ? ((Math.trunc(v) % n) + n) % n : 0);
  return { j: clamp(look.j, 8), s: clamp(look.s, 6), k: clamp(look.k, 6), h: clamp(look.h, 6) };
}

export class GameSim {
  // fillBots is off only for headless tests; a real match always fills both
  // teams. teamSize comes from the selected mode (1v1, 2v2 or 5v5).
  constructor({ onEvent = () => {}, fillBots = true, teamSize = MAX_TEAM_SIZE } = {}) {
    this.players = new Map();
    this.projectiles = [];
    this.onEvent = onEvent;
    this.fillBots = fillBots;
    this.teamSize = Math.max(1, Math.min(MAX_TEAM_SIZE, Math.trunc(Number(teamSize) || MAX_TEAM_SIZE)));
    this.botCount = this.teamSize * 2;
    this.phase = 'lobby'; // lobby -> countdown -> live -> roundEnd -> matchEnd
    this.phaseEndsAt = 0;
    this.round = 1;
    this.roundWins = { red: 0, blue: 0 };
    this.roundWinner = null;
    this.roundEndReason = '';
    this.roundStartedAt = 0;
    this.matchWinner = null;
    this.suddenDeath = false;
    this.nextBotId = 1;
    this.nextProjectileSeq = 1;
    this.startedAt = Date.now();
    this.whiteoutStartAt = 0;
    this.whiteoutWarned = false;
    this.zoneRadius = WORLD.playRadius;
    this.teamScores = { red: 0, blue: 0 };
    this.teamSpawns = this.splitTeamSpawns();

    if (this.fillBots) this.rebalance();
  }

  emit(msg) { try { this.onEvent(msg); } catch (e) { console.error(e); } }

  // Called when the host actually starts the match, never while the READY
  // briefing is still up. The countdown is authoritative, so every peer sees
  // the same start. Repeated calls are harmless.
  armMatch(now = Date.now()) {
    if (this.phase !== 'lobby') return false;
    this.phase = 'countdown';
    this.phaseEndsAt = now + ROUND_COUNTDOWN_MS;
    this.emit({
      t: 'roundStart', round: this.round, countdown: ROUND_COUNTDOWN_MS / 1000,
      red: this.roundWins.red, blue: this.roundWins.blue
    });
    return true;
  }

  armWhiteout(now = Date.now()) {
    return this.armMatch(now);
  }

  enterLive(now) {
    if (this.phase !== 'countdown') return;
    this.phase = 'live';
    this.phaseEndsAt = 0;
    this.roundStartedAt = now;
    this.whiteoutStartAt = now;
    this.whiteoutWarned = false;
    this.zoneRadius = WORLD.playRadius;
    this.emit({ t: 'roundLive', round: this.round, red: this.roundWins.red, blue: this.roundWins.blue });
  }

  startNextRound(now) {
    this.round++;
    this.teamScores.red = 0;
    this.teamScores.blue = 0;
    this.roundWinner = null;
    this.roundEndReason = '';
    this.suddenDeath = false;
    this.whiteoutStartAt = 0;
    this.whiteoutWarned = false;
    this.zoneRadius = WORLD.playRadius;
    this.projectiles.length = 0;
    for (const p of this.players.values()) {
      p.kills = 0;
      p.deaths = 0;
      p.chill = 0;
      this.respawn(p, now);
    }
    this.phase = 'countdown';
    this.phaseEndsAt = now + ROUND_COUNTDOWN_MS;
    this.emit({
      t: 'reset', round: this.round, countdown: ROUND_COUNTDOWN_MS / 1000,
      red: this.roundWins.red, blue: this.roundWins.blue
    });
  }

  endRound(team, now, reason = 'score') {
    if (this.phase !== 'live') return;
    const info = TEAMS[team] || TEAMS.red;
    const top = this.podium();
    this.phase = 'roundEnd';
    this.roundWinner = team;
    this.roundEndReason = reason;
    this.roundWins[team] = (this.roundWins[team] || 0) + 1;
    for (const p of this.players.values()) {
      if (p.team === team) p.points = (p.points || 0) + POINTS_ROUND_WIN;
      if (p.dead) this.respawn(p, now);
    }
    const matchOver = this.roundWins[team] >= ROUNDS_TO_WIN;
    let matchTop = null;
    if (matchOver) {
      for (const p of this.players.values()) if (p.team === team) p.points = (p.points || 0) + POINTS_MATCH_WIN;
      matchTop = this.podium(true);
      this.phase = 'matchEnd';
      this.matchWinner = {
        id: team, team, name: info.name + ' TEAM',
        score: this.teamScores[team], rounds: this.roundWins[team]
      };
    }
    // Both the break and the final card are on a clock: the next round (or a
    // fresh match) starts on its own, so a lobby never stalls on one screen.
    const wait = matchOver ? MATCH_BREAK_MS : ROUND_BREAK_MS;
    this.phaseEndsAt = now + wait;
    this.emit({
      t: 'roundEnd', winner: team, winnerName: info.name + ' TEAM',
      round: this.round, reason, red: this.teamScores.red, blue: this.teamScores.blue,
      wins: { red: this.roundWins.red, blue: this.roundWins.blue },
      matchOver, top, next: Math.ceil(wait / 1000)
    });
    if (matchOver) {
      this.emit({
        t: 'matchEnd', winner: this.matchWinner, red: this.teamScores.red,
        blue: this.teamScores.blue, wins: { red: this.roundWins.red, blue: this.roundWins.blue },
        top: matchTop, next: Math.ceil(MATCH_BREAK_MS / 1000)
      });
    }
  }

  // Top three by kills: the round's for a round card, the whole match's for
  // the final podium.
  podium(match = false) {
    return [...this.players.values()]
      .map(p => ({
        id: p.id, name: p.name, team: p.team, bot: !!p.bot,
        k: (match ? p.totalKills : p.kills) || 0, d: p.deaths || 0
      }))
      .sort((a, b) => b.k - a.k || a.d - b.d || a.name.localeCompare(b.name))
      .slice(0, 3);
  }

  // A finished match rolls into a new one instead of parking on a menu. The
  // host client can also call this from the REMATCH button to skip the wait.
  startNewMatch(now = Date.now()) {
    if (this.phase !== 'matchEnd') return false;
    this.round = 1;
    this.roundWins = { red: 0, blue: 0 };
    this.teamScores = { red: 0, blue: 0 };
    this.matchWinner = null;
    this.roundWinner = null;
    this.roundEndReason = '';
    this.suddenDeath = false;
    this.whiteoutStartAt = 0;
    this.whiteoutWarned = false;
    this.zoneRadius = WORLD.playRadius;
    this.projectiles.length = 0;
    for (const p of this.players.values()) {
      p.kills = 0;
      p.deaths = 0;
      p.totalKills = 0;
      p.points = 0;
      p.chill = 0;
      this.respawn(p, now);
    }
    this.phase = 'countdown';
    this.phaseEndsAt = now + ROUND_COUNTDOWN_MS;
    this.emit({
      t: 'reset', round: 1, countdown: ROUND_COUNTDOWN_MS / 1000,
      red: 0, blue: 0, newMatch: true
    });
    return true;
  }

  checkRoundClock(now) {
    if (this.phase !== 'live' || !this.roundStartedAt) return;
    if (now - this.roundStartedAt < ROUND_TIME_MS) return;
    if (this.suddenDeath) return;
    if (this.teamScores.red === this.teamScores.blue) {
      this.suddenDeath = true;
      this.emit({ t: 'suddenDeath', round: this.round, red: this.teamScores.red, blue: this.teamScores.blue });
      return;
    }
    const team = this.teamScores.red > this.teamScores.blue ? 'red' : 'blue';
    this.endRound(team, now, 'time');
  }

  zoneState(now = Date.now()) {
    const full = WORLD.playRadius;
    if (!this.whiteoutStartAt) return { r: full, phase: -1, sec: 0 };
    const elapsed = Math.max(0, (now - this.whiteoutStartAt) / 1000);
    if (elapsed < WHITEOUT_WARMUP_MS / 1000) {
      return { r: full, phase: 0, sec: Math.ceil(WHITEOUT_WARMUP_MS / 1000 - elapsed) };
    }
    const k = Math.min(1, (elapsed - WHITEOUT_WARMUP_MS / 1000) / (WHITEOUT_SHRINK_MS / 1000));
    return {
      r: full + (WHITEOUT_MIN_RADIUS - full) * k,
      phase: k < 1 ? 1 : 2,
      sec: Math.ceil((1 - k) * WHITEOUT_SHRINK_MS / 1000)
    };
  }

  // Split the map's pads into two opposite halves: red takes one side of the
  // arena, blue the other. Sorting by angle works for rings as well as the
  // north/south rows used by the ridge maps.
  splitTeamSpawns() {
    const sorted = [...SPAWNS].sort((a, b) => Math.atan2(a.z, a.x) - Math.atan2(b.z, b.x));
    const half = Math.max(1, Math.floor(sorted.length / 2));
    return { red: sorted.slice(0, half), blue: sorted.slice(half) };
  }

  nextTeam() {
    let red = 0, blue = 0;
    for (const p of this.players.values()) {
      if (p.team === 'red') red++;
      else if (p.team === 'blue') blue++;
    }
    return red <= blue ? 'red' : 'blue';
  }

  // In DUEL and DUO the friend who follows the invite should end up on the
  // host's side, so humans fill red first and only overflow into blue. The
  // bigger team mode still balances humans against humans.
  nextHumanTeam() {
    let red = 0, blue = 0;
    for (const p of this.players.values()) {
      if (p.bot) continue;
      if (p.team === 'blue') blue++;
      else if (p.team === 'red') red++;
    }
    if (this.teamSize <= 2) return red < this.teamSize ? 'red' : 'blue';
    if (red !== blue) return red < blue ? 'red' : 'blue';
    return this.nextTeam();
  }

  teamCount(team) {
    let humans = 0, bots = 0;
    for (const p of this.players.values()) {
      if (p.team !== team) continue;
      if (p.bot) bots++;
      else humans++;
    }
    return { humans, bots };
  }

  // Keeps both teams at exactly this.teamSize: a surplus bot steps out when a
  // human arrives, and bots fill every free slot when one leaves.
  rebalance() {
    for (const team of ['red', 'blue']) {
      const { humans, bots } = this.teamCount(team);
      let surplus = humans + bots - this.teamSize;
      for (const p of [...this.players.values()]) {
        if (surplus <= 0) break;
        if (p.team !== team || !p.bot) continue;
        this.removePlayer(p.id);
        surplus--;
      }
    }
    if (!this.fillBots) return;
    for (const team of ['red', 'blue']) {
      const { humans, bots } = this.teamCount(team);
      for (let i = humans + bots; i < this.teamSize; i++) this.addBot(null, team);
    }
  }

  pickTeamSpawn(team, forId) {
    const pads = this.teamSpawns?.[team];
    if (!pads || !pads.length) return pickSpawn(this.players.values(), forId);
    let best = pads[0], bestScore = -Infinity;
    for (const s of pads) {
      let nearestEnemy = 999, nearestMate = 999;
      for (const p of this.players.values()) {
        if (p.id === forId || p.dead) continue;
        const d = Math.hypot(p.pos.x - s.x, p.pos.z - s.z);
        if (p.team === team) nearestMate = Math.min(nearestMate, d);
        else nearestEnemy = Math.min(nearestEnemy, d);
      }
      const crowded = nearestMate < 2.4 || nearestEnemy < 2.4;
      const score = (crowded ? -1000 : 0) + nearestEnemy + Math.min(nearestMate, 24) * 0.18 + Math.random() * 6;
      if (score > bestScore) { bestScore = score; best = s; }
    }
    return best;
  }

  addBot(def = null, team = null) {
    const id = 'bot' + (this.nextBotId++);
    team = team || this.nextTeam();
    def = def || BOT_DEFS[this.nextBotId % BOT_DEFS.length];
    const spawn = this.pickTeamSpawn(team, id);
    const p = makePlayerState(id, def.name, true, spawn);
    p.team = team;
    p.yaw = Math.atan2(spawn.x, spawn.z);
    p.skill = def.skill;
    p.style = def.style;
    p.range = def.range;
    p.cadence = def.cadence;
    p.speed = def.speed;
    p.think = Math.random() * 1.5;
    p.target = null;
    p.strafe = Math.random() < 0.5 ? -1 : 1;
    p.desiredDist = 16;
    p.react = 0;
    p.reposition = false;
    p.botThrowAt = Date.now() + 1800 + Math.random() * 2600;
    p.vel = { x: 0, z: 0 };
    p.totalKills = 0;
    p.points = 0;
    this.players.set(id, p);
    this.emit({ t: 'join', id, name: p.name, bot: true, team });
    return p;
  }

  addPlayer(id, name, look) {
    const clean = String(name || 'Guest').replace(/[^\w\u00c0-\u024f .-]/g, '').trim().slice(0, 14) || 'Guest';
    const team = this.nextHumanTeam();
    const spawn = this.pickTeamSpawn(team, id);
    const p = makePlayerState(id, clean, false, spawn);
    p.team = team;
    p.yaw = Math.atan2(spawn.x, spawn.z);
    p.spawnProtect = Date.now() + 2000;
    p.look = sanitizeLook(look);
    p.totalKills = 0;
    p.points = 0;
    this.players.set(id, p);
    this.emit({ t: 'join', id, name: clean, bot: false, team, look: p.look });
    // The newcomer takes a bot's place, so the room stays at the mode's size.
    this.rebalance();
    return p;
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    this.emit({ t: 'leave', id, name: p.name, bot: !!p.bot });
    // A human left a hole: a bot fills it on the next tick of the roster.
    if (!p.bot) this.rebalance();
  }

  setInput(id, msg) {
    const p = this.players.get(id);
    if (!p || p.bot || this.phase !== 'live') return;
    const pos = msg.p;
    if (Array.isArray(pos) && pos.length >= 3) {
      const nx = Number(pos[0]), ny = Number(pos[1]), nz = Number(pos[2]);
      if ([nx, ny, nz].every(Number.isFinite)) {
        const dx = nx - p.pos.x, dz = nz - p.pos.z;
        if (Math.hypot(dx, dz) <= 3.5) { p.pos.x = nx; p.pos.z = nz; }
        const ground = terrainHeight(p.pos.x, p.pos.z);
        p.pos.y = Math.min(Math.max(ny, ground), ground + 4);
        // inputs arrive every ~50 ms, so the delta is a usable velocity for bot lead
        p.vel = {
          x: Math.max(-9, Math.min(9, dx / 0.05)),
          z: Math.max(-9, Math.min(9, dz / 0.05))
        };
        p.moving = Number(msg.m) === 1;
        p.sprinting = Number(msg.sp) === 1;
      }
    }
    if (Number.isFinite(msg.y)) p.yaw = msg.y;
    if (Number.isFinite(msg.pitch)) p.pitch = Math.max(-1.5, Math.min(1.5, msg.pitch));
    // 0 idle, 1 walk, 2 sprint, 3 crouch idle, 4 crouch walk, 5 slide
    if (typeof msg.a === 'number') p.anim = Math.max(0, Math.min(5, msg.a | 0));
  }

  throwBall(id, seq, o, v, now = Date.now()) {
    const p = this.players.get(id);
    if (!p || p.dead || now < p.spawnProtect) return false;
    if (this.phase !== 'live') return false;
    if (now - p.lastThrow < 220) return false;
    if (!Array.isArray(o) || !Array.isArray(v)) return false;

    let ox = Number(o[0]), oy = Number(o[1]), oz = Number(o[2]);
    let vx = Number(v[0]), vy = Number(v[1]), vz = Number(v[2]);
    if (![ox, oy, oz, vx, vy, vz].every(Number.isFinite)) return false;
    const speed = Math.hypot(vx, vy, vz);
    if (speed < 4 || speed > BALL.maxSpeed + 2) return false;
    if (Math.hypot(ox - p.pos.x, oz - p.pos.z) > 2.6) return false;

    p.lastThrow = now;
    const pid = `${id}:${seq | 0}`;
    this.spawnProjectile(p, pid, [ox, oy, oz], [vx, vy, vz]);
    return true;
  }

  spawnProjectile(owner, id, o, v) {
    this.projectiles.push({
      id, owner: owner.id, p: [o[0], o[1], o[2]], v: [v[0], v[1], v[2]], life: 0, nearDone: false
    });
    this.emit({ t: 'throw', id, o: [o[0], o[1], o[2]], v: [v[0], v[1], v[2]], own: owner.id });
  }

  requestRespawn(id, now = Date.now()) {
    const p = this.players.get(id);
    if (p && p.dead && now - p.deadAt > 800) this.respawn(p, now);
  }

  // During a closed whiteout, fixed ring pads would respawn people outside
  // the safe zone. Pick a clear point near the middle instead.
  safeSpawn(radius, forPlayer) {
    const limit = Math.max(8, radius * 0.62);
    let best = null;
    for (let i = 0; i < 48; i++) {
      const a = Math.random() * Math.PI * 2;
      const rr = Math.sqrt(Math.random()) * limit;
      const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
      if (pointInObstacle(x, terrainHeight(x, z) + 1, z)) continue;
      let nearest = Infinity;
      for (const p of this.players.values()) {
        if (p.id === forPlayer.id || p.dead) continue;
        nearest = Math.min(nearest, Math.hypot(p.pos.x - x, p.pos.z - z));
      }
      if (!best || nearest > best.nearest) best = { x, z, nearest };
      if (nearest > 16) break;
    }
    return best || { x: 0, z: 0, nearest: 0 };
  }

  respawn(p, now) {
    const zone = this.zoneState(now);
    const spawn = zone.phase >= 1
      ? this.safeSpawn(zone.r, p)
      : this.pickTeamSpawn(p.team, p.id);
    p.pos = { x: spawn.x, y: terrainHeight(spawn.x, spawn.z), z: spawn.z };
    resolvePlayerCollision(p.pos);
    p.dead = false;
    p.deadAt = 0;
    p.spawnProtect = now + WORLD.spawnSafeTime;
    p.yaw = Math.atan2(spawn.x, spawn.z);
    p.pitch = 0;
    p.anim = 0;
    p.vel = { x: 0, z: 0 };
    p.chill = 0;
    this.emit({ t: 'respawn', id: p.id, x: p.pos.x, y: p.pos.y, z: p.pos.z, yaw: p.yaw });
  }

  freezePlayer(p, now) {
    if (p.dead) return;
    p.dead = true;
    p.deadAt = now;
    p.deaths++;
    p.chill = 0;
    p.vel = { x: 0, z: 0 };
    this.emit({
      t: 'kill', v: p.id, vn: p.name, vt: p.team, s: null, sn: 'Whiteout', k: 0,
      x: p.pos.x, y: p.pos.y + 1, z: p.pos.z, cold: true
    });
  }

  updateWhiteout(dt, now) {
    const zone = this.zoneState(now);
    this.zoneRadius = zone.r;
    if (this.phase !== 'live') return;
    if (zone.phase >= 1 && !this.whiteoutWarned) {
      this.whiteoutWarned = true;
      this.emit({ t: 'whiteout', phase: zone.phase });
    }
    for (const p of this.players.values()) {
      if (p.dead) { p.chill = 0; continue; }
      if (!this.whiteoutStartAt || zone.phase < 1) {
        p.chill = Math.max(0, (p.chill || 0) - dt * 2);
        continue;
      }
      const outside = Math.hypot(p.pos.x, p.pos.z) > zone.r;
      if (!outside) {
        p.chill = Math.max(0, (p.chill || 0) - dt * 1.8);
        continue;
      }
      if (now < p.spawnProtect) continue;
      p.chill = Math.min(1, (p.chill || 0) + dt / WHITEOUT_FREEZE_SEC);
      if (p.chill >= 1) this.freezePlayer(p, now);
    }
  }

  step(dt, now = Date.now()) {
    dt = Math.min(Math.max(dt, 0), 0.05);

    if (this.phase === 'countdown') {
      if (now >= this.phaseEndsAt) this.enterLive(now);
      return;
    }
    if (this.phase === 'roundEnd') {
      if (now >= this.phaseEndsAt) this.startNextRound(now);
      return;
    }
    if (this.phase === 'matchEnd') {
      if (this.phaseEndsAt && now >= this.phaseEndsAt) this.startNewMatch(now);
      return;
    }
    if (this.phase !== 'live') return;

    this.updateWhiteout(dt, now);
    this.updateBots(dt, now);
    this.updateProjectiles(dt, now);

    for (const p of this.players.values()) {
      if (p.dead && now - p.deadAt > RESPAWN_MS) this.respawn(p, now);
    }
    this.checkRoundClock(now);
  }

  circleHit(px, py, pz, victim) {
    const baseY = victim.pos.y + 0.28;
    const topY = victim.pos.y + PLAYER.height - 0.18;
    const cy = Math.max(baseY, Math.min(topY, py));
    const dx = px - victim.pos.x;
    const dy = py - cy;
    const dz = pz - victim.pos.z;
    const rad = PLAYER.radius + BALL.radius;
    return dx * dx + dy * dy + dz * dz <= rad * rad;
  }

  updateProjectiles(dt, now) {
    const steps = 3;
    const h = dt / steps;

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const pr = this.projectiles[i];
      const shooter = this.players.get(pr.owner);
      let hit = null;

      for (let s = 0; s < steps && !hit; s++) {
        pr.v[1] -= BALL.gravity * h;
        const dragF = Math.max(0, 1 - BALL.drag * h);
        pr.v[0] *= dragF; pr.v[1] *= dragF; pr.v[2] *= dragF;
        pr.v[0] += WIND.x * h;
        pr.v[2] += WIND.z * h;
        pr.p[0] += pr.v[0] * h;
        pr.p[1] += pr.v[1] * h;
        pr.p[2] += pr.v[2] * h;
        const [x, y, z] = pr.p;

        for (const victim of this.players.values()) {
          if (victim.id === pr.owner || victim.dead) continue;
          // Friendly snowballs pass straight through: the only way to score
          // is to hit the other colour.
          if (shooter && victim.team === shooter.team) continue;
          if (now < victim.spawnProtect) continue;
          if (this.circleHit(x, y, z, victim)) { hit = { kind: 'body', victim, x, y, z }; break; }
        }
        if (hit) break;

        // close shave: lets the client play a whoosh and flinch
        if (!pr.nearDone) {
          for (const other of this.players.values()) {
            if (other.id === pr.owner || other.dead) continue;
            if (shooter && other.team === shooter.team) continue;
            const d = Math.hypot(x - other.pos.x, z - other.pos.z);
            if (d < 1.15 && Math.abs(y - (other.pos.y + 1.05)) < 1.15) {
              pr.nearDone = true;
              this.emit({ t: 'near', id: pr.id, x, y, z, p: other.id });
              break;
            }
          }
        }

        if (pointInObstacle(x, y, z)) { hit = { kind: 'object', x, y, z }; break; }
        if (y <= terrainHeight(x, z) + BALL.radius * 0.6) { hit = { kind: 'ground', x, y, z }; break; }
        if (Math.hypot(x, z) > WORLD.half) { hit = { kind: 'ground', x, y, z }; break; }
      }

      pr.life += dt;
      if (hit) {
        this.projectiles.splice(i, 1);
        this.emit({ t: 'impact', id: pr.id, x: hit.x, y: hit.y, z: hit.z, k: hit.kind, own: pr.owner });
        if (hit.kind === 'body') this.registerHit(this.players.get(pr.owner), hit.victim, hit, now);
      } else if (pr.life > BALL.maxLife) {
        this.projectiles.splice(i, 1);
        this.emit({ t: 'impact', id: pr.id, x: pr.p[0], y: pr.p[1], z: pr.p[2], k: 'ground', own: pr.owner });
      }
    }
  }

  registerHit(shooter, victim, hit, now) {
    if (!victim || victim.dead) return;
    if (shooter && shooter.team && victim.team === shooter.team) return;
    victim.dead = true;
    victim.deadAt = now;
    victim.deaths++;
    if (shooter && shooter.id !== victim.id) {
      shooter.kills = (shooter.kills || 0) + 1;
      shooter.totalKills = (shooter.totalKills || 0) + 1;
      shooter.points = (shooter.points || 0) + POINTS_PER_KILL;
    }

    this.emit({
      t: 'kill',
      v: victim.id, vn: victim.name, vt: victim.team,
      s: shooter ? shooter.id : null, sn: shooter ? shooter.name : 'World',
      st: shooter ? shooter.team : null,
      k: shooter ? shooter.kills : 0,
      x: hit.x, y: hit.y, z: hit.z
    });

    if (shooter?.team && this.phase === 'live') {
      const team = shooter.team === 'blue' ? 'blue' : shooter.team === 'red' ? 'red' : null;
      if (team) {
        this.teamScores[team] = (this.teamScores[team] || 0) + 1;
        if (this.suddenDeath || this.teamScores[team] >= ROUND_WIN_SCORE) {
          this.endRound(team, now, this.suddenDeath ? 'sudden-death' : 'score');
        }
      }
    }
  }

  angleDelta(from, to) {
    let d = to - from;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  blocked(x, y, z) {
    if (pointInObstacle(x, y, z)) return true;
    for (const o of OBSTACLES) {
      if (Math.abs(x - o.x) < o.w / 2 + 0.55 &&
          Math.abs(z - o.z) < o.d / 2 + 0.55 &&
          y < o.y + o.h + 0.4) return true;
    }
    return false;
  }

  updateBots(dt, now) {
    if (this.phase !== 'live') return;

    for (const b of this.players.values()) {
      if (!b.bot) continue;

      if (b.dead) {
        if (now - b.deadAt > RESPAWN_MS + 400) this.respawn(b, now);
        continue;
      }

      b.think -= dt;
      if (b.think <= 0) {
        b.think = 0.7 + Math.random() * 1.4;
        let best = null, bestScore = Infinity;
        for (const p of this.players.values()) {
          if (p.id === b.id || p.dead) continue;
          if (p.team && b.team && p.team === b.team) continue;
          const d = Math.hypot(p.pos.x - b.pos.x, p.pos.z - b.pos.z);
          // bots prefer humans, but will duel each other when nobody is close
          const score = d * (p.bot ? 1.9 : 1.0) * (0.85 + Math.random() * 0.3);
          if (score < bestScore) { bestScore = score; best = p; }
        }
        if (best !== b.target) {
          b.target = best;
          b.react = 0.22 + (1 - b.skill) * 0.55;
        }
        b.strafe = Math.random() < 0.5 ? -1 : 1;
        b.desiredDist = b.range[0] + Math.random() * (b.range[1] - b.range[0]);
        b.reposition = Math.random() < 0.3;
      }

      b.react = Math.max(0, b.react - dt);

      const t = b.target;
      let moveX = 0, moveZ = 0, speed = b.speed * 0.55;

      if (t && !t.dead) {
        const dx = t.pos.x - b.pos.x, dz = t.pos.z - b.pos.z;
        const dist = Math.hypot(dx, dz) || 1;
        const ux = dx / dist, uz = dz / dist;

        // turn smoothly instead of snapping
        const aimYaw = Math.atan2(-ux, -uz);
        b.yaw += this.angleDelta(b.yaw, aimYaw) * Math.min(1, dt * 7);
        const dy = (t.pos.y + 1.15) - (b.pos.y + PLAYER.eye);
        b.pitch = Math.atan2(dy, dist);

        if (dist > b.desiredDist + 3) { moveX += ux; moveZ += uz; speed = b.speed; }
        else if (dist < b.desiredDist - 4) { moveX -= ux; moveZ -= uz; speed = b.speed * 0.85; }
        else { moveX += -uz * b.strafe; moveZ += ux * b.strafe; speed = b.speed * 0.72; }
        if (b.reposition) { moveX += -uz * 0.65; moveZ += ux * 0.65; }

        if (b.react <= 0 && now >= b.botThrowAt && dist < 38 && dist > 3.5) {
          // lead the target, compensate for gravity and the crosswind
          const flight = dist / (24 + b.skill * 6);
          const aimX = t.pos.x + (t.vel?.x || 0) * flight * 1.6 - WIND.x * flight * 0.5;
          const aimZ = t.pos.z + (t.vel?.z || 0) * flight * 1.6 - WIND.z * flight * 0.5;
          const aimY = t.pos.y + 1.12 + 0.5 * BALL.gravity * flight * flight;
          const ox = b.pos.x, oy = b.pos.y + PLAYER.eye - 0.05, oz = b.pos.z;
          let vx = aimX - ox, vy = aimY - oy, vz = aimZ - oz;
          const len = Math.hypot(vx, vy, vz) || 1;
          const speedBall = 20 + b.skill * 8;
          vx = vx / len * speedBall; vy = vy / len * speedBall; vz = vz / len * speedBall;

          const err = (1 - b.skill) * 0.075 + 0.012;
          vx += (Math.random() - 0.5) * err * speedBall;
          vy += (Math.random() - 0.5) * err * speedBall * 0.6;
          vz += (Math.random() - 0.5) * err * speedBall;

          this.spawnProjectile(b, `bot:${this.nextProjectileSeq++}`, [ox, oy, oz], [vx, vy, vz]);
          b.lastThrow = now;
          b.botThrowAt = now + b.cadence[0] + Math.random() * (b.cadence[1] - b.cadence[0]) + (1 - b.skill) * 900;
          b.strafe = -b.strafe;
        }
      } else {
        const ang = Math.sin(now * 0.0002 + b.id.length * 3.1) * Math.PI * 2;
        moveX = Math.cos(ang) * 0.5;
        moveZ = Math.sin(ang) * 0.5;
        speed = 1.6;
      }

      // The whiteout wins every argument: bots close to the edge break off
      // and run for the middle instead of duelling in the storm.
      const bd = Math.hypot(b.pos.x, b.pos.z);
      if (this.whiteoutStartAt && bd > this.zoneRadius - 10) {
        const urgency = Math.min(1.8, (bd - (this.zoneRadius - 10)) / Math.max(10, this.zoneRadius * 0.35));
        moveX += (-b.pos.x / (bd || 1)) * (0.8 + urgency * 2.4);
        moveZ += (-b.pos.z / (bd || 1)) * (0.8 + urgency * 2.4);
        speed = Math.max(speed, b.speed * (0.9 + urgency * 0.45));
      }

      const ml = Math.hypot(moveX, moveZ);
      if (ml > 0.001) {
        moveX /= ml; moveZ /= ml;
        // steer around boxes and rocks instead of grinding into them
        if (this.blocked(b.pos.x + moveX * 1.3, b.pos.y + 0.9, b.pos.z + moveZ * 1.3)) {
          const px = -moveZ, pz = moveX;
          const sign = this.blocked(b.pos.x + px * 1.3, b.pos.y + 0.9, b.pos.z + pz * 1.3) ? -1 : 1;
          moveX = px * sign; moveZ = pz * sign;
        }
        b.vel.x += (moveX * speed - b.vel.x) * Math.min(1, dt * 6);
        b.vel.z += (moveZ * speed - b.vel.z) * Math.min(1, dt * 6);
      } else {
        b.vel.x *= Math.max(0, 1 - dt * 8);
        b.vel.z *= Math.max(0, 1 - dt * 8);
      }

      b.pos.x += b.vel.x * dt;
      b.pos.z += b.vel.z * dt;
      resolvePlayerCollision(b.pos);
      clampToWorld(b.pos);
      b.pos.y = terrainHeight(b.pos.x, b.pos.z);

      const spd = Math.hypot(b.vel.x, b.vel.z);
      b.anim = spd > 0.4 ? (spd > 3.6 ? 2 : 1) : 0;
      b.moving = spd > 0.4;
      b.sprinting = spd > 3.6;
    }
  }

  roster() {
    return [...this.players.values()].map(p => ({
      id: p.id, name: p.name, bot: p.bot, team: p.team, look: p.look || null
    }));
  }

  snapshot() {
    const ps = [];
    for (const p of this.players.values()) {
      ps.push([
        p.id,
        Math.round(p.pos.x * 100) / 100,
        Math.round(p.pos.y * 100) / 100,
        Math.round(p.pos.z * 100) / 100,
        Math.round(p.yaw * 1000) / 1000,
        Math.round(p.pitch * 1000) / 1000,
        p.dead ? 1 : 0,
        p.anim | 0,
        Math.round((p.chill || 0) * 100) / 100
      ]);
    }
    const sc = [];
    for (const p of this.players.values()) sc.push([p.id, p.kills, p.deaths, p.points | 0]);
    const zone = this.zoneState();
    return {
      t: 'state',
      ps,
      sc,
      n: [...this.players.values()].filter(p => !p.bot).length,
      ph: this.phase,
      rd: this.round,
      rw: [this.roundWins.red, this.roundWins.blue],
      rt: this.phase === 'live' ? Math.max(0, ROUND_TIME_MS - (Date.now() - this.roundStartedAt)) : 0,
      pe: this.phaseEndsAt ? Math.max(0, this.phaseEndsAt - Date.now()) : 0,
      sd: this.suddenDeath,
      ts: [this.teamScores.red, this.teamScores.blue],
      zr: Math.round(zone.r * 10) / 10,
      zp: zone.phase,
      zs: zone.sec
    };
  }
}
