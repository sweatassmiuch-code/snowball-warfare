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

export const ROUND_WIN_SCORE = 10;
export const ROUNDS_TO_WIN = 2;
export const ROUND_TIME_MS = 180000;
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

// Collision is an axis-aligned box, so props are placed on the grid axes:
// w always runs along X, d along Z. That keeps the silhouette the player sees
// identical to the shape the ball and the players actually collide with.
const crate = (x, z, s = 1.25) => ({ kind: 'crate', x, z, w: s, d: s, h: s });
const wall = (x, z, w, d = 1.2, h = 2.0) => ({ kind: 'wall', x, z, w, d, h });
const rock = (x, z, w = 4, d = 3.4, h = 2.2) => ({ kind: 'rock', x, z, w, d, h });
// Props of one pile share a single levelled snow shelf (`pad`), so a pile on a
// slope settles as a whole instead of sinking in crate by crate.
const stacked = (parts, pad) => parts.map(p => ({ ...p, pad }));

const barrel = (x, z) => ({ kind: 'barrel', x, z, w: 0.95, d: 0.95, h: 1.15 });
const barrels = (x, z) => stacked(
  [barrel(x, z), barrel(x + 1.1, z + 0.4), barrel(x + 0.4, z + 1.2)],
  { x: x + 0.55, z: z + 0.6, w: 2.1, d: 2.2 }
);
const container = (x, z, w = 6.6, d = 2.7, h = 2.75) => ({ kind: 'container', x, z, w, d, h });
// A fallen trunk: as tall as it is thick, so it also collides like a log.
const log = (x, z, w = 4.8, d = 0.95) => ({ kind: 'log', x, z, w, d, h: d });
const fence = (x, z, w = 6) => ({ kind: 'fence', x, z, w, d: 0.45, h: 1.2 });
// A three-crate pile plus one tall box: chest-high cover with a head peek.
const stack = (x, z) => stacked([
  crate(x, z, 1.5),
  crate(x + 1.75, z + 0.3, 1.2),
  crate(x + 0.55, z + 1.55, 1.3),
  { kind: 'crate', x: x + 0.45, z: z + 0.45, w: 1.25, d: 1.25, h: 2.5 }
], { x: x + 0.8, z: z + 0.95, w: 3.1, d: 2.5 });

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
      // cabin yard: a lumber depot with tight, low cover
      ...stack(-30.5, 10.5),
      ...barrels(-24, 6),
      fence(-36, 16, 7),
      log(-46, 2, 5.6),
      crate(-41, -3, 1.4),
      crate(-44, 12, 1.1),
      ...barrels(-20, -4),

      // pond shore and the ice itself
      log(20, -8, 6.5),
      ...stack(14, -46),
      ...barrels(-2, -44),
      rock(30, -32, 3.4, 3.0, 1.6),
      crate(6, -52, 1.5),

      // north woods: a loading dock and log piles
      container(0, 64, 7.2),
      ...barrels(-10, 60),
      rock(-24, 52, 4.0, 3.4, 2.4),
      log(-44, 56, 5.2),
      fence(20, 58, 7),
      ...stack(40, 50),

      // east ridge
      rock(52, 16, 4.4, 3.8, 2.5),
      rock(58, 22, 3.0, 2.6, 1.5),
      fence(44, -4, 8),
      ...barrels(62, 4),
      crate(48, -18, 1.4),
      crate(56, -22, 1.2),
      log(46, 30, 5),

      // west flank
      rock(-58, 30, 4.0, 3.4, 2.3),
      fence(-62, -14, 8),
      ...stack(-52, -40),
      crate(-64, 8, 1.3),
      rock(-40, -52, 3.6, 3.0, 2.0),
      ...barrels(-16, 30),

      // mid-field low cover you can throw over but not walk through
      ...barrels(28, 4),
      crate(-8, 34, 1.3),
      log(34, -6, 4.4)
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
      // crater rim: broken walls make the summit a real fight
      wall(0, -15, 11, 1.2, 1.8),
      wall(15, 0, 1.2, 10, 1.8),
      wall(-15, 0, 1.2, 10, 1.8),
      ...barrels(0, 16),
      ...barrels(-20, 12),
      crate(20, 12, 1.4),
      crate(-22, -14, 1.3),

      // summit approach boulders
      rock(33, 20, 3.6, 3.0, 2.8),
      rock(30, -24, 3.8, 3.2, 2.9),
      rock(-30, 24, 3.7, 3.1, 2.7),
      rock(-26, -30, 3.6, 3.0, 2.6),
      rock(19, 10, 4.0, 3.4, 4.6),
      rock(-17, 16, 3.6, 3.0, 4.1),

      // mid ring
      ...stack(46, 8),
      ...stack(-48, -6),
      container(0, 52, 7.0),
      container(0, -54, 7.0),
      fence(30, 46, 8),
      fence(-30, -48, 8),
      log(58, 26, 5.0),
      log(-58, -26, 5.0),
      ...barrels(22, 52),
      ...barrels(-20, -56),
      rock(62, -8, 4.2, 3.6, 3.0),
      rock(-64, 10, 4.0, 3.4, 2.8),

      // outer ring
      ...stack(62, 44),
      ...stack(-62, -44),
      crate(38, -54, 1.4),
      crate(-40, 54, 1.4),
      fence(8, 74, 9),
      fence(-10, -74, 9),
      rock(74, -26, 3.4, 3.0, 2.4),
      rock(-70, 26, 3.4, 3.0, 2.4)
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
      // trench floor: two long container lanes force side routes
      container(-7, 0, 2.7, 7.5, 2.6),
      container(7, 0, 2.7, 7.5, 2.6),
      ...stack(-46, -4),
      ...stack(46, 4),
      fence(-22, -6, 8),
      fence(22, 6, 8),
      log(0, -11, 6.4),
      ...barrels(-14, 8),
      ...barrels(15, -8),
      rock(-38, -5, 3.6, 3.0, 2.2),
      rock(37, 3, 3.6, 3.2, 2.2),
      crate(-38, 6, 1.2),
      crate(38, -6, 1.2),

      // rim cover: firing positions above the half-pipe
      wall(-30, 24, 12, 1.2, 2.2),
      wall(30, 24, 12, 1.2, 2.2),
      wall(-32, -24, 12, 1.2, 2.2),
      wall(30, -24, 12, 1.2, 2.2),
      ...stack(-52, 30),
      ...stack(54, -30),
      fence(-8, 34, 9),
      fence(10, -34, 9),
      rock(60, 34, 3.8, 3.2, 2.3),
      rock(-62, -34, 3.8, 3.2, 2.3),
      ...barrels(-46, -30),
      ...barrels(44, 30),
      crate(-20, 44, 1.5),
      crate(22, -44, 1.5),
      log(-58, 6, 5.4),
      log(58, -6, 5.4),

      // spawn approaches stay partly open, but not empty
      rock(-14, -46, 3.4, 3.0, 2.0),
      rock(16, 46, 3.4, 3.0, 2.0),
      container(-40, 46, 6.4, 2.6, 2.6),
      container(40, -46, 6.4, 2.6, 2.6)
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
      wall(-50, -60, 12, 1.0, 1.5),
      wall(40, 60, 12, 1.0, 1.5),

      // fallen trunks between the pines: low cover you can slide behind
      log(0, -46, 7.0),
      log(-46, -8, 6.0),
      log(44, 8, 6.0),
      log(-20, 48, 6.4),
      log(26, -48, 6.4),
      log(-64, 58, 5.0),
      log(62, -58, 5.0),

      ...stack(-40, 14),
      ...stack(36, -30),
      ...stack(10, 42),
      ...barrels(-30, 6),
      ...barrels(20, 20),
      ...barrels(58, 30),
      rock(-54, 30, 4.2, 3.6, 2.4),
      rock(52, -12, 4.0, 3.4, 2.2),
      rock(-8, 66, 3.8, 3.2, 2.2),
      fence(58, 44, 9),
      fence(-58, -44, 9),
      container(58, -52, 6.0, 2.6, 2.5),
      crate(4, -20, 1.4),
      crate(-16, 8, 1.3),
      crate(48, 20, 1.4)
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
      rock(-46, 0, 4.2, 3.6, 2.4),
      rock(45, 0, 4.0, 3.4, 2.2),
      wall(-30, 52, 14, 1.2, 2.0),
      wall(30, -52, 14, 1.2, 2.0),

      // side lanes so the kicker is not the only way across
      fence(-56, 26, 9),
      fence(56, -26, 9),
      ...stack(-34, -14),
      ...stack(34, 14),
      ...barrels(-10, 42),
      ...barrels(12, -42),
      ...barrels(0, -12),
      ...barrels(0, 12),
      log(0, 46, 7.2),
      log(0, -46, 7.2),
      container(-62, -32, 7.0),
      container(62, 32, 7.0),
      rock(-66, 14, 3.8, 3.2, 2.4),
      rock(66, -14, 3.8, 3.2, 2.4),
      crate(-24, 46, 1.5),
      crate(24, -46, 1.5),
      wall(-52, -44, 1.2, 12, 1.8),
      wall(52, 44, 1.2, 12, 1.8),
      rock(-70, 52, 3.4, 3.0, 2.2),
      rock(70, -52, 3.4, 3.0, 2.2)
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
      // the snow fort on the ice
      wall(0, -14, 18, 1.2, 2.0),
      wall(0, 14, 18, 1.2, 2.0),
      wall(-14, 0, 1.2, 16, 2.0),
      wall(14, 0, 1.2, 16, 2.0),
      wall(0, -6, 8, 1.2, 1.2),
      ...stack(-5, 6),
      ...barrels(6, -7),
      crate(0, 0, 1.4),

      // ice-field cover: sparse but readable
      ...stack(-34, -22),
      ...stack(30, 24),
      log(-24, 26, 6.0),
      log(26, -26, 6.0),
      fence(-38, 4, 8),
      fence(38, -4, 8),
      ...barrels(-20, -34),
      ...barrels(22, 34),
      rock(-40, -12, 3.6, 3.0, 2.2),
      rock(42, 12, 3.6, 3.0, 2.2),

      // raised banks around the lake
      wall(-58, 30, 10, 1.2, 2.0),
      wall(58, -30, 10, 1.2, 2.0),
      container(0, 56, 7.0),
      container(0, -56, 7.0),
      ...stack(50, 42),
      ...stack(-50, -42),
      fence(-50, -38, 10),
      fence(50, 38, 10),
      rock(-64, 4, 4.0, 3.4, 2.4),
      rock(64, -4, 4.0, 3.4, 2.4),
      ...barrels(-6, 44),
      ...barrels(8, -44)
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
      crate(-24, -6), crate(8, 20),

      // container rows along the yard edges
      container(-44, -36, 9.0, 2.8, 2.8),
      container(-34, -36, 9.0, 2.8, 2.8),
      container(44, 36, 9.0, 2.8, 2.8),
      container(34, 36, 9.0, 2.8, 2.8),
      container(-8, 62, 8.0, 2.8, 2.8),
      container(8, -62, 8.0, 2.8, 2.8),

      // crate piles and barrel clusters between the walls
      ...stack(34, -8),
      ...stack(-34, 8),
      ...barrels(-20, -14),
      ...barrels(20, 14),
      log(-48, 40, 6.0),
      log(48, -40, 6.0),
      fence(-58, 6, 10),
      fence(58, -6, 10),
      rock(-36, -52, 3.4, 3.0, 1.8),
      rock(36, 52, 3.4, 3.0, 1.8),
      crate(-6, 30, 1.5),
      crate(6, -30, 1.5)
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
      wall(-52, 32, 1.2, 12, 1.4),
      wall(52, -32, 1.2, 12, 1.4),
      crate(-32, 26), crate(34, -12), crate(6, 20),
      rock(-7, -49, 3.4, 3.0, 2.0),

      // terrace-edge cover
      ...stack(-40, 40),
      ...stack(40, -40),
      ...barrels(-8, 34),
      ...barrels(10, -34),
      log(-46, 12, 6.0),
      log(46, -12, 6.0),
      container(0, 60, 8.0),
      container(0, -68, 8.0),
      fence(-56, -24, 9),
      fence(56, 24, 9),
      rock(56, 52, 3.6, 3.0, 2.2),
      rock(-55, -49, 3.6, 3.0, 2.2),
      crate(-24, 58, 1.4),
      crate(26, -58, 1.4),
      ...barrels(30, 38),
      ...barrels(-30, -38)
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
let GROUND_PADS = [];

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

