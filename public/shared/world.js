// Shared world definition — used by the match simulation (authoritative physics)
// and the client (rendering). Everything here must stay deterministic so both
// sides agree on terrain and collision.
//
// A page builds one map at a time: setActiveMap(id) swaps the terrain shape,
// the frozen water, the spawn pads and the static cover before the scene and
// the simulation are created.

export const WORLD = {
  size: 300,          // visual terrain size
  half: 150,
  playRadius: 98,     // players are kept inside this radius
  spawnSafeTime: 1500 // ms of spawn protection
};

export const PLAYER = {
  radius: 0.36,
  height: 1.82,
  eye: 1.62,
  walk: 5.0,
  sprint: 7.6,
  crouch: 2.7,
  jump: 5.0,
  accel: 34,
  friction: 11
};

export const BALL = {
  radius: 0.105,
  minSpeed: 14,
  maxSpeed: 34,
  gravity: 9.2,
  drag: 0.10,        // light air drag so long throws lose a little punch
  maxLife: 7
};

// Constant crosswind — both the host simulation and the client prediction use
// the same values, so the ball flies where it looks like it flies.
export const WIND = { x: 0.55, z: -0.34 };

export const WIN_SCORE = 15;
export const TEAM_WIN_SCORE = 30;
export const TEAMS = {
  red: { id: 'red', name: 'RED', color: 0xd0453a, css: '#e0584c', jacket: 1 },
  blue: { id: 'blue', name: 'BLUE', color: 0x2d5cd8, css: '#4f8cff', jacket: 0 }
};
export const RESPAWN_MS = 3200;