// Man-made cover gets its own flat snow shelf: the terrain is levelled under
// the whole footprint, so a container on a slope sits flush instead of hanging
// on one edge or sinking until only its lid shows. Boulders are left out on
// purpose — a rock that is buried in the slope is supposed to look like that.
const PAD_KINDS = new Set(['crate', 'wall', 'container', 'barrel', 'log', 'fence']);

function padShape(x, z, h) {
  for (const p of GROUND_PADS) {
    // Distance from the pad rectangle; blended to zero over `p.blend` metres.
    const d = Math.hypot(
      Math.max(Math.abs(x - p.x) - p.hx, 0),
      Math.max(Math.abs(z - p.z) - p.hz, 0)
    );
    if (d >= p.blend) continue;
    h = lerp(p.level, h, smoothstep(0, p.blend, d));
  }
  return h;
}

function padShapeHeight(x, z) {
  return padShape(x, z, shapeHeight(x, z));
}

// Lowest terrain sample under a footprint: the height a boulder settles to.
function lowestCorner(o) {
  return Math.min(
    shapeHeight(o.x - o.w / 2, o.z - o.d / 2),
    shapeHeight(o.x + o.w / 2, o.z - o.d / 2),
    shapeHeight(o.x - o.w / 2, o.z + o.d / 2),
    shapeHeight(o.x + o.w / 2, o.z + o.d / 2)
  );
}

export function setActiveMap(id) {
  const key = LAYOUTS[id] ? id : DEFAULT_MAP;
  MAP_ID = key;
  MAP = LAYOUTS[key];
  POND = { ...(MAP.pond || NO_POND) };
  SPAWNS = MAP.spawns.map(s => ({ x: s.x, z: s.z }));

  const raw = [];
  if (MAP.cabin) raw.push({ kind: 'cabin', ...MAP.cabin });
  raw.push(...MAP.obstacles);

  // Snow shelves under the cover, sized to the footprint plus a little ledge.
  const pads = [];
  for (const o of raw) {
    if (!PAD_KINDS.has(o.kind)) continue;
    const rect = o.pad || o;
    const hx = rect.w / 2 + 0.25, hz = rect.d / 2 + 0.25;
    // Cover that already stands on a shelf borrows its height, so tight piles
    // stay one level surface instead of one step per prop.
    const host = pads.find(p => Math.abs(rect.x - p.x) <= p.hx && Math.abs(rect.z - p.z) <= p.hz);
    let level = host ? host.level : 0;
    if (!host) {
      for (const sx of [-1, 0, 1]) {
        for (const sz of [-1, 0, 1]) level += shapeHeight(rect.x + sx * hx * 0.85, rect.z + sz * hz * 0.85);
      }
      level /= 9;
    }
    pads.push({ x: rect.x, z: rect.z, hx, hz, level, blend: 2.0 });
  }
  GROUND_PADS = pads;

  spawnLevels = SPAWNS.map(s => padShapeHeight(s.x, s.z));

  OBSTACLES = raw.map(o => {
    const built = PAD_KINDS.has(o.kind);
    const ground = built ? padShapeHeight(o.x, o.z) : lowestCorner(o);
    return { ...o, y: ground - (built ? 0.12 : 0.3) };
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
  let h = padShapeHeight(x, z);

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