// ---------------------------------------------------------------------------
// Deterministic value noise
// ---------------------------------------------------------------------------
function hash2(ix, iy) {
  let h = Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function smooth(t) { return t * t * (3 - 2 * t); }

function vnoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = smooth(x - ix), fy = smooth(y - iy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

export function fbm(x, y, octaves = 4) {
  let v = 0, amp = 0.5, f = 1, norm = 0;
  for (let i = 0; i < octaves; i++) {
    v += amp * vnoise(x * f, y * f);
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return v / norm;
}

export function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;

function terrainBase(x, z) {
  let h = 0;
  h += fbm(x * 0.010, z * 0.010, 5) * 9.5;
  h += fbm(x * 0.036 + 5.2, z * 0.036 - 3.1, 3) * 1.9;
  h += Math.sin(x * 0.045 + z * 0.031) * 0.35;
  return h - 5.1;
}

// ---------------------------------------------------------------------------
// Layout helpers
// ---------------------------------------------------------------------------
const ringSpawns = (radius = 80, phase = 0.38) => Array.from({ length: 8 }, (_, i) => {
  const a = phase + i * Math.PI * 2 / 8;
  return { x: Math.cos(a) * radius, z: Math.sin(a) * radius };
});

const crate = (x, z, s = 1.25, rot = 0) => ({ kind: 'crate', x, z, w: s, d: s, h: s, rot });
const wall = (x, z, w, d = 1.2, h = 2.0, rot = 0) => ({ kind: 'wall', x, z, w, d, h, rot });
const rock = (x, z, w = 4, d = 3.4, h = 2.2) => ({ kind: 'rock', x, z, w, d, h });

const NO_POND = { x: 0, z: 0, r: 0, level: 0 };

// ---------------------------------------------------------------------------
// The eight arenas. Every map changes the snow itself, not just the cover:
// a peak, a half-pipe, forest ridges, a jump ridge, a lake, a flat yard and
// stepped terraces all play very differently.
// ---------------------------------------------------------------------------
const LAYOUTS = {
  shirakumo: {
    name: 'PINE HOLLOW',
    treeScale: 1,
    spawns: ringSpawns(80, 0.38),
    pond: { x: 8, z: -30, r: 20, level: -0.9 },
    cabin: { x: -38, z: 4, w: 8.2, d: 6.0, h: 3.9 },
    terrain: null,
    obstacles: [
      crate(-30.2, 9.8, 1.2, 0.3),
      crate(-31.6, 8.2, 1.0, -0.5),
      { kind: 'crate', x: -29.0, z: 7.0, w: 1.4, d: 1.0, h: 1.6, rot: 0.9 },
      rock(28, 16, 4.2, 3.6, 2.4),
      rock(34, 21, 3.0, 2.6, 1.7),
      rock(-18, -62, 3.6, 3.0, 2.0),
      rock(58, 48, 3.2, 3.2, 1.8)
    ]
  },

  apex: {
    name: 'SUMMIT SCAR',
    treeScale: 0.6,
    spawns: ringSpawns(84, 0.2),
    pond: NO_POND,
    cabin: null,
    // a tall central summit with a blown-out crater and a second ridge ring
    terrain: (x, z, base) => {
      const r = Math.hypot(x, z);
      return base
        + 24 * Math.exp(-Math.pow(r / 32, 2))
        - 8.5 * Math.exp(-Math.pow(r / 7.5, 2))
        + 4.5 * Math.exp(-Math.pow((r - 54) / 14, 2));
    },
    obstacles: [
      rock(19, 10, 4.0, 3.4, 4.6),
      rock(-17, 16, 3.6, 3.0, 4.1),
      rock(10, -22, 3.2, 2.8, 3.9),
      rock(-24, -6, 3.4, 3.0, 4.0),
      rock(29, -18, 3.6, 3.2, 4.4),
      crate(0, 13), crate(11, 7), crate(-6, -14),
      wall(0, 34, 12, 1.2, 2.0)
    ]
  },

  aspen: {
    name: 'GLACIER GULLY',
    treeScale: 0.35,
    spawns: [
      { x: -66, z: -58 }, { x: -22, z: -58 }, { x: 22, z: -58 }, { x: 66, z: -58 },
      { x: -66, z: 58 }, { x: -22, z: 58 }, { x: 22, z: 58 }, { x: 66, z: 58 }
    ],
    pond: NO_POND,
    cabin: null,
    // a long half-pipe trench across the map, with raised berms along both rims
    terrain: (x, z, base) => {
      const trench = -15 * Math.exp(-Math.pow(z / 18, 4));
      const berm = 4.2 * Math.exp(-Math.pow((Math.abs(z) - 32) / 7, 2)) * (1 - smoothstep(58, 94, Math.abs(x)));
      return base + trench + berm;
    },
    obstacles: [
      crate(-38, 0), crate(0, 2), crate(38, -1),
      rock(-55, -34, 3.4, 3.0, 2.0),
      rock(52, 32, 3.6, 3.0, 2.2),
      wall(-26, 34, 30, 1.2, 3.2),
      wall(26, -34, 30, 1.2, 3.2),
      crate(-16, -9), crate(16, 9)
    ]
  },

  forest: {
    name: 'BLACKPINE RIDGE',
    treeScale: 2.2,
    spawns: ringSpawns(78, 1.1),
    pond: NO_POND,
    cabin: null,
    // rolling ridges with long log lines between the pines
    terrain: (x, z, base) => base
      + 4.2 * Math.sin(z * 0.085 + Math.sin(x * 0.04) * 0.8)
      + 1.8 * Math.sin(x * 0.055 + 1.4),
    obstacles: [
      wall(-26, -28, 22, 1.0, 1.5),
      wall(18, -6, 18, 1.0, 1.5),
      wall(-12, 22, 20, 1.0, 1.5),
      wall(30, 34, 14, 1.0, 1.5),
      rock(-40, 8, 4.0, 3.4, 2.2),
      rock(36, -26, 3.8, 3.0, 2.1),
      crate(4, 6), crate(-2, 9, 1.3), crate(48, 12)
    ]
  },

  bigair: {
    name: 'LAUNCH RIDGE',
    treeScale: 0.4,
    spawns: [
      { x: -58, z: -62 }, { x: -20, z: -66 }, { x: 20, z: -66 }, { x: 58, z: -62 },
      { x: -58, z: 62 }, { x: -20, z: 66 }, { x: 20, z: 66 }, { x: 58, z: 62 }
    ],
    pond: NO_POND,
    cabin: null,
    // a huge central kicker ridge plus a second ramp behind the north spawns
    terrain: (x, z, base) => base
      + 16 * Math.exp(-Math.pow(z / 9, 2))
      + 7.5 * Math.exp(-Math.pow((z + 38) / 11, 2)) * Math.exp(-Math.pow(x / 26, 2)),
    obstacles: [
      crate(-18, -26), crate(18, -26), crate(0, 24), crate(-4, 30, 1.4),
      rock(-46, 2, 4.2, 3.6, 2.4),
      rock(46, -4, 4.0, 3.4, 2.2),
      wall(-30, 52, 14, 1.2, 2.0),
      wall(30, -52, 14, 1.2, 2.0)
    ]
  },

  bellevue: {
    name: 'FROZEN FORT',
    treeScale: 0.5,
    spawns: ringSpawns(84, 0.7),
    pond: { x: 0, z: 0, r: 46, level: -2.4 },
    cabin: null,
    // a wide frozen lake with raised banks and a small snow fort on the ice
    terrain: (x, z, base) => base + 3.0 * smoothstep(42, 66, Math.hypot(x, z)),
    obstacles: [
      wall(0, -12, 16, 1.2, 1.9),
      wall(0, 12, 16, 1.2, 1.9),
      wall(-12, 0, 1.2, 14, 1.9),
      wall(12, 0, 1.2, 14, 1.9),
      crate(0, -5, 1.1), crate(4, 3, 1.2),
      rock(-28, 20, 3.4, 3.0, 2.0),
      rock(30, -24, 3.6, 3.2, 2.1)
    ]
  },

  yard: {
    name: 'CRATE YARD',
    treeScale: 0.55,
    spawns: ringSpawns(80, 0.0),
    pond: NO_POND,
    cabin: null,
    // dead-flat freight yard: long crate walls make tight alleys
    terrain: (x, z, base) => lerp(-1.2, base, smoothstep(44, 100, Math.hypot(x, z))),
    obstacles: [
      wall(-26, -30, 24, 1.2, 2.1),
      wall(24, -30, 20, 1.2, 2.1),
      wall(0, 0, 1.2, 20, 2.1),
      wall(-28, 28, 22, 1.2, 2.1),
      wall(26, 30, 22, 1.2, 2.1),
      crate(-12, -8), crate(12, 8), crate(-14, 12), crate(16, -12),
      crate(0, 38), crate(-40, 4), crate(-4, -18), crate(22, -4),
      crate(-24, -6), crate(8, 20)
    ]
  },

  birk: {
    name: 'TERRACE STEPS',
    treeScale: 0.9,
    spawns: ringSpawns(82, 0.9),
    pond: NO_POND,
    cabin: null,
    // four broad terraces climbing north, with retaining walls at the risers
    terrain: (x, z, base) => {
      const band = clamp((-z + 78) / 34, 0, 4);
      const step = Math.floor(band) + smoothstep(0.78, 1, band - Math.floor(band));
      return base * 0.35 + step * 4.4 - 2.0 + Math.sin(x * 0.05) * 0.7;
    },
    obstacles: [
      wall(-18, 44, 18, 1.2, 1.4),
      wall(20, 44, 16, 1.2, 1.4),
      wall(-20, 8, 16, 1.2, 1.4),
      wall(18, 8, 18, 1.2, 1.4),
      wall(-16, -28, 18, 1.2, 1.4),
      wall(18, -28, 16, 1.2, 1.4),
      crate(-32, 26), crate(34, -12), crate(6, 20),
      rock(-6, -52, 3.4, 3.0, 2.0)
    ]
  }
};

// ---------------------------------------------------------------------------
// Active layout state. These are live bindings: importing modules see the new
// values after setActiveMap().
// ---------------------------------------------------------------------------
const DEFAULT_MAP = 'shirakumo';
export const MAP_IDS = Object.keys(LAYOUTS);
export let MAP_ID = DEFAULT_MAP;
export let MAP = LAYOUTS[DEFAULT_MAP];
export let SPAWNS = [];
export let POND = { ...NO_POND };
export let OBSTACLES = [];
export let CABIN = null;
let spawnLevels = [];

// Off-map stand-in so the cabin/fence code can stay unconditional on maps that
// have no cabin; it sits far outside the fog and never collides.
const NO_CABIN = { kind: 'cabin', x: -620, z: -620, w: 8.2, d: 6.0, h: 3.9, y: -400 };

function shapeHeight(x, z) {
  let h = terrainBase(x, z);
  if (MAP.terrain) h = MAP.terrain(x, z, h);
  if (POND.r > 0) {
    const pd = Math.hypot(x - POND.x, z - POND.z);
    const pt = smoothstep(POND.r * 0.88, POND.r * 1.5, pd);
    h = lerp(POND.level, h, pt);
  }
  return h;
}

export function setActiveMap(id) {
  const key = LAYOUTS[id] ? id : DEFAULT_MAP;
  MAP_ID = key;
  MAP = LAYOUTS[key];
  POND = { ...(MAP.pond || NO_POND) };
  SPAWNS = MAP.spawns.map(s => ({ x: s.x, z: s.z }));
  spawnLevels = SPAWNS.map(s => shapeHeight(s.x, s.z));

  const raw = [];
  if (MAP.cabin) raw.push({ kind: 'cabin', ...MAP.cabin });
  raw.push(...MAP.obstacles);
  OBSTACLES = raw.map(o => {
    const hs = [
      terrainHeight(o.x - o.w / 2, o.z - o.d / 2),
      terrainHeight(o.x + o.w / 2, o.z - o.d / 2),
      terrainHeight(o.x - o.w / 2, o.z + o.d / 2),
      terrainHeight(o.x + o.w / 2, o.z + o.d / 2)
    ];
    return { ...o, y: Math.min(...hs) - 0.25 };
  });

  CABIN = MAP.cabin
    ? OBSTACLES.find(o => o.kind === 'cabin')
    : { ...NO_CABIN };
  return key;
}

export const activeMapId = () => MAP_ID;

setActiveMap(DEFAULT_MAP);

// ---------------------------------------------------------------------------
// Terrain
// ---------------------------------------------------------------------------
export function terrainHeight(x, z) {
  let h = shapeHeight(x, z);

  // Flat pads at spawn points
  for (let i = 0; i < SPAWNS.length; i++) {
    const s = SPAWNS[i];
    const d = Math.hypot(x - s.x, z - s.z);
    if (d < 9) {
      const t = smoothstep(3.5, 9, d);
      h = lerp(spawnLevels[i], h, t);
    }
  }
  return h;
}

// 0 = flat, 1 = vertical wall. Used for slope sliding and foot placement.
export function terrainSlope(x, z, eps = 0.7) {
  const n = terrainNormal(x, z, eps);
  return Math.min(1, Math.sqrt(n.x * n.x + n.z * n.z));
}

export function terrainNormal(x, z, eps = 0.6) {
  const hL = terrainHeight(x - eps, z), hR = terrainHeight(x + eps, z);
  const hD = terrainHeight(x, z - eps), hU = terrainHeight(x, z + eps);
  const nx = hL - hR, nz = hD - hU, ny = 2 * eps;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / len, y: ny / len, z: nz / len };
}

// ---------------------------------------------------------------------------
// Static obstacles (also rendered by the client)
// ---------------------------------------------------------------------------
export function pointInObstacle(x, y, z) {
  for (const o of OBSTACLES) {
    if (y > o.y + o.h + 0.35) continue;
    if (x > o.x - o.w / 2 && x < o.x + o.w / 2 && z > o.z - o.d / 2 && z < o.z + o.d / 2) return o;
  }
  return null;
}

// Push a player circle out of the static boxes. Mutates pos {x,z}.
export function resolvePlayerCollision(pos, radius = PLAYER.radius) {
  for (const o of OBSTACLES) {
    const minX = o.x - o.w / 2 - radius, maxX = o.x + o.w / 2 + radius;
    const minZ = o.z - o.d / 2 - radius, maxZ = o.z + o.d / 2 + radius;
    if (pos.x <= minX || pos.x >= maxX || pos.z <= minZ || pos.z >= maxZ) continue;
    // Circle vs AABB — find the closest point on the box, push out along the shortest axis
    const cx = clamp(pos.x, o.x - o.w / 2, o.x + o.w / 2);
    const cz = clamp(pos.z, o.z - o.d / 2, o.z + o.d / 2);
    const dx = pos.x - cx, dz = pos.z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 > radius * radius) continue;
    if (d2 > 1e-6) {
      const d = Math.sqrt(d2);
      pos.x = cx + (dx / d) * radius;
      pos.z = cz + (dz / d) * radius;
    } else {
      // Inside the box: push out to the nearest face
      const left = pos.x - minX, right = maxX - pos.x;
      const down = pos.z - minZ, up = maxZ - pos.z;
      const m = Math.min(left, right, down, up);
      if (m === left) pos.x = minX;
      else if (m === right) pos.x = maxX;
      else if (m === down) pos.z = minZ;
      else pos.z = maxZ;
    }
  }
  return pos;
}

export function clampToWorld(pos) {
  const r = Math.hypot(pos.x, pos.z);
  if (r > WORLD.playRadius) {
    const k = WORLD.playRadius / r;
    pos.x *= k;
    pos.z *= k;
  }
  return pos;
}

export function pickSpawn(players, forId) {
  // Prefer the pad farthest from everyone, but never hand out a pad someone is
  // already standing on: pure distance scoring let two players share a spawn.
  let best = SPAWNS[0], bestScore = -Infinity;
  for (const s of SPAWNS) {
    let nearest = 999;
    for (const p of players) {
      if (p.id === forId || p.dead) continue;
      nearest = Math.min(nearest, Math.hypot(p.pos.x - s.x, p.pos.z - s.z));
    }
    const score = (nearest < 12 ? nearest - 1000 : nearest) + Math.random() * 10;
    if (score > bestScore) { bestScore = score; best = s; }
  }
  return best;
}

export function makePlayerState(id, name, bot, spawn) {
  return {
    id, name, bot,
    pos: { x: spawn.x, y: terrainHeight(spawn.x, spawn.z), z: spawn.z },
    yaw: Math.random() * Math.PI * 2,
    pitch: 0,
    dead: false,
    deadAt: 0,
    kills: 0,
    deaths: 0,
    lastThrow: 0,
    spawnProtect: 0,
    anim: 0,
    moving: false,
    sprinting: false
  };
}
