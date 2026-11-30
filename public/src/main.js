import * as THREE from '../vendor/three.module.js';
import {
  PLAYER, BALL, WORLD, RESPAWN_MS, WIND, TEAMS, ROUND_WIN_SCORE,
  ROUNDS_TO_WIN, ROUND_TIME_MS,
  terrainHeight, terrainNormal, terrainSlope, resolvePlayerCollision, clampToWorld,
  setActiveMap, activeMapId
} from '../shared/world.js';
import { POINTS_PER_KILL, POINTS_ROUND_WIN, POINTS_MATCH_WIN } from '../shared/sim.js';
import { createWorld } from './scene.js';
import { createEffects } from './fx.js';
import { createAudio } from './audio.js';
import { createRadio } from './radio.js';
import { createCharacter, makeNameTag, createViewModel, characterColor, createLockerItem, LOOK_PALETTES } from './character.js';
import { createReplay } from './replay.js';
import { hostGame, joinGame, makeCode } from './net.js';
import { createPresence } from './presence.js';

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const canvas = $('game');
const params = new URLSearchParams(location.search);
const DEBUG = params.has('debug');
const mapParam = params.get('map');
const isTypingTarget = (el) => el instanceof Element &&
  (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
// rendering budget only: a phone keeps the lower pixel ratio even though the
// touch layout itself waits for a real finger
const touchCapable = (navigator.maxTouchPoints || 0) > 0 ||
  (window.matchMedia ? window.matchMedia('(pointer: coarse)').matches : false);
// A handheld is a coarse-pointer touch device. It gets the landscape gate
// immediately, not only after the first finger touch.
const coarsePointer = window.matchMedia ? window.matchMedia('(pointer: coarse)').matches : false;
const handheld = coarsePointer && (navigator.maxTouchPoints || 0) > 0;
// Every start is desktop, on every device. The touch layout appears only when
// a finger really touches the screen, so nobody boots into a joystick.
let isTouch = false;
document.body.classList.toggle('is-touch', isTouch);
document.body.classList.toggle('touch-device', handheld);
const hasMouse = () => document.pointerLockElement === canvas || (DEBUG && !!window.__sbw?.forceInput);

function syncOrientation() {
  document.body.classList.toggle('portrait', handheld && window.innerHeight > window.innerWidth);
}
syncOrientation();
window.addEventListener('resize', syncOrientation);
window.addEventListener('orientationchange', () => setTimeout(syncOrientation, 140));
document.addEventListener('fullscreenchange', syncOrientation);
window.visualViewport?.addEventListener('resize', syncOrientation);
if (screen.orientation?.addEventListener) screen.orientation.addEventListener('change', syncOrientation);

async function goImmersive() {
  try {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    }
  } catch {}
  try {
    if (screen.orientation && screen.orientation.lock) await screen.orientation.lock('landscape');
  } catch {}
  syncOrientation();
}

// Fullscreen on a handheld: browsers may only enter fullscreen straight after
// a gesture, so ask right away on load (an installed PWA and some Android
// builds allow that) and again on the very first tap or key, portrait or
// landscape. Leaving fullscreen with the FULLSCREEN button is respected.
let gestureTried = false;
let fullscreenOptOut = false;
async function tryHandheldFullscreen() {
  if (gestureTried || fullscreenOptOut || !handheld || document.fullscreenElement) return;
  gestureTried = true;
  await goImmersive();
}
window.addEventListener('click', tryHandheldFullscreen);
window.addEventListener('keydown', tryHandheldFullscreen);
// best effort only: no gesture yet, so most browsers refuse and the first tap
// above does the real work. It must not consume that attempt.
if (handheld) goImmersive();
const ui = {
  hud: $('hud'), menu: $('menu'), loading: $('loading'), loadingText: $('loadingText'), loadingBar: $('loadingBar'), loadingPct: $('loadingPct'),
  hostBtn: $('hostBtn'),
  qualitySel: $('qualitySel'), sensRange: $('sensRange'), volRange: $('volRange'),
  sensVal: $('sensVal'), volVal: $('volVal'), menuStatus: $('menuStatus'),
  onlineCount: $('onlineCount'), pingVal: $('pingVal'),
  modeBtn: $('modeBtn'), parkModeBtn: $('parkModeBtn'),
  modeName: $('modeName'), modeFormat: $('modeFormat'),
  deployLabel: $('deployLabel'), deploySub: $('deploySub'),
  parkModeName: $('parkModeName'), parkModeFormat: $('parkModeFormat'), parkDeployLabel: $('parkDeployLabel'),
  modes: $('modes'), modesClose: $('modesClose'), modesPlay: $('modesPlay'), modesHint: $('modesHint'),
  joinCode: $('joinCode'), joinBtn: $('joinBtn'),
  lineup: $('lineup'), lineupKicker: $('lineupKicker'), lineupRound: $('lineupRound'),
  lineupRed: $('lineupRed'), lineupBlue: $('lineupBlue'),
  lineupRedRoster: $('lineupRedRoster'), lineupBlueRoster: $('lineupBlueRoster'),
  lineupCount: $('lineupCount'), lineupFormat: $('lineupFormat'),
  pauseRoom: $('pauseRoom'), roomCode: $('roomCode'), copyRoomBtn: $('copyRoomBtn'), briefFormat: $('briefFormat'),
  matchmaking: $('matchmaking'), mmTitle: $('mmTitle'), mmSub: $('mmSub'), mmChar: $('mmChar'),
  mmCount: $('mmCount'), mmRoom: $('mmRoom'), mmCode: $('mmCode'), mmCopy: $('mmCopy'),
  mmCancel: $('mmCancel'), mmMode: $('mmMode'),
  mapVote: $('mapVote'), mvCards: $('mvCards'), mvTimer: $('mvTimer'), mvMode: $('mvMode'),
  mvVotes: $('mvVotes'), mvHint: $('mvHint'), mvTitle: $('mvTitle'),
  teamCaption: $('teamCaption'),
  teamHud: $('teamHud'), teamRed: $('teamRed'), teamBlue: $('teamBlue'),
  redScore: $('redScore'), blueScore: $('blueScore'), scoreGoal: $('scoreGoal'),
  roundLabel: $('roundLabel'), phaseLabel: $('phaseLabel'), roundClock: $('roundClock'), roundWins: $('roundWins'),
  roundIntro: $('roundIntro'), riKicker: $('riKicker'), riCount: $('riCount'), riSub: $('riSub'),
  whiteoutHud: $('whiteoutHud'), woKicker: $('woKicker'), woTime: $('woTime'), woMeta: $('woMeta'), whiteoutFx: $('whiteoutFx'),
  killfeed: $('killfeed'), chargeRing: $('chargeRing'), chargeArc: $('chargeArc'), chargeWrap: $('chargeWrap'),
  chargeLabel: $('chargeLabel'), hitmarker: $('hitmarker'), scoreboard: $('scoreboard'), scoreRows: $('scoreRows'),
  pause: $('pause'), resumeBtn: $('resumeBtn'), leaveBtn: $('leaveBtn'), death: $('death'),
  pauseKicker: $('pauseKicker'), pauseTitle: $('pauseTitle'), pauseText: $('pauseText'),
  pauseBrief: $('pauseBrief'), briefMap: $('briefMap'), briefRound: $('briefRound'),
  deathKiller: $('deathKiller'), respawnBar: $('respawnBar'), respawnText: $('respawnText'),
  matchBanner: $('matchBanner'), matchText: $('matchText'), matchSub: $('matchSub'),
  matchKicker: $('matchKicker'), matchActions: $('matchActions'),
  podium: $('podium'), podiumPoints: $('podiumPoints'),
  podiumNext: $('podiumNext'), podiumNextVal: $('podiumNextVal'),
  pointsVal: $('pointsVal'), menuCoins: $('menuCoins'),
  rematchBtn: $('rematchBtn'), matchMenuBtn: $('matchMenuBtn'),
  muteBtn: $('muteBtn'), menuBtn: $('menuBtn'), toast: $('toast'),
  staminaFill: $('staminaFill'), staminaWrap: $('staminaWrap'),
  perfChip: $('perfChip'), fpsVal: $('fpsVal'), fpsScale: $('fpsScale'),
  preview: $('preview'), playerLabel: $('playerLabel'), lookSummary: $('lookSummary'), lookDots: $('lookDots'),
  customizeBtn: $('customizeBtn'), customize: $('customize'), customizeClose: $('customizeClose'),
  lockerMain: $('lockerMain'), lockerDetail: $('lockerDetail'), lockerGrid: $('lockerGrid'),
  shop: $('shop'), shopSets: $('shopSets'), shopItems: $('shopItems'),
  shopCoins: $('shopCoins'), shopClose: $('shopClose'), shopDetail: $('shopDetail'),
  shopPreview: $('shopPreview'), sdBack: $('sdBack'),
  sdKicker: $('sdKicker'), sdTitle: $('sdTitle'), sdBuyArt: $('sdBuyArt'),
  sdBuyKicker: $('sdBuyKicker'), sdBuyName: $('sdBuyName'), sdOldPrice: $('sdOldPrice'),
  sdPrice: $('sdPrice'), sdDiscount: $('sdDiscount'), sdBuyBtn: $('sdBuyBtn'),
  sdPiecesToggle: $('sdPiecesToggle'), sdPiecesLabel: $('sdPiecesLabel'), sdPieces: $('sdPieces'),
  sdBalance: $('sdBalance'), sdSpinL: $('sdSpinL'), sdSpinR: $('sdSpinR'),
  lockerDetailTitle: $('lockerDetailTitle'), lockerDetailBody: $('lockerDetailBody'),
  lockerBack: $('lockerBack'), lockerSpinL: $('lockerSpinL'), lockerSpinR: $('lockerSpinR'),
  fpsToggle: $('fpsToggle'), optionsBtn: $('optionsBtn'),
  optionsPanel: $('optionsPanel'), optionsClose: $('optionsClose'),
  eventPlay: $('eventPlay'), soloCount: $('soloCount'),
  parks: $('parks'), parksBack: $('parksBack'), parkPins: $('parkPins'), parkRide: $('parkRide'),
  parkPickName: $('parkPickName'), parkPickCount: $('parkPickCount'),
  parkSoloCount: $('parkSoloCount'), parkRideMap: $('parkRideMap'),
  infoPanel: $('infoPanel'), infoClose: $('infoClose'), fullscreenBtn: $('fullscreenBtn'),
  friendsPanel: $('friendsPanel'), friendsClose: $('friendsClose'), friendsBadge: $('friendsBadge'),
  friendForm: $('friendForm'), friendName: $('friendName'), friendsList: $('friendsList'),
  friendsEmpty: $('friendsEmpty'), friendsInvite: $('friendsInvite'), friendsOwner: $('friendsOwner'),
  profileBtn: $('profileBtn'), profileAvatar: $('profileAvatar'), profileFace: $('profileFace'), profileInitial: $('profileInitial'),
  profileName: $('profileName'), profileSub: $('profileSub'),
  accountPanel: $('accountPanel'), accountClose: $('accountClose'), accountTitle: $('accountTitle'),
  authSignedOut: $('authSignedOut'), authSignedIn: $('authSignedIn'),
  signInForm: $('signInForm'), signInId: $('signInId'), signInPass: $('signInPass'), signInError: $('signInError'),
  signUpForm: $('signUpForm'), signUpName: $('signUpName'), signUpEmail: $('signUpEmail'), signUpPass: $('signUpPass'), signUpError: $('signUpError'),
  authAvatar: $('authAvatar'), authFace: $('authFace'), authInitial: $('authInitial'), authName: $('authName'), authEmail: $('authEmail'),
  authFriendCount: $('authFriendCount'), authSince: $('authSince'), signOutBtn: $('signOutBtn'),
  stick: $('stick'), stickKnob: $('stickKnob'),
  touchSprint: $('touchSprint'), touchDuck: $('touchDuck'), touchJump: $('touchJump'),
  touchThrow: $('touchThrow'), touchScore: $('touchScore'),
  rotateGo: $('rotateGo')
};

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
const defaults = { name: '', guestName: '', park: 'yard', mode: 'team', sens: 1, vol: 0.8, quality: 'high', showFps: false, lookVersion: 2, friends: [], unlocked: [], look: { j: 0, s: 0, k: 0, h: 0, b: 0, g: 0, p: 0 } };
let settings = { ...defaults };
try {
  settings = { ...defaults, ...JSON.parse(localStorage.getItem('sbw.settings') || '{}') };
} catch {}
if (!Array.isArray(settings.unlocked)) settings.unlocked = [];
function saveSettings() {
  try { localStorage.setItem('sbw.settings', JSON.stringify(settings)); } catch {}
}
// Palette v2: saved looks point at colours that no longer exist, so reset them
// once instead of showing a character nobody picked.
if (settings.lookVersion !== 2) {
  settings.look = { ...defaults.look };
  settings.lookVersion = 2;
  saveSettings();
} else {
  settings.look = { ...defaults.look, ...(settings.look || {}) };
}

// Three match formats. Team Battle is the classic 5v5; DUEL and DUO shrink
// both teams and let one friend join the host's side before bots fill the rest.
const MODES = {
  team: {
    id: 'team', name: 'TEAM BATTLE', short: 'TEAM', size: 5, label: '5 VS 5',
    deploy: 'DEPLOY TEAM', sub: 'MATCHMAKING · 5 VS 5',
    hint: 'Bots hold every open slot on both sides.',
    desc: 'The classic Snowdown team fight.'
  },
  duo: {
    id: 'duo', name: '2V2 DUO', short: '2V2', size: 2, label: '2 VS 2',
    deploy: 'FIND DUO', sub: 'MATCHMAKING · 2 VS 2',
    hint: 'Invite a friend to your side; two bots fill the other team.',
    desc: 'Ride with a friend against two opponents.'
  },
  duel: {
    id: 'duel', name: '1V1 DUEL', short: '1V1', size: 1, label: '1 VS 1',
    deploy: 'START DUEL', sub: 'MATCHMAKING · 1 VS 1',
    hint: 'Invite one friend, or let a bot take the other side.',
    desc: 'Head to head, one rider against one rider.'
  }
};
if (!MODES[settings.mode]) settings.mode = 'team';
let gameMode = MODES[settings.mode];

// The scene is built once per page around one map, so a map switch reloads
// with ?map=<id> instead of showing the wrong snow under the chosen name.
if (mapParam) {
  settings.park = mapParam;
  saveSettings();
}
setActiveMap(settings.park);
if (settings.park !== activeMapId()) {
  settings.park = activeMapId();
  saveSettings();
}
ui.sensRange.value = settings.sens;
ui.volRange.value = settings.vol;
ui.qualitySel.value = settings.quality;
ui.sensVal.textContent = Number(settings.sens).toFixed(2);
ui.volVal.textContent = Math.round(settings.vol * 100) + '%';
ui.perfChip.classList.toggle('hidden', !settings.showFps);
ui.fpsToggle.checked = !!settings.showFps;

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------
let renderer;
try {
  renderer = new THREE.WebGLRenderer({
    canvas, antialias: false, stencil: false, powerPreference: 'high-performance',
    preserveDrawingBuffer: DEBUG
  });
} catch (e) {
  document.body.innerHTML = '<div style="padding:40px;font-family:sans-serif;color:#fff">WebGL is required to start this game.</div>';
  throw e;
}

const dprCap = () => Math.min(window.devicePixelRatio || 1, touchCapable ? 1.6 : 2);
let dpr = dprCap();
renderer.setPixelRatio(dpr);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.NoToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const camera = new THREE.PerspectiveCamera(76, window.innerWidth / window.innerHeight, 0.04, 1400);
camera.rotation.order = 'YXZ';

// ---------------------------------------------------------------------------
// Post-processing (HDR scene → bloom → ACES grade)
// ---------------------------------------------------------------------------
const post = (() => {
  const quadScene = new THREE.Scene();
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
  mesh.frustumCulled = false;
  quadScene.add(mesh);

  const opts = { type: THREE.HalfFloatType, depthBuffer: true, stencilBuffer: false };
  const rtScene = new THREE.WebGLRenderTarget(1, 1, { ...opts, samples: 2 });
  const rtA = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  const rtB = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });

  const threshold = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: null }, uThreshold: { value: 1.25 } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: `
      uniform sampler2D tDiffuse; uniform float uThreshold; varying vec2 vUv;
      void main(){
        vec3 c = texture2D(tDiffuse, vUv).rgb;
        float l = max(c.r, max(c.g, c.b));
        float k = smoothstep(uThreshold, uThreshold + 0.55, l);
        gl_FragColor = vec4(c * k, 1.0);
      }`
  });

  const blur = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: null }, uDir: { value: new THREE.Vector2(1, 0) }, uTexel: { value: new THREE.Vector2(1, 1) } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: `
      uniform sampler2D tDiffuse; uniform vec2 uDir; uniform vec2 uTexel; varying vec2 vUv;
      void main(){
        float w[5];
        w[0] = 0.227027; w[1] = 0.1945946; w[2] = 0.1216216; w[3] = 0.054054; w[4] = 0.016216;
        vec3 sum = texture2D(tDiffuse, vUv).rgb * w[0];
        for (int i = 1; i < 5; i++) {
          vec2 off = uDir * uTexel * float(i) * 1.05;
          sum += texture2D(tDiffuse, vUv + off).rgb * w[i];
          sum += texture2D(tDiffuse, vUv - off).rgb * w[i];
        }
        gl_FragColor = vec4(sum, 1.0);
      }`
  });

  const composite = new THREE.ShaderMaterial({
    uniforms: {
      tScene: { value: null }, tBloom: { value: null },
      uTime: { value: 0 }, uExposure: { value: 0.78 }, uBloom: { value: 0.34 },
      uDesat: { value: 0 }, uFlash: { value: 0 }, uGrain: { value: 1 }, uFrost: { value: 0.55 },
      uFocus: { value: 0 }
    },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: `
      uniform sampler2D tScene; uniform sampler2D tBloom;
      uniform float uTime, uExposure, uBloom, uDesat, uFlash, uGrain, uFrost, uFocus;
      varying vec2 vUv;

      vec3 aces(vec3 x) {
        const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
        return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
      }
      float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

      void main() {
        vec2 uv = vUv;
        vec2 d = uv - vec2(0.5);
        float r2 = dot(d, d);

        float ca = 0.0008 + 0.0045 * r2;
        vec3 col;
        col.r = texture2D(tScene, uv + d * ca).r;
        col.g = texture2D(tScene, uv).g;
        col.b = texture2D(tScene, uv - d * ca).b;

        vec3 bloom = texture2D(tBloom, uv).rgb;
        col += bloom * uBloom;

        col *= uExposure;
        col = aces(col);

        // cold cinematic grade
        col = mix(col, col * vec3(0.90, 0.97, 1.07), 0.45);
        float l = dot(col, vec3(0.299, 0.587, 0.114));
        col = mix(col, col * vec3(0.72, 0.86, 1.08), (1.0 - l) * 0.35);
        col = mix(col, col * vec3(1.08, 1.01, 0.90), l * 0.4);
        col = mix(col, col * col * (3.0 - 2.0 * col), 0.28);
        float l2 = dot(col, vec3(0.299, 0.587, 0.114));
        col = mix(vec3(l2), col, 1.12);

        // focus freeze: cold tunnel vision with the bloom pushed forward
        col = mix(col, col * vec3(0.86, 0.96, 1.12), uFocus * 0.55);
        col += bloom * uFocus * 0.22;

        float vig = smoothstep(1.0, 0.15, r2 * (1.85 + uFocus * 1.35));
        col *= mix(0.42 - 0.16 * uFocus, 1.0, vig);

        // faint breath of frost right at the corners of the lens
        float fn2 = hash(floor(uv * vec2(70.0, 44.0)) + 11.0);
        float frost = smoothstep(0.68, 0.98, fn2);
        float edge = smoothstep(0.42, 0.68, r2);
        col = mix(col, vec3(0.90, 0.96, 1.0), frost * edge * uFrost * 0.22);

        float g = hash(uv * vec2(1931.0, 1087.0) + vec2(uTime * 9.0, uTime * 5.0)) - 0.5;
        col += g * 0.028 * uGrain;

        float lum = dot(col, vec3(0.299, 0.587, 0.114));
        col = mix(col, vec3(lum) * vec3(0.85, 0.93, 1.04), uDesat);
        col = mix(col, vec3(0.78, 0.88, 0.98), uFlash * 0.5);

        col = max(col, 0.0);
        col = pow(col, vec3(1.0 / 2.2));
        gl_FragColor = vec4(col, 1.0);
      }`
  });

  let bloomOn = true;
  let W = 1, H = 1;

  function resize(w, h, pixelRatio) {
    W = Math.max(1, Math.floor(w * pixelRatio));
    H = Math.max(1, Math.floor(h * pixelRatio));
    rtScene.setSize(W, H);
    const bw = Math.max(1, Math.floor(W / 6)), bh = Math.max(1, Math.floor(H / 6));
    rtA.setSize(bw, bh);
    rtB.setSize(bw, bh);
    blur.uniforms.uTexel.value.set(1 / bw, 1 / bh);
  }

  function render(scene, cam, time) {
    renderer.setRenderTarget(rtScene);
    renderer.clear();
    renderer.render(scene, cam);

    if (bloomOn) {
      mesh.material = threshold;
      threshold.uniforms.tDiffuse.value = rtScene.texture;
      renderer.setRenderTarget(rtA);
      renderer.render(quadScene, quadCam);

      mesh.material = blur;
      blur.uniforms.tDiffuse.value = rtA.texture;
      blur.uniforms.uDir.value.set(1, 0);
      renderer.setRenderTarget(rtB);
      renderer.render(quadScene, quadCam);

      blur.uniforms.tDiffuse.value = rtB.texture;
      blur.uniforms.uDir.value.set(0, 1);
      renderer.setRenderTarget(rtA);
      renderer.render(quadScene, quadCam);
    }

    composite.uniforms.tScene.value = rtScene.texture;
    composite.uniforms.tBloom.value = rtA.texture;
    composite.uniforms.uTime.value = time;

    mesh.material = composite;
    renderer.setRenderTarget(null);
    renderer.render(quadScene, quadCam);
  }

  return {
    resize, render, composite,
    setBloom(v) { bloomOn = v; if (!v) composite.uniforms.uBloom.value = 0; else composite.uniforms.uBloom.value = 0.30; },
    get size() { return { W, H }; }
  };
})();

// ---------------------------------------------------------------------------
// World
// ---------------------------------------------------------------------------
if (settings.quality === 'low') dpr = 1;
else if (settings.quality === 'mid') dpr = Math.min(window.devicePixelRatio || 1, 1.5);
renderer.setPixelRatio(dpr);
renderer.setSize(window.innerWidth, window.innerHeight);

const world = createWorld(renderer, settings.quality);
const scene = world.scene;
scene.add(camera);

// The whiteout wall: a soft, striped cylinder that chases everyone toward the
// middle. It fades from a distant warning into a bright closing storm.
const whiteoutMat = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  side: THREE.DoubleSide,
  uniforms: {
    uOpacity: { value: 0 },
    uTime: { value: 0 },
    uColor: { value: new THREE.Color(0xdcefff) }
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform float uOpacity, uTime;
    uniform vec3 uColor;
    varying vec2 vUv;
    void main(){
      float stripes = 0.52 + 0.48 * sin(vUv.x * 110.0 + uTime * 1.7);
      float fade = smoothstep(0.0, 0.10, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
      float alpha = uOpacity * fade * (0.30 + 0.70 * stripes);
      gl_FragColor = vec4(uColor, alpha);
    }`
});
const whiteoutWall = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 96, 1, true), whiteoutMat);
whiteoutWall.geometry.translate(0, 0.5, 0);
whiteoutWall.position.set(0, -20, 0);
whiteoutWall.scale.set(WORLD.playRadius, 72, WORLD.playRadius);
whiteoutWall.frustumCulled = false;
whiteoutWall.visible = false;
whiteoutWall.renderOrder = 4;
scene.add(whiteoutWall);
const effects = createEffects(scene, settings.quality);
const audio = createAudio();

let viewmodel = createViewModel(settings.look);
camera.add(viewmodel.group);
viewmodel.setVisible(false);

// The first-person sleeve follows the team colour too. The old group is only
// detached: its materials are shared with the locker/preview caches.
function refreshViewmodel(team) {
  if (!team) return;
  const next = createViewModel(teamLook(team, settings.look));
  const wasVisible = viewmodel.group.visible;
  camera.remove(viewmodel.group);
  viewmodel = next;
  camera.add(viewmodel.group);
  viewmodel.setVisible(wasVisible);
}

let baseDpr = 1;
let renderScale = 1;

function applyQuality(q) {
  const base = window.devicePixelRatio || 1;
  dpr = q === 'low' ? 1 : q === 'mid' ? Math.min(base, 1.35) : Math.min(base, 1.5);
  baseDpr = dpr;
  post.setBloom(q !== 'low');
  post.composite.uniforms.uGrain.value = q === 'low' ? 0.6 : 1;
  applyRenderScale(renderScale);
}

// Holds the frame budget by scaling render resolution only — simulation,
// network rate and gameplay timing stay untouched.
function applyRenderScale(s) {
  renderScale = Math.max(0.6, Math.min(1, s));
  const ratio = Math.max(0.55, baseDpr * renderScale);
  renderer.setPixelRatio(ratio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  post.resize(window.innerWidth, window.innerHeight, ratio);
  world.setSnowQuality(ratio);
}
applyQuality(settings.quality);

// ---------------------------------------------------------------------------
// Game state
// ---------------------------------------------------------------------------
const G = {
  mode: 'menu',
  matchMode: 'team',
  teamSize: 5,
  guestLobby: false,
  session: null,
  selfId: null,
  roster: new Map(),
  scores: new Map(),
  pos: new THREE.Vector3(0, 0, 0),
  vel: new THREE.Vector3(),
  vy: 0,
  grounded: true,
  yaw: 0,
  pitch: 0,
  keys: new Set(),
  spawned: false,
  dead: false,
  deadAt: 0,
  killer: '',
  deathT: 0,
  charging: false,
  charge: 0,
  cooldown: 0,
  throwSeq: 0,
  lastState: 0,
  lastInput: 0,
  remotes: new Map(),
  projectiles: new Map(),
  footAccum: 0,
  footSide: 1,
  bobT: 0,
  recoil: 0,
  shake: 0,
  flash: 0,
  desat: 0,
  fovKick: 0,
  menuT: Math.random() * 20,
  matchEnd: false,
  phase: 'lobby',
  round: 1,
  roundWins: { red: 0, blue: 0 },
  roundTime: ROUND_TIME_MS,
  phaseEnds: 0,
  suddenDeath: false,
  matchOver: false,
  earned: 0,
  selfTeam: null,
  teamScores: { red: 0, blue: 0 },
  zone: null,
  zoneVisR: WORLD.playRadius,
  chill: 0,
  toastTimer: 0,
  mouseSwayX: 0,
  mouseSwayY: 0,
  touchX: 0,
  touchY: 0,
  lastFrame: performance.now(),
  ping: 0,
  lastPingUpdate: 0,
  breathTimer: 2,
  lastScoreRender: 0,
  stamina: 1,
  staminaLock: 0,
  coyote: 0,
  jumpBuf: 0,
  landDip: 0,
  spread: 0,
  lastNear: 0,
  lowFx: false,
  focus: 0,
  sprintToggle: false,
  crouchToggle: false,
  sliding: false,
  slideT: 0,
  slideDur: 0.92,
  slideSpeed: 0,
  slideDirX: 0,
  slideDirZ: 0,
  slideFx: 0,
  crouchBlend: 0,
  slideBlend: 0
};

const isPlaying = () => G.session && !G.dead && G.mode === 'playing';
const nowMs = () => performance.now();

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------
function showToast(text) {
  const line = document.createElement('div');
  line.className = 'toast-line';
  line.textContent = text;
  ui.toast.appendChild(line);
  setTimeout(() => { line.style.opacity = '0'; }, 3600);
  setTimeout(() => { line.remove(); }, 4000);
}

function addFeed(shooterName, victimName, isMine, shooterTeam, victimTeam) {
  const el = document.createElement('div');
  el.className = 'feed';
  const shooter = shooterName || 'World';
  const tclass = (t) => (t === 'red' || t === 'blue') ? `t-${t}` : '';
  el.innerHTML = `<b class="${tclass(shooterTeam)}">${escapeHtml(shooter)}</b><span class="skull">✦</span><b class="${tclass(victimTeam)}">${escapeHtml(victimName)}</b>`;
  if (isMine) el.style.borderRightColor = '#ffd08a';
  ui.killfeed.prepend(el);
  setTimeout(() => { el.classList.add('out'); }, 5000);
  setTimeout(() => { el.remove(); }, 5400);
  while (ui.killfeed.children.length > 6) ui.killfeed.lastChild.remove();
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function nameOf(id) {
  return G.roster.get(id)?.name || 'Player';
}

function showHitmarker(kill) {
  ui.hitmarker.classList.remove('show');
  void ui.hitmarker.offsetWidth;
  ui.hitmarker.classList.toggle('kill', !!kill);
  ui.hitmarker.classList.add('show');
}

function pushFeedNames(s, v, mine, label) {
  addFeed(s ? nameOf(s) : (label || 'World'), nameOf(v), mine,
    s ? teamOf(s) : '', v ? teamOf(v) : '');
}

function teamOf(id) {
  return G.roster.get(id)?.team || '';
}

function teamLook(team, look) {
  if (!TEAMS[team]) return look;
  return { ...(look || {}), j: TEAMS[team].jacket };
}

function teamColorIdx(team, id) {
  return TEAMS[team] ? TEAMS[team].jacket : characterColor(id);
}

// Bots have no saved locker, so each one gets a stable, readable look from its
// id. The jacket is still forced to the team colour by teamLook().
function botLook(id) {
  let n = 2166136261;
  for (const ch of String(id || 'bot')) n = Math.imul(n ^ ch.charCodeAt(0), 16777619) >>> 0;
  return {
    h: n % 6, s: (n >>> 3) % 6, k: (n >>> 6) % 6,
    b: (n >>> 9) % 6, g: (n >>> 12) % 6, p: (n >>> 15) % 6, j: 0
  };
}

function activeMode() {
  return MODES[G.matchMode] || gameMode;
}

function activeTeamSize() {
  return Math.max(1, Math.min(5, Number(G.teamSize) || activeMode().size || 5));
}

function activeFormat() {
  const size = activeTeamSize();
  return `${size} VS ${size}`;
}

function activeMatchup() {
  return `${activeFormat()} · ${activeMode().name}`;
}

function syncSelfTeam(announce = false) {
  const info = G.selfId ? G.roster.get(G.selfId) : null;
  const team = info?.team === 'red' || info?.team === 'blue' ? info.team : null;
  if (team && team !== G.selfTeam) {
    G.selfTeam = team;
    if (announce) showToast('YOU ARE ON ' + TEAMS[team].name + ' TEAM');
    if (G.session) refreshViewmodel(team);
  }
  updateTeamHud();
}

function phaseName() {
  if (G.matchOver || G.phase === 'matchEnd') return 'MATCH OVER';
  if (G.phase === 'roundEnd') return 'ROUND OVER';
  if (G.phase === 'countdown') return 'DEPLOYING';
  if (G.phase === 'lobby') return 'READY';
  if (G.suddenDeath) return 'SUDDEN DEATH';
  if (G.zone && G.zone.phase >= 1) return 'WHITEOUT';
  return 'LIVE';
}

function formatClock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
}

function updateTeamHud() {
  if (!ui.teamHud) return;
  const live = !!G.session && !!G.selfTeam;
  ui.teamHud.classList.toggle('hidden', !live);
  if (!live) return;
  ui.redScore.textContent = String(G.teamScores.red || 0);
  ui.blueScore.textContent = String(G.teamScores.blue || 0);
  ui.teamRed.classList.toggle('is-mine', G.selfTeam === 'red');
  ui.teamBlue.classList.toggle('is-mine', G.selfTeam === 'blue');
  if (ui.roundLabel) ui.roundLabel.textContent = `ROUND ${G.round} / ${ROUNDS_TO_WIN * 2 - 1}`;
  if (ui.phaseLabel) ui.phaseLabel.textContent = phaseName();
  if (ui.roundClock) ui.roundClock.textContent = G.phase === 'lobby' ? formatClock(ROUND_TIME_MS) : formatClock(G.roundTime);
  if (ui.roundWins) ui.roundWins.textContent = `ROUNDS ${G.roundWins.red || 0} – ${G.roundWins.blue || 0}`;
}

if (ui.scoreGoal) ui.scoreGoal.textContent = `5 VS 5 · BEST OF ${ROUNDS_TO_WIN * 2 - 1} · FIRST TO ${ROUND_WIN_SCORE}`;

function clearProjectileVisuals() {
  for (const [, pr] of G.projectiles) scene.remove(pr.mesh);
  G.projectiles.clear();
}

function showRoundIntro(seconds = 4.5) {
  const size = activeTeamSize();
  ui.riKicker.textContent = `ROUND ${G.round}`;
  ui.riCount.textContent = String(Math.max(1, Math.ceil(seconds)));
  ui.riSub.textContent = `RED VS BLUE · ${size} VS ${size} · FIRST TO ${ROUND_WIN_SCORE}`;
  // Every match opens on the full team sheet. Later rounds keep the short
  // countdown so the lineup stays a start-of-match moment, not a screensaver.
  if (G.round === 1 && showLineup(seconds)) return;
  hideLineup();
  ui.roundIntro.classList.remove('hidden');
}

function hideRoundIntro() {
  ui.roundIntro?.classList.add('hidden');
}

function syncModeUi() {
  const mode = gameMode;
  if (ui.modeName) ui.modeName.textContent = mode.name;
  if (ui.modeFormat) ui.modeFormat.textContent = mode.label;
  if (ui.deployLabel) ui.deployLabel.textContent = mode.deploy;
  if (ui.deploySub) ui.deploySub.textContent = mode.sub;
  if (ui.parkModeName) ui.parkModeName.textContent = mode.name;
  if (ui.parkModeFormat) ui.parkModeFormat.textContent = mode.label;
  if (ui.parkDeployLabel) ui.parkDeployLabel.textContent = mode.deploy;
  if (ui.modesHint) ui.modesHint.textContent = mode.hint;
  if (ui.scoreGoal) ui.scoreGoal.textContent = `${mode.label} · BEST OF ${ROUNDS_TO_WIN * 2 - 1} · FIRST TO ${ROUND_WIN_SCORE}`;
  if (ui.teamCaption) ui.teamCaption.textContent = `TEAM KILLS · ${mode.label}`;
  if (ui.briefFormat) ui.briefFormat.textContent = `BEST OF ${ROUNDS_TO_WIN * 2 - 1}`;
  document.querySelectorAll('.mode-tile').forEach((tile) => {
    const on = tile.dataset.mode === mode.id;
    tile.classList.toggle('is-on', on);
    tile.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function setGameMode(id) {
  const next = MODES[id];
  if (!next) return;
  gameMode = next;
  settings.mode = next.id;
  saveSettings();
  syncModeUi();
  audio.ui();
}

function paintModeArt() {
  const self = settings.look;
  const bot = botLook('mode-card-blue');
  // A full squad for the team formats. Every slot has its own pose; the same
  // pose images are shared between formats, so the renderer builds ten riders
  // in total and the browser keeps the rest as cache hits.
  const poses = {
    duel: { red: ['duel-throw'], blue: ['duel-release'] },
    duo: { red: ['duel-throw', 'hips'], blue: ['duel-release', 'point'] },
    team: {
      red: ['duel-throw', 'duo-cheer', 'fists', 'hips', 'wave'],
      blue: ['duel-release', 'point', 'team-raise', 'cross', 'ready']
    }
  };
  const figure = (team, look, pose) => {
    const shot = lockerThumbs.rider(team, look, `mode-${team}-${pose}`, pose);
    return shot ? `<img src="${shot}" alt="" draggable="false" />` : '';
  };
  const art = {};
  for (const [mode, sides] of Object.entries(poses)) {
    const red = sides.red.map((pose) => figure('red', self, pose)).join('');
    const blue = sides.blue.map((pose) => figure('blue', bot, pose)).join('');
    art[mode] = `<span class="mode-fig-team red">${red}</span><span class="mode-fig-team blue">${blue}</span>`;
  }
  document.querySelectorAll('.mode-tile').forEach((tile) => {
    const box = tile.querySelector('.mode-tile-figs');
    if (!box || box.dataset.painted) return;
    const html = art[tile.dataset.mode];
    if (!html) return;
    box.innerHTML = html;
    box.dataset.painted = '1';
  });
}

function openModes() {
  audio.init();
  syncModeUi();
  paintModeArt();
  ui.modes?.classList.remove('hidden');
}

function closeModes() {
  ui.modes?.classList.add('hidden');
}

function roomInviteUrl() {
  const code = G.session?.code;
  if (!code) return location.origin + location.pathname;
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set('map', activeMapId());
  url.searchParams.set('join', code);
  return url.toString();
}

function copyRoomInvite() {
  const code = G.session?.code;
  if (!code) { showToast('No room code yet'); return; }
  const text = `Come play Snowdown — ${activeMatchup()} · room ${code}\n${roomInviteUrl()}`;
  copyText(text).then(() => {
    showToast('Invite link copied · room ' + code);
    audio.ui();
  });
}

// The pre-match board: every rider on the left in red, every rider on the
// right in blue, with the glowing seam and VS between them. It appears at the
// start of every match and uses the real roster, including bots.
function showLineup(seconds = 4.5) {
  if (!ui.lineup) return false;
  const players = [...G.roster.entries()].filter(([, p]) => p && (p.team === 'red' || p.team === 'blue'));
  if (!players.length) return false;
  const size = activeTeamSize();
  const order = ([id, p]) => (id === G.selfId ? 0 : p.bot ? 2 : 1);
  const bySide = (team) => players
    .filter(([, p]) => p.team === team)
    .sort((a, b) => order(a) - order(b) || String(a[1].name || '').localeCompare(String(b[1].name || '')));
  const card = ([id, info]) => {
    const look = info.look || botLook(id);
    const pic = lockerThumbs.rider(info.team, look, id);
    const tag = id === G.selfId ? 'YOU' : info.bot ? 'BOT' : 'RIDER';
    return `<article class="lineup-card${id === G.selfId ? ' is-me' : ''}">
      ${pic ? `<img src="${pic}" alt="" draggable="false" />` : ''}
      <b>${escapeHtml(info.name || 'RIDER')}</b>
      <small>${tag}</small>
    </article>`;
  };
  const red = bySide('red'), blue = bySide('blue');
  if (ui.lineupRedRoster) ui.lineupRedRoster.innerHTML = red.map(card).join('');
  if (ui.lineupBlueRoster) ui.lineupBlueRoster.innerHTML = blue.map(card).join('');
  ui.lineup.dataset.size = String(size);
  if (ui.lineupKicker) ui.lineupKicker.textContent = `${activeMode().name} · ${size} VS ${size}`;
  if (ui.lineupRound) ui.lineupRound.textContent = `ROUND ${G.round}`;
  if (ui.lineupRed) ui.lineupRed.textContent = String(G.teamScores.red || 0);
  if (ui.lineupBlue) ui.lineupBlue.textContent = String(G.teamScores.blue || 0);
  if (ui.lineupFormat) ui.lineupFormat.textContent = `${activeMatchup()} · FIRST TO ${ROUND_WIN_SCORE}`;
  if (ui.lineupCount) ui.lineupCount.textContent = String(Math.max(1, Math.ceil(seconds)));
  ui.lineup.classList.remove('hidden');
  ui.lineup.setAttribute('aria-hidden', 'false');
  hideRoundIntro();
  return true;
}

function hideLineup() {
  if (!ui.lineup) return;
  ui.lineup.classList.add('hidden');
  ui.lineup.setAttribute('aria-hidden', 'true');
}

// ---------------------------------------------------------------------------
// Matchmaking: find a room, wait for real riders, then vote on the snow.
// The host owns the room from the first second, so friends can actually join
// while the search is running; bots close any slot left at the end.
// ---------------------------------------------------------------------------
const MM = {
  active: false,
  role: null,
  phase: 'idle',
  mode: 'team',
  teamSize: 5,
  total: 10,
  code: '',
  endsAt: 0,
  timer: 0,
  options: [],
  votes: new Map(),
  voteCounts: {},
  myVote: '',
  chosen: '',
  nextCode: '',
  skipVote: false,
  reloading: false,
  finishSoon: false,
  lastHumans: 0
};

const mmMode = () => MODES[MM.mode] || gameMode;
const mmHumans = () => Math.max(1, G.session ? [...G.roster.values()].filter((p) => !p.bot).length : 1);
const mmWaitSeconds = () => Math.max(0, Math.ceil((MM.endsAt - Date.now()) / 1000));

function mmPickMaps() {
  const pool = [...PARKS];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, 2).map((p) => p.id);
}

function mmPaintCharacter() {
  if (!ui.mmChar) return;
  const src = lockerThumbs.riderPortrait(null, settings.look, settings.name || 'you');
  if (src) ui.mmChar.src = src;
}

function mmShowOverlay(show) {
  ui.matchmaking?.classList.toggle('hidden', !show);
  if (!show) ui.mapVote?.classList.add('hidden');
}

function mmHideVote() {
  ui.mapVote?.classList.add('hidden');
}

function mmPaintSearch() {
  const mode = mmMode();
  if (ui.mmMode) ui.mmMode.textContent = `${mode.name} · ${MM.teamSize} VS ${MM.teamSize}`;
  const humans = mmHumans();
  const waiting = MM.phase === 'waiting';
  if (ui.mmTitle) {
    ui.mmTitle.textContent = MM.phase === 'loading'
      ? 'Loading map...'
      : waiting ? `Waiting for players... (${humans}/${MM.total})` : 'Finding room...';
  }
  if (ui.mmSub) {
    ui.mmSub.textContent = MM.phase === 'loading'
      ? 'Rejoining the room on the new snow...'
      : waiting ? `Estimated wait time ${mmWaitSeconds()}s` : 'Estimated wait time 15s';
  }
  if (ui.mmCount) {
    ui.mmCount.textContent = `${humans} / ${MM.total} PLAYERS`;
    ui.mmCount.classList.toggle('hidden', !waiting && MM.phase !== 'loading');
  }
  if (ui.mmRoom) {
    ui.mmRoom.classList.toggle('hidden', !waiting || !MM.code);
    if (ui.mmCode) ui.mmCode.textContent = MM.code || '-----';
  }
}

function mmPublish(phase, extra = {}) {
  if (!G.session?.setLobby) return;
  G.session.setLobby({
    phase: phase || MM.phase,
    mode: MM.mode,
    teamSize: MM.teamSize,
    total: MM.total,
    humans: mmHumans(),
    code: extra.code || MM.code,
    map: extra.map || activeMapId(),
    endsAt: MM.endsAt,
    options: MM.options,
    votes: MM.voteCounts,
    chosen: MM.chosen,
    ...extra
  });
}

function mmStartClock() {
  clearInterval(MM.timer);
  MM.timer = setInterval(mmTick, 200);
}

function mmStopClock() {
  clearInterval(MM.timer);
  MM.timer = 0;
}

function mmTick() {
  if (!MM.active) return;
  const left = Math.max(0, MM.endsAt - Date.now());
  if (MM.phase === 'waiting') {
    const humans = mmHumans();
    if (ui.mmTitle) ui.mmTitle.textContent = `Waiting for players... (${humans}/${MM.total})`;
    if (ui.mmSub) ui.mmSub.textContent = `Estimated wait time ${Math.ceil(left / 1000)}s`;
    if (ui.mmCount) ui.mmCount.textContent = `${humans} / ${MM.total} PLAYERS`;
    if (MM.role === 'host' && left <= 0) mmFinishWaiting();
  } else if (MM.phase === 'vote') {
    if (ui.mvTimer) ui.mvTimer.textContent = String(Math.ceil(left / 1000));
    if (MM.role === 'host' && left <= 0) mmFinishVote();
  } else if (MM.phase === 'result') {
    if (ui.mvTimer) ui.mvTimer.textContent = String(Math.ceil(left / 1000));
    if (MM.role === 'host' && left <= 0) mmProceed(MM.chosen);
  }
}

function mmBegin(role, mode) {
  MM.active = true;
  MM.role = role;
  MM.phase = 'finding';
  MM.mode = mode.id;
  MM.teamSize = mode.size;
  MM.total = mode.size * 2;
  MM.code = '';
  MM.endsAt = 0;
  MM.options = [];
  MM.votes = new Map();
  MM.voteCounts = {};
  MM.myVote = '';
  MM.chosen = '';
  MM.nextCode = '';
  MM.skipVote = false;
  MM.reloading = false;
  MM.finishSoon = false;
  MM.lastHumans = 1;
  G.matchMode = mode.id;
  G.teamSize = mode.size;
  G.mode = 'menu';
  G.guestLobby = false;
  closeModes();
  closeParks();
  closePause();
  hideRoundIntro();
  hideLineup();
  hideResultCard();
  ui.menu.classList.add('hidden');
  ui.hud.classList.add('hidden');
  mmShowOverlay(true);
  mmPaintCharacter();
  mmPaintSearch();
  mmStartClock();
}

function mmInitMatchState(session) {
  G.session = session;
  G.selfId = 'host';
  G.phase = 'lobby';
  G.round = 1;
  G.roundWins = { red: 0, blue: 0 };
  G.teamScores = { red: 0, blue: 0 };
  G.roundTime = ROUND_TIME_MS;
  G.phaseEnds = 0;
  G.suddenDeath = false;
  G.matchOver = false;
  G.matchEnd = false;
  G.earned = 0;
  G.guestLobby = false;
  hideRoundIntro();
  hideLineup();
  hideResultCard();
  syncSelfTeam(true);
  presence?.setState(park.id, livePlayers());
  ui.hud.classList.add('hidden');
  ui.menu.classList.add('hidden');
  setMenuStatus('Ready.', 'ok');
}

async function startMatchmaking(opts = {}) {
  if (MM.active || G.session) return;
  const mode = gameMode;
  audio.init();
  audio.setVolume(settings.vol);
  if (isTouch) goImmersive();
  const name = playerName();
  settings.name = name;
  saveSettings();
  mmBegin('host', mode);
  MM.skipVote = !!opts.skipVote;
  try {
    const session = hostGame({
      name,
      look: settings.look,
      teamSize: mode.size,
      mode: mode.id,
      map: activeMapId(),
      roomCode: opts.roomCode || null,
      onState: handleState,
      onEvent: handleEvent,
      onRoster: handleRoster,
      onVote: mmHandleVote,
      onError: (msg) => { setMenuStatus(msg, 'err'); showToast(msg); },
      onClosed: () => {}
    });
    G.session = session;
    session.setLobby({ phase: 'finding', mode: mode.id, teamSize: mode.size, total: mode.size * 2, humans: 1, map: activeMapId(), endsAt: 0 });
    await Promise.all([session.start(), wait(1500)]);
    if (!MM.active || G.session !== session) { try { session.close(); } catch {} return; }
    mmInitMatchState(session);
    MM.code = session.code;
    MM.phase = 'waiting';
    MM.endsAt = Date.now() + (opts.party ? 7000 : 15000);
    mmPaintSearch();
    mmPublish('waiting');
    if (opts.party) clearPartyParams();
    showToast('Room ' + MM.code + ' · waiting for riders');
  } catch (err) {
    console.error(err);
    const msg = err.message || 'Could not open a room.';
    MM.active = false;
    mmStopClock();
    mmShowOverlay(false);
    try { G.session?.close(); } catch {}
    G.session = null;
    ui.menu.classList.remove('hidden');
    setMenuStatus(msg, 'err');
    showToast(msg);
  }
}

function mmFinishWaiting() {
  if (!MM.active || MM.role !== 'host' || MM.phase !== 'waiting') return;
  MM.finishSoon = false;
  if (MM.skipVote) {
    MM.phase = 'starting';
    mmStartMatch();
    return;
  }
  MM.phase = 'vote';
  MM.options = mmPickMaps();
  MM.votes = new Map();
  MM.voteCounts = {};
  for (const id of MM.options) MM.voteCounts[id] = 0;
  MM.myVote = '';
  MM.endsAt = Date.now() + 10000;
  ui.matchmaking?.classList.add('hidden');
  ui.mapVote?.classList.remove('hidden');
  mmRenderVote();
  mmPublish('vote');
}

function mmRecountVotes() {
  MM.voteCounts = {};
  for (const id of MM.options) MM.voteCounts[id] = 0;
  for (const [, map] of MM.votes) {
    if (Object.prototype.hasOwnProperty.call(MM.voteCounts, map)) MM.voteCounts[map]++;
  }
}

function mmRenderVote() {
  if (!ui.mvCards) return;
  const result = MM.phase === 'result';
  const totalVotes = Object.values(MM.voteCounts).reduce((n, v) => n + (Number(v) || 0), 0);
  if (ui.mvTitle) ui.mvTitle.textContent = result ? 'MAP CHOSEN' : 'CHOOSE THE MAP';
  if (ui.mvMode) ui.mvMode.textContent = `${MM.teamSize} VS ${MM.teamSize}`;
  if (ui.mvVotes) ui.mvVotes.textContent = `${totalVotes} / ${mmHumans()} VOTES`;
  if (ui.mvHint) ui.mvHint.textContent = result ? 'MAP LOCKED IN' : 'Majority wins · a tied vote is decided at random';
  if (ui.mvTimer) ui.mvTimer.textContent = String(mmWaitSeconds());
  ui.mvCards.innerHTML = MM.options.map((id) => {
    const info = PARKS.find((p) => p.id === id) || { id, name: id.toUpperCase(), tag: 'SNOWDOWN MAP', desc: '' };
    const count = Number(MM.voteCounts[id]) || 0;
    const mine = MM.myVote === id;
    const winner = result && MM.chosen === id;
    const loser = result && MM.chosen !== id;
    return `<button type="button" class="mv-card${mine ? ' is-mine' : ''}${winner ? ' is-winner' : ''}${loser ? ' is-loser' : ''}" data-map="${id}" style="--mv-a:${info.a || 'rgba(45, 89, 116, 0.65)'};--mv-b:${info.b || 'rgba(10, 34, 49, 0.84)'}">
      <span class="mv-art">
        <span class="mv-tag">MAP PREVIEW</span>
        <span class="mv-check" aria-hidden="true">&#10003;</span>
        <span class="mv-votecount"><b>${count}</b> VOTES</span>
      </span>
      <span class="mv-copy">
        <b>${escapeHtml(info.name)}</b>
        <small>${escapeHtml(info.tag || '')}</small>
        <em>${escapeHtml(info.desc || '')}</em>
      </span>
    </button>`;
  }).join('');
  if (MM.phase === 'vote') {
    ui.mvCards.querySelectorAll('.mv-card').forEach((card) => {
      card.addEventListener('click', () => mmCastVote(card.dataset.map));
    });
  }
}

function mmCastVote(map) {
  if (!MM.active || MM.phase !== 'vote' || !MM.options.includes(map)) return;
  MM.myVote = map;
  if (MM.role === 'guest') {
    G.session?.vote?.(map);
    mmRenderVote();
  } else {
    mmHandleVote(G.selfId || 'host', map);
  }
  audio.ui();
}

function mmHandleVote(id, map) {
  if (!MM.active || MM.role !== 'host' || MM.phase !== 'vote' || !MM.options.includes(map)) return;
  if (!G.roster.has(id)) return;
  MM.votes.set(id, map);
  mmRecountVotes();
  mmRenderVote();
  mmPublish('vote');
}

function mmFinishVote() {
  if (!MM.active || MM.role !== 'host' || MM.phase !== 'vote') return;
  mmRecountVotes();
  let best = -1;
  const leaders = [];
  for (const id of MM.options) {
    const count = Number(MM.voteCounts[id]) || 0;
    if (count > best) { best = count; leaders.length = 0; leaders.push(id); }
    else if (count === best) leaders.push(id);
  }
  MM.chosen = leaders[Math.floor(Math.random() * Math.max(1, leaders.length))] || MM.options[0];
  MM.phase = 'result';
  MM.endsAt = Date.now() + 2200;
  mmRenderVote();
  mmPublish('result');
}

function mmStartMatch() {
  if (!MM.active || MM.role !== 'host') return;
  MM.phase = 'starting';
  mmPublish('starting');
  MM.active = false;
  mmStopClock();
  mmShowOverlay(false);
  G.mode = 'playing';
  ui.hud.classList.remove('hidden');
  ui.menu.classList.add('hidden');
  closePause();
  hideRoundIntro();
  hideLineup();
  hideResultCard();
  syncSelfTeam(true);
  showToast('ROOM FOUND · ' + activeMatchup());
  setTimeout(() => { G.session?.armMatch?.(); }, 320);
}

function mmProceed(map) {
  if (!MM.active || MM.role !== 'host' || MM.phase !== 'result' || !map) return;
  if (map === activeMapId()) {
    mmStartMatch();
    return;
  }
  // The arena is built around one map per page. Hand the party a fresh room
  // code, then reload both sides onto the voted snow.
  MM.phase = 'loading';
  MM.nextCode = makeCode(5);
  mmPublish('loading', { map, code: MM.nextCode });
  mmShowOverlay(true);
  ui.mapVote?.classList.add('hidden');
  if (ui.mmTitle) ui.mmTitle.textContent = 'Loading map...';
  if (ui.mmSub) ui.mmSub.textContent = 'Rejoining the room on the new snow...';
  if (ui.mmCount) ui.mmCount.classList.add('hidden');
  if (ui.mmRoom) ui.mmRoom.classList.add('hidden');
  mmStopClock();
  MM.reloading = true;
  setTimeout(() => {
    const session = G.session;
    G.session = null;
    try { session?.close(); } catch {}
    const url = new URL(location.href);
    url.searchParams.set('map', map);
    url.searchParams.set('partyHost', '1');
    url.searchParams.set('partyCode', MM.nextCode);
    url.searchParams.set('mode', MM.mode);
    url.searchParams.delete('join');
    location.assign(url.toString());
  }, 700);
}

function mmApplyLobby(state) {
  if (!state || typeof state !== 'object') return;
  const mode = MODES[state.mode];
  if (mode) {
    MM.mode = mode.id;
    gameMode = mode;
    G.matchMode = mode.id;
    G.teamSize = mode.size;
    syncModeUi();
  }
  MM.total = Math.max(2, Number(state.total) || MM.teamSize * 2);
  if (state.code) MM.code = state.code;
  MM.endsAt = Number(state.endsAt) || 0;
  MM.options = Array.isArray(state.options) ? state.options.slice(0, 2) : MM.options;
  if (state.votes && typeof state.votes === 'object') MM.voteCounts = state.votes;
  if (state.chosen) MM.chosen = state.chosen;
  const phase = String(state.phase || 'waiting');
  if (phase === 'finding' || phase === 'waiting' || phase === 'loading') {
    MM.phase = phase;
    ui.mapVote?.classList.add('hidden');
    ui.matchmaking?.classList.remove('hidden');
    mmPaintSearch();
    if (phase === 'loading') {
      if (MM.reloading) return;
      MM.reloading = true;
      const map = state.map, code = state.code, m = state.mode || MM.mode;
      setTimeout(() => {
        if (!map || !code) return;
        const url = new URL(location.href);
        url.searchParams.set('map', map);
        url.searchParams.set('partyJoin', code);
        url.searchParams.set('mode', m);
        url.searchParams.delete('join');
        location.assign(url.toString());
      }, 320);
    }
  } else if (phase === 'vote' || phase === 'result') {
    MM.phase = phase;
    ui.matchmaking?.classList.add('hidden');
    ui.mapVote?.classList.remove('hidden');
    mmRenderVote();
  } else if (phase === 'starting') {
    MM.active = false;
    mmStopClock();
    mmShowOverlay(false);
  }
}

function mmCancel() {
  if (!MM.active && !G.session) return;
  const wasActive = MM.active;
  MM.active = false;
  mmStopClock();
  mmShowOverlay(false);
  if (!G.session) {
    ui.menu.classList.remove('hidden');
    return;
  }
  leaveGame(wasActive ? 'Search cancelled.' : '');
}

syncModeUi();

// ---------------------------------------------------------------------------
// Round result: a podium of the round's (or the match's) best shots, the
// points earned, and a live countdown to the next round. Both cards are on a
// clock, so nobody has to press anything to keep playing.
// ---------------------------------------------------------------------------
function renderPodium(top, selfId) {
  if (!ui.podium) return;
  if (!Array.isArray(top) || !top.length) { ui.podium.classList.add('hidden'); return; }
  const slots = [top[1], top[0], top[2]];
  const places = [2, 1, 3];
  ui.podium.innerHTML = slots.map((p, i) => {
    if (!p) return '';
    const team = p.team === 'blue' ? 'blue' : 'red';
    return `<div class="podium-slot place-${places[i]} ${team}${p.id === selfId ? ' is-me' : ''}">
      <span class="podium-kills">${p.k}<i>K</i></span>
      <span class="podium-bar" aria-hidden="true"></span>
      <span class="podium-name">${escapeHtml(p.name)}${p.bot ? '&nbsp;<i class="podium-bot">BOT</i>' : ''}</span>
      <span class="podium-place">${places[i]}</span>
    </div>`;
  }).join('');
  ui.podium.classList.remove('hidden');
}

function showResultCard({ kicker, title, sub, top, points = 0, next = 0, nextLabel = 'NEW ROUND IN', actions = false }) {
  renderPodium(top, G.selfId);
  if (ui.podiumPoints) {
    ui.podiumPoints.classList.toggle('hidden', !points);
    ui.podiumPoints.textContent = `+${points} SNOWZ`;
  }
  if (ui.podiumNext) {
    ui.podiumNext.classList.toggle('hidden', !next);
    const label = ui.podiumNext.querySelector('span');
    if (label) label.textContent = nextLabel;
    if (ui.podiumNextVal) ui.podiumNextVal.textContent = String(next);
  }
  ui.matchKicker.textContent = kicker;
  ui.matchText.textContent = title;
  ui.matchSub.textContent = sub;
  ui.matchBanner.classList.toggle('results', !!actions);
  ui.matchActions.classList.toggle('hidden', !actions);
  ui.matchBanner.classList.remove('hidden');
}

function hideResultCard() {
  ui.matchBanner.classList.add('hidden');
  ui.matchBanner.classList.remove('results');
  ui.matchActions.classList.add('hidden');
  ui.podium?.classList.add('hidden');
  ui.podiumPoints?.classList.add('hidden');
  ui.podiumNext?.classList.add('hidden');
}

function showMatchResult(msg) {
  const wins = msg.wins || G.roundWins;
  G.roundWins = { red: Number(wins.red) || 0, blue: Number(wins.blue) || 0 };
  G.matchOver = true;
  G.matchEnd = true;
  G.phase = 'matchEnd';
  G.mode = 'results';
  G.phaseEnds = (Number(msg.next) || 0) * 1000;
  if (msg.winner?.id && msg.winner.id === G.selfTeam) {
    G.earned += POINTS_MATCH_WIN;
    addPoints(POINTS_MATCH_WIN);
  }
  hideRoundIntro();
  ui.death.classList.add('hidden');
  ui.pause.classList.add('hidden');
  ui.toast.innerHTML = '';
  try { if (document.pointerLockElement) document.exitPointerLock(); } catch {}
  showResultCard({
    kicker: 'MATCH OVER',
    title: `${msg.winner?.name || 'WINNER'} WINS`,
    sub: `ROUNDS ${G.roundWins.red} – ${G.roundWins.blue} · ${activeMatchup()} · FIRST TO ${ROUND_WIN_SCORE}`,
    top: msg.top,
    points: G.earned,
    next: Number(msg.next) || 0,
    nextLabel: 'NEW MATCH IN',
    actions: true
  });
  updateTeamHud();
  audio.matchEnd();
}

// A fresh match runs on its own; if the pointer lock was dropped for the
// result card, the next click takes it back.
function resumeAfterResults() {
  closePause();
  ui.death.classList.add('hidden');
  if (!G.session) return;
  G.mode = 'playing';
  if (isTouch) { goImmersive(); return; }
  if (G.dead) return;
  const p = canvas.requestPointerLock?.();
  if (p && p.catch) p.catch(() => {});
  setTimeout(() => {
    if (document.pointerLockElement !== canvas) showToast('CLICK TO AIM');
  }, 700);
}

// ---------------------------------------------------------------------------
// Menu wiring
// ---------------------------------------------------------------------------
ui.sensRange.addEventListener('input', () => {
  settings.sens = Number(ui.sensRange.value);
  ui.sensVal.textContent = settings.sens.toFixed(2);
  saveSettings();
});
ui.volRange.addEventListener('input', () => {
  settings.vol = Number(ui.volRange.value);
  ui.volVal.textContent = Math.round(settings.vol * 100) + '%';
  audio.setVolume(settings.vol);
  radio.setVolume(settings.vol * RADIO_LEVEL);
  saveSettings();
});
ui.qualitySel.addEventListener('change', () => {
  settings.quality = ui.qualitySel.value;
  applyQuality(settings.quality);
  saveSettings();
});
ui.muteBtn.addEventListener('click', () => {
  audio.init();
  audio.setMuted(!audio.isMuted());
  ui.muteBtn.textContent = audio.isMuted() ? 'SOUND OFF' : 'SOUND ON';
  radio.setMuted(audio.isMuted());
});
// ---------------------------------------------------------------------------
// Radio: ten calm winter tracks with previous / play-pause / next. It lives
// outside the menu, so the same bar is there in the lobby and in a match.
// ---------------------------------------------------------------------------
const RADIO_LEVEL = 0.35; // music under the effects, like the old bed
const radioUi = {
  bar: $('radio'), play: $('radioPlay'), prev: $('radioPrev'), next: $('radioNext'),
  toggle: $('radioToggle'),
  title: $('radioTitle'), artist: $('radioArtist'), count: $('radioCount')
};
const radio = createRadio({
  volume: settings.vol * RADIO_LEVEL,
  onTrack: (track) => {
    if (radioUi.title) radioUi.title.textContent = track.title;
    if (radioUi.artist) radioUi.artist.textContent = track.artist;
    if (radioUi.count) radioUi.count.textContent = (track.index + 1) + '/' + track.count;
    radioUi.bar?.setAttribute('title', track.title + ' — ' + track.artist + ', CC BY 4.0');
  },
  onState: (state) => {
    if (!radioUi.play) return;
    radioUi.play.textContent = state.playing ? '\u275A\u275A' : '\u25B6';
    radioUi.play.setAttribute('aria-label', state.playing ? 'Pause' : 'Play');
    radioUi.bar?.classList.toggle('is-playing', state.playing);
  }
});
radioUi.play?.addEventListener('click', () => radio.toggle());
radioUi.next?.addEventListener('click', () => radio.next());
radioUi.prev?.addEventListener('click', () => radio.prev());

// On a phone the joystick owns the bottom-left corner, so the radio parks as a
// single note button under the top bar and opens only when it is tapped.
function setRadioCollapsed(collapsed) {
  radioUi.bar?.classList.toggle('is-collapsed', collapsed);
  radioUi.toggle?.setAttribute('aria-expanded', String(!collapsed));
  radioUi.toggle?.setAttribute('aria-label', collapsed ? 'Show radio' : 'Hide radio');
}
setRadioCollapsed(isTouch);
radioUi.toggle?.addEventListener('click', () => {
  setRadioCollapsed(!radioUi.bar?.classList.contains('is-collapsed'));
});

// The first real gesture starts the music, the same moment the sound engine
// wakes up. A press on the radio itself is left to its own button.
function wakeRadio(e) {
  if (e.target instanceof Element && e.target.closest('#radio')) return;
  if (e.type === 'keydown' && (e.code === 'KeyP' || e.code === 'KeyN')) return;
  window.removeEventListener('pointerdown', wakeRadio);
  window.removeEventListener('keydown', wakeRadio);
  if (!radio.playing) radio.play();
}
window.addEventListener('pointerdown', wakeRadio);
window.addEventListener('keydown', wakeRadio);

// Pointer lock keeps the mouse for the game, so during a match the radio
// answers these two keys as well.
window.addEventListener('keydown', (e) => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
  if (e.code === 'KeyP') radio.toggle();
  else if (e.code === 'KeyN') radio.next();
}, true);

ui.menuBtn.addEventListener('click', () => {
  if (G.matchOver) { leaveGame(); return; }
  if (document.pointerLockElement) document.exitPointerLock();
  else openPause();
});
ui.leaveBtn.addEventListener('click', () => leaveGame());
ui.resumeBtn.addEventListener('click', resumeGame);
ui.rematchBtn.addEventListener('click', () => {
  if (!G.session) return;
  G.matchOver = false;
  G.session.rematch?.();
  hideResultCard();
  resumeAfterResults();
});
ui.matchMenuBtn.addEventListener('click', () => leaveGame());

function setMenuStatus(text, cls = '') {
  ui.menuStatus.textContent = text;
  ui.menuStatus.className = 'c7-status ' + cls;
}

function setLoading(on, text = 'Loading…', progress = null) {
  ui.loading.classList.toggle('hidden', !on);
  ui.loading.classList.toggle('is-busy', on && progress == null);
  ui.loadingText.textContent = text;
  if (ui.loadingPct) ui.loadingPct.textContent = progress == null ? 'LOADING' : Math.round(progress * 100) + '%';
  if (progress != null) ui.loadingBar.style.width = Math.round(progress * 100) + '%';
  ui.hostBtn.disabled = on;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nextFrames = (n = 2) => new Promise((resolve) => {
  const tick = () => (--n <= 0 ? resolve() : requestAnimationFrame(tick));
  requestAnimationFrame(tick);
});


// ---------------------------------------------------------------------------
// Locker: category tiles on the left, the live rider on the right
// ---------------------------------------------------------------------------
const LOCKER_SLOTS = [
  { key: 'b', label: 'SHOES', item: 'WINTER SNEAKER', list: LOOK_PALETTES.boots, names: LOOK_PALETTES.names.boots, icon: 'shoe' },
  { key: 'h', label: 'HEADWEAR', item: 'BEANIE', list: LOOK_PALETTES.hat, names: LOOK_PALETTES.names.hat, icon: 'beanie' },
  { key: 'j', label: 'JACKET', item: 'SNOW SHELL', list: LOOK_PALETTES.jacket, names: LOOK_PALETTES.names.jacket, icon: 'jacket' },
  { key: 'g', label: 'GLOVES', item: 'SNOW MITTEN', list: LOOK_PALETTES.gloves, names: LOOK_PALETTES.names.gloves, icon: 'mitten' },
  { key: 'p', label: 'PANTS', item: 'RIPSTOP', list: LOOK_PALETTES.pants, names: LOOK_PALETTES.names.pants, icon: 'pants' }
];
let lockerSlotKey = null;
const slotOf = (key) => LOCKER_SLOTS.find((s) => s.key === key) || LOCKER_SLOTS[0];
const colorHex = (color) => '#' + new THREE.Color(color).getHexString();
const colorShade = (color, k) => colorHex(new THREE.Color(color).multiplyScalar(k));
const tintVars = (color) => `--i1:${colorHex(color)};--i2:${colorShade(color, 0.58)};--i3:${colorHex(new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.44))}`;
const lookIndex = (slot) => Math.max(0, settings.look[slot.key] || 0) % slot.list.length;

// Real 3D item renders for the locker tiles. One small off-screen renderer
// serves all cards; every tile is a snapshot of the same materials the rider
// wears, cached per item and colour.
const lockerThumbs = (() => {
  const LOOK_KEY = { shoe: 'b', beanie: 'h', jacket: 'j', mitten: 'g', pants: 'p' };
  const YAW = {
    shoe: Math.PI + 1.05,
    beanie: Math.PI + 0.35,
    jacket: Math.PI + 0.30,
    mitten: Math.PI + 0.55,
    pants: Math.PI + 0.35
  };
  const CAM = {
    shoe: { p: [2.95, 1.30, 3.30], t: [0, 0.60, 0] },
    default: { p: [2.55, 1.85, 3.35], t: [0, 0.72, 0] }
  };
  const cache = new Map();
  let renderer = null, scene = null, camera = null, floor = null;

  function dispose(obj) {
    obj.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  }

  function ensure() {
    if (renderer) return true;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: 'low-power'
      });
    } catch { renderer = null; return false; }
    renderer.setPixelRatio(1);
    renderer.setSize(720, 540, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setClearColor(0x000000, 0);

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(30, 4 / 3, 0.05, 30);
    scene.add(new THREE.HemisphereLight(0xd8ecff, 0x1a2c34, 1.5));
    const key = new THREE.DirectionalLight(0xfff3e2, 2.6);
    key.position.set(-2.2, 3.6, 2.8);
    key.castShadow = true;
    key.shadow.mapSize.set(512, 512);
    key.shadow.camera.left = -2.5;
    key.shadow.camera.right = 2.5;
    key.shadow.camera.top = 3.0;
    key.shadow.camera.bottom = -1.5;
    key.shadow.camera.near = 0.2;
    key.shadow.camera.far = 12;
    key.shadow.bias = -0.0008;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 4;
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xa8d8ff, 2.0);
    rim.position.set(2.8, 2.2, -2.0);
    scene.add(rim);
    const fill = new THREE.DirectionalLight(0xffe0c8, 0.8);
    fill.position.set(2.2, 0.8, 2.4);
    scene.add(fill);
    floor = new THREE.Mesh(
      new THREE.PlaneGeometry(9, 9),
      new THREE.ShadowMaterial({ color: 0x04121a, opacity: 0.32 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);
    return true;
  }

  function thumb(kind, colorIdx) {
    const key = `${kind}:${colorIdx}`;
    if (cache.has(key)) return cache.get(key);
    if (!ensure()) return '';
    const look = { ...settings.look, [LOOK_KEY[kind]]: colorIdx };
    const item = createLockerItem(kind, look);
    const box = new THREE.Box3().setFromObject(item);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    item.position.sub(center);
    const max = Math.max(size.x, size.y, size.z) || 1;
    const inner = new THREE.Group();
    inner.scale.setScalar(1.35 / max);
    inner.add(item);
    const pivot = new THREE.Group();
    pivot.add(inner);
    pivot.rotation.y = YAW[kind] || Math.PI;
    scene.add(pivot);
    pivot.updateMatrixWorld(true);
    const worldBox = new THREE.Box3().setFromObject(pivot);
    pivot.position.y -= worldBox.min.y;
    pivot.updateMatrixWorld(true);
    const cam = CAM[kind] || CAM.default;
    camera.position.set(cam.p[0], cam.p[1], cam.p[2]);
    camera.lookAt(cam.t[0], cam.t[1], cam.t[2]);
    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');
    scene.remove(pivot);
    dispose(item);
    cache.set(key, url);
    return url;
  }

  // A full rider snapshot for the mode cards, the match lineup and the join
  // window. Same renderer and lights as the locker tiles, so a red and a blue
  // rider read exactly like the characters on the mountain.
  function rider(team, look, seed = '', pose = 'idle') {
    return riderShot(team, look, seed, 'landscape', pose);
  }

  // The wait screen has a tall, narrow character slot. A portrait render keeps
  // the rider whole instead of cropping their arms off a landscape thumbnail.
  function riderPortrait(team, look, seed = '') {
    return riderShot(team, look, seed, 'portrait');
  }

  // The account avatar is the rider's own face, not a generic stock photo.
  function riderFace(team, look, seed = '') {
    return riderShot(team, look, seed, 'face');
  }

  // Static poses for the mode cards. The character rig is exposed, so these
  // freeze the throw at useful keyframes or lift an arm without running a
  // whole animation loop inside the thumbnail renderer.
  function applyRiderPose(ch, pose) {
    if (!pose || pose === 'idle') return;
    if (pose === 'duel-throw') {
      ch.setHeldBall?.(true);
      ch.armR.shoulder.rotation.x = 2.75;
      ch.armR.shoulder.rotation.z = 0.28;
      ch.armR.elbow.rotation.x = 0.65;
      ch.armL.shoulder.rotation.x = 0.9;
      ch.armL.shoulder.rotation.z = -0.18;
      ch.armL.elbow.rotation.x = 0.25;
      ch.torsoGroup.rotation.y = -0.2;
      ch.headGroup.rotation.y = 0.18;
      return;
    }
    if (pose === 'duel-release') {
      ch.armR.shoulder.rotation.x = 1.3;
      ch.armR.shoulder.rotation.z = 0.42;
      ch.armR.elbow.rotation.x = 1.15;
      ch.armL.shoulder.rotation.x = 1.15;
      ch.armL.shoulder.rotation.z = -0.34;
      ch.armL.elbow.rotation.x = 1.05;
      ch.torsoGroup.rotation.x = 0.1;
      ch.torsoGroup.rotation.y = 0.08;
      ch.headGroup.rotation.x = 0.1;
      return;
    }
    if (pose === 'duo-cheer') {
      ch.armR.shoulder.rotation.x = 2.82;
      ch.armR.shoulder.rotation.z = 0.34;
      ch.armR.elbow.rotation.x = 0.24;
      ch.armL.shoulder.rotation.x = 0.30;
      ch.armL.shoulder.rotation.z = -0.62;
      ch.armL.elbow.rotation.x = 0.55;
      ch.torsoGroup.rotation.z = -0.035;
      ch.headGroup.rotation.z = 0.06;
      return;
    }
    if (pose === 'point') {
      ch.armR.shoulder.rotation.x = 1.55;
      ch.armR.shoulder.rotation.z = 0.15;
      ch.armR.elbow.rotation.x = 0.1;
      ch.armL.shoulder.rotation.x = 0.2;
      ch.armL.shoulder.rotation.z = -0.7;
      ch.armL.elbow.rotation.x = 1.1;
      ch.torsoGroup.rotation.y = 0.12;
      ch.headGroup.rotation.y = 0.1;
      return;
    }
    if (pose === 'hips') {
      ch.armR.shoulder.rotation.x = 0.25;
      ch.armR.shoulder.rotation.z = 0.85;
      ch.armR.elbow.rotation.x = 1.15;
      ch.armL.shoulder.rotation.x = 0.25;
      ch.armL.shoulder.rotation.z = -0.85;
      ch.armL.elbow.rotation.x = 1.15;
      ch.torsoGroup.rotation.z = 0.03;
      return;
    }
    if (pose === 'wave') {
      ch.armL.shoulder.rotation.x = 2.8;
      ch.armL.shoulder.rotation.z = -0.35;
      ch.armL.elbow.rotation.x = 0.25;
      ch.armR.shoulder.rotation.x = 0.1;
      ch.armR.shoulder.rotation.z = 0.2;
      ch.armR.elbow.rotation.x = 0.25;
      ch.headGroup.rotation.z = -0.06;
      return;
    }
    if (pose === 'cross') {
      ch.armR.shoulder.rotation.x = 1.15;
      ch.armR.shoulder.rotation.z = -0.35;
      ch.armR.elbow.rotation.x = 1.55;
      ch.armL.shoulder.rotation.x = 1.15;
      ch.armL.shoulder.rotation.z = 0.35;
      ch.armL.elbow.rotation.x = 1.55;
      ch.torsoGroup.rotation.x = 0.03;
      return;
    }
    if (pose === 'ready') {
      ch.setHeldBall?.(true);
      ch.armR.shoulder.rotation.x = 1.1;
      ch.armR.shoulder.rotation.z = 0.5;
      ch.armR.elbow.rotation.x = 1.55;
      ch.armL.shoulder.rotation.x = 1.35;
      ch.armL.shoulder.rotation.z = -0.2;
      ch.armL.elbow.rotation.x = 0.15;
      ch.torsoGroup.rotation.y = -0.1;
      return;
    }
    if (pose === 'fists') {
      ch.armR.shoulder.rotation.x = 1.05;
      ch.armR.shoulder.rotation.z = 0.5;
      ch.armR.elbow.rotation.x = 1.9;
      ch.armL.shoulder.rotation.x = 1.05;
      ch.armL.shoulder.rotation.z = -0.5;
      ch.armL.elbow.rotation.x = 1.9;
      ch.torsoGroup.rotation.x = -0.05;
      return;
    }
    if (pose === 'team-raise') {
      ch.armR.shoulder.rotation.x = 2.78;
      ch.armR.shoulder.rotation.z = 0.48;
      ch.armR.elbow.rotation.x = 0.28;
      ch.armL.shoulder.rotation.x = 2.78;
      ch.armL.shoulder.rotation.z = -0.48;
      ch.armL.elbow.rotation.x = 0.28;
      ch.headGroup.rotation.x = -0.12;
    }
  }

  function riderShot(team, look, seed = '', mode = 'landscape', pose = 'idle') {
    const safeLook = { ...defaults.look, ...(look || {}) };
    const key = `rider:${mode}:${pose}:${team || 'self'}:${seed}:${safeLook.j}:${safeLook.s}:${safeLook.k}:${safeLook.h}:${safeLook.b}:${safeLook.g}:${safeLook.p}`;
    if (cache.has(key)) return cache.get(key);
    if (!ensure()) return '';
    let ch = null;
    try {
      ch = createCharacter(teamColorIdx(team, seed), teamLook(team, safeLook));
      ch.setHeldBall?.(false);
      ch.update(0.016, { speed: 0, grounded: true, yaw: Math.PI + 0.28 });
      applyRiderPose(ch, pose);
      scene.add(ch.root);
      ch.root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(ch.root);
      if (Number.isFinite(box.min.y)) ch.root.position.y -= box.min.y;
      ch.root.updateMatrixWorld(true);
      let lookAtY = 0.95;
      if (mode === 'portrait') {
        renderer.setSize(620, 900, false);
        camera.aspect = 620 / 900;
        camera.updateProjectionMatrix();
        camera.position.set(1.15, 1.35, 4.2);
        if (floor) floor.visible = false;
      } else if (mode === 'face') {
        renderer.setSize(512, 512, false);
        camera.aspect = 1;
        camera.updateProjectionMatrix();
        camera.position.set(0.35, 1.6, 1.75);
        lookAtY = 1.5;
        if (floor) floor.visible = false;
      } else {
        renderer.setSize(720, 540, false);
        camera.aspect = 4 / 3;
        camera.updateProjectionMatrix();
        camera.position.set(1.15, 1.4, 3.82);
      }
      camera.lookAt(0, lookAtY, 0);
      renderer.render(scene, camera);
      const url = renderer.domElement.toDataURL('image/png');
      cache.set(key, url);
      return url;
    } catch (err) {
      console.warn('rider thumb failed', err);
      return '';
    } finally {
      if (floor) floor.visible = true;
      renderer.setSize(720, 540, false);
      camera.aspect = 4 / 3;
      camera.updateProjectionMatrix();
      if (ch) {
        scene.remove(ch.root);
        ch.root.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
      }
    }
  }

  return { thumb, rider, riderPortrait, riderFace };
})();

function lookSummary() {
  const j = LOOK_PALETTES.names.jacket[settings.look.j % LOOK_PALETTES.jacket.length] || 'Blue';
  const h = LOOK_PALETTES.names.hat[settings.look.h % LOOK_PALETTES.hat.length] || 'Grey';
  const k = LOOK_PALETTES.names.skin[settings.look.k % LOOK_PALETTES.skin.length] || 'Light';
  return `${j} · ${h} · ${k}`;
}

function paintProfileFace() {
  const src = lockerThumbs.riderFace(null, settings.look, playerName());
  if (!src) return;
  if (ui.profileFace) ui.profileFace.src = src;
  if (ui.authFace) ui.authFace.src = src;
}

function paintLook() {
  if (ui.lookSummary) ui.lookSummary.textContent = lookSummary();
  if (ui.lookDots) {
    ui.lookDots.innerHTML = '';
    for (const slot of LOCKER_SLOTS) {
      const chip = document.createElement('i');
      chip.style.background = colorHex(slot.list[lookIndex(slot)]);
      ui.lookDots.appendChild(chip);
    }
  }
  paintProfileFace();
}

// ---------------------------------------------------------------------------
// Points: earned in matches, spent in the locker's item shop. The balance is
// device-local; the unlocks are the premium colours that came with it.
// ---------------------------------------------------------------------------
let wallet = 0;
try { wallet = Math.max(0, Math.floor(Number(localStorage.getItem('sbw.points')) || 0)); } catch {}
function saveWallet() {
  try { localStorage.setItem('sbw.points', String(wallet)); } catch {}
}
function paintWallet() {
  if (ui.pointsVal) ui.pointsVal.textContent = String(wallet);
  if (ui.menuCoins) ui.menuCoins.textContent = String(wallet);
  if (ui.shopCoins) ui.shopCoins.textContent = String(wallet);
  if (ui.sdBalance) ui.sdBalance.textContent = String(wallet);
}
function addPoints(n) {
  const gain = Math.max(0, Math.round(Number(n) || 0));
  if (!gain) return;
  wallet += gain;
  saveWallet();
  paintWallet();
}

// ---------------------------------------------------------------------------
// Shop catalogue. Sets of top + pants sit on top, twelve single pieces below;
// every entry is a colour slot of the locker palettes, so a purchase shows up
// on the rider right away and the palette colours that are not listed here
// stay free.
// ---------------------------------------------------------------------------
const SHOP_ITEMS = [
  { key: 'p', i: 3, name: 'ORBIT NYLON', price: 600, tag: 'BAGGY PANTS' },
  { key: 'p', i: 6, name: 'DENIM DRIFT', price: 600, tag: 'CARGO PANTS' },
  { key: 'p', i: 7, name: 'NIGHT CARGO', price: 600, tag: 'CARGO PANTS' },
  { key: 'j', i: 5, name: 'NIGHT SURVEY', price: 800, tag: 'TOPO HOODIE' },
  { key: 'j', i: 7, name: 'LIFT BLUE', price: 800, tag: 'HOODIE' },
  { key: 'j', i: 6, name: 'VOLT NOISE', price: 800, tag: 'CAMO HOODIE' },
  { key: 'h', i: 5, name: 'PURPLE POM', price: 450, tag: 'POM BEANIE' },
  { key: 'h', i: 2, name: 'GOLD CUFF', price: 450, tag: 'CUFF BEANIE' },
  { key: 'g', i: 4, name: 'SAND MITT', price: 350, tag: 'KNIT MITT' },
  { key: 'g', i: 5, name: 'FOREST MITT', price: 350, tag: 'KNIT MITT' },
  { key: 'b', i: 4, name: 'CHERRY BOOT', price: 500, tag: 'STRAP BOOT' },
  { key: 'b', i: 5, name: 'PINE BOOT', price: 500, tag: 'STRAP BOOT' }
];
const SHOP_SETS = [
  { id: 'night-survey', name: 'NIGHT SURVEY', parts: [['j', 5], ['p', 7]] },
  { id: 'volt-noise', name: 'VOLT NOISE', parts: [['j', 6], ['p', 3]] },
  { id: 'lift-blue', name: 'LIFT BLUE', parts: [['j', 7], ['p', 6]] }
];
const SET_DISCOUNT = 0.85;
const SLOT_LABEL = { j: 'JACKET', h: 'HEADWEAR', b: 'BOOTS', g: 'GLOVES', p: 'PANTS' };
const itemKey = (key, i) => key + ':' + i;
const SHOP_INDEX = new Map(SHOP_ITEMS.map((it) => [itemKey(it.key, it.i), it]));
function priceOf(slot, i) {
  const item = SHOP_INDEX.get(itemKey(slot.key, i));
  return item ? item.price : 0;
}
function isUnlocked(slot, i) {
  const key = itemKey(slot.key, i);
  return !SHOP_INDEX.has(key) || settings.unlocked.includes(key);
}
// A set costs its missing pieces with a small bundle discount, so buying one
// piece first never makes the set more expensive than the sum of its parts.
function setPrice(set) {
  const missing = set.parts.reduce((sum, [key, i]) => sum + (isUnlocked(slotOf(key), i) ? 0 : priceOf(slotOf(key), i)), 0);
  return Math.round(missing * SET_DISCOUNT / 10) * 10;
}

function unlockColour(key, i) {
  const id = itemKey(key, i);
  if (!settings.unlocked.includes(id)) settings.unlocked = [...settings.unlocked, id];
}
function equipColour(key, i) {
  settings.look[key] = i;
  saveSettings();
  paintLook();
  preview.refresh();
}
function buyColour(key, i) {
  const slot = slotOf(key);
  const price = priceOf(slot, i);
  if (!price || isUnlocked(slot, i)) return false;
  if (wallet < price) { showToast(`NEED ${price - wallet} MORE SNOWZ`); return false; }
  const item = SHOP_INDEX.get(itemKey(key, i));
  wallet -= price;
  saveWallet();
  unlockColour(key, i);
  saveSettings();
  equipColour(key, i);
  paintWallet();
  showToast(`UNLOCKED · ${item?.name || slot.names[i] || slot.item}`);
  renderShop();
  if (lockerSlotKey) renderLockerDetail(slotOf(lockerSlotKey));
  return true;
}
function buySet(set) {
  const price = setPrice(set);
  if (!price) {
    for (const [key, i] of set.parts) equipColour(key, i);
    showToast(`EQUIPPED · ${set.name}`);
    renderShop();
    return true;
  }
  if (wallet < price) { showToast(`NEED ${price - wallet} MORE SNOWZ`); return false; }
  wallet -= price;
  saveWallet();
  for (const [key, i] of set.parts) { unlockColour(key, i); equipColour(key, i); }
  saveSettings();
  paintWallet();
  showToast(`UNLOCKED · ${set.name} SET`);
  renderShop();
  return true;
}

function rarityOf(price) {
  if (price >= 750) return { key: 'legendary', label: 'LEGENDARY' };
  if (price >= 550) return { key: 'epic', label: 'EPIC' };
  return { key: 'rare', label: 'RARE' };
}

function pricePill(price, owned, suffix = '') {
  if (owned) return '<span class="shop-price is-owned"><i aria-hidden="true">&#10003;</i>OWNED</span>';
  return `<span class="shop-price"><i aria-hidden="true">&#10052;</i>${price}${suffix ? `<em>${suffix}</em>` : ''}</span>`;
}

function setCard(set) {
  const price = setPrice(set);
  const owned = price === 0;
  const full = set.parts.reduce((sum, [key, i]) => sum + priceOf(slotOf(key), i), 0);
  const rarity = rarityOf(full);
  const [top, pants] = set.parts;
  return `<button type="button" class="shop-set is-${rarity.key}${owned ? ' is-owned' : ''}" data-set="${set.id}">
    <span class="shop-set-copy">
      ${pricePill(price, owned, 'SET')}
      <small>${rarity.label} &middot; TOP + PANTS</small>
      <b>${set.name}</b>
    </span>
    <span class="shop-set-art">
      <img src="${lockerThumbs.thumb('jacket', top[1])}" alt="" draggable="false" />
      <img src="${lockerThumbs.thumb('pants', pants[1])}" alt="" draggable="false" />
    </span>
  </button>`;
}

function itemCard(item) {
  const slot = slotOf(item.key);
  const owned = isUnlocked(slot, item.i);
  const rarity = rarityOf(item.price);
  return `<button type="button" class="shop-item is-${rarity.key}${owned ? ' is-owned' : ''}" data-item="${itemKey(item.key, item.i)}">
    ${pricePill(item.price, owned)}
    <span class="shop-item-art"><img src="${lockerThumbs.thumb(slot.icon, item.i)}" alt="" draggable="false" /></span>
    <span class="shop-item-tag">${rarity.label} &middot; ${item.tag || SLOT_LABEL[item.key]}</span>
    <span class="shop-item-name">${item.name}</span>
  </button>`;
}

function renderShop() {
  if (ui.shopSets) ui.shopSets.innerHTML = SHOP_SETS.map(setCard).join('');
  if (ui.shopItems) ui.shopItems.innerHTML = SHOP_ITEMS.map(itemCard).join('');
  paintWallet();
}

// ---------------------------------------------------------------------------
// Shop detail: one item or one set, with the rider on a live turntable. The
// catalogue stays behind this panel, so a click never buys anything by itself.
// ---------------------------------------------------------------------------
let shopDetailState = null;
let shopPiecesOpen = true;

const setPartsLabel = (parts) => parts.map(([key]) => SLOT_LABEL[key]).join(' AND ');

function shopDetailData() {
  if (!shopDetailState) return null;
  const isSet = shopDetailState.kind === 'set';
  const set = isSet ? SHOP_SETS.find((s) => s.id === shopDetailState.setId) : null;
  const item = isSet ? null : SHOP_INDEX.get(itemKey(shopDetailState.key, shopDetailState.i));
  if (!set && !item) return null;
  const parts = set ? set.parts : [[item.key, item.i]];
  const price = set ? setPrice(set) : item.price;
  const full = parts.reduce((sum, [key, i]) => sum + (isUnlocked(slotOf(key), i) ? 0 : priceOf(slotOf(key), i)), 0);
  return {
    kind: isSet ? 'set' : 'item', set, item, parts, full, price,
    owned: set ? price === 0 : isUnlocked(slotOf(item.key), item.i),
    equipped: parts.every(([key, i]) => settings.look[key] === i)
  };
}

function pieceRow(key, i) {
  const item = SHOP_INDEX.get(itemKey(key, i));
  if (!item) return '';
  const slot = slotOf(key);
  const owned = isUnlocked(slot, i);
  const rarity = rarityOf(item.price);
  return `<button type="button" class="sd-piece" data-sd-key="${key}" data-sd-i="${i}">
    <span class="sd-piece-art"><img src="${lockerThumbs.thumb(slot.icon, i)}" alt="" draggable="false" /></span>
    <span class="sd-piece-copy"><small>${SLOT_LABEL[key]} &middot; ${rarity.label}</small><b>${item.name}</b></span>
    <span class="sd-piece-state${owned ? ' is-owned' : ''}">${owned ? '&#10003; OWNED' : `&#10052; ${item.price}`}</span>
  </button>`;
}

function renderShopDetail() {
  const data = shopDetailData();
  if (!data || !ui.sdTitle) return;
  const { kind, parts, full, price, owned, equipped } = data;
  const title = kind === 'set' ? data.set.name : data.item.name;
  const discount = full > price && price > 0 ? Math.round((1 - price / full) * 100) : 0;

  ui.sdKicker.textContent = kind === 'set'
    ? `THE SET \u00b7 ${parts.length} ITEM${parts.length === 1 ? '' : 'S'}`
    : `THE ${SLOT_LABEL[data.item.key]} \u00b7 1 ITEM`;
  ui.sdTitle.textContent = title;
  ui.sdBuyArt.innerHTML = parts
    .map(([key, i]) => `<img src="${lockerThumbs.thumb(slotOf(key).icon, i)}" alt="" draggable="false" />`)
    .join('');
  ui.sdBuyKicker.textContent = kind === 'set'
    ? `${parts.length} ITEMS \u00b7 ${setPartsLabel(parts)}`
    : `${rarityOf(data.item.price).label} \u00b7 ${data.item.tag || SLOT_LABEL[data.item.key]}`;
  ui.sdBuyName.textContent = kind === 'set' ? 'THE SET' : `THE ${SLOT_LABEL[data.item.key]}`;
  ui.sdOldPrice.textContent = `${full}`;
  ui.sdOldPrice.classList.toggle('hidden', !discount);
  ui.sdPrice.textContent = owned ? 'OWNED' : `${price}`;
  ui.sdPrice.classList.toggle('is-owned', owned);
  ui.sdDiscount.textContent = discount ? `${discount}% OFF` : '';
  ui.sdDiscount.classList.toggle('hidden', !discount);
  ui.sdBalance.textContent = String(wallet);

  const done = owned && equipped;
  ui.sdBuyBtn.textContent = done ? 'EQUIPPED'
    : owned ? (kind === 'set' ? 'EQUIP SET' : 'EQUIP')
    : (kind === 'set' ? `BUY SET \u00b7 ${price} SNOWZ` : `BUY \u00b7 ${price} SNOWZ`);
  ui.sdBuyBtn.disabled = done;
  ui.sdBuyBtn.classList.toggle('is-equipped', done);

  ui.sdPiecesToggle.classList.toggle('hidden', kind !== 'set');
  ui.sdPiecesLabel.textContent = `EVERY PIECE, SOLD ALONE \u00b7 ${parts.length}`;
  ui.sdPieces.innerHTML = kind === 'set' ? parts.map(([key, i]) => pieceRow(key, i)).join('') : '';
  ui.sdPieces.classList.toggle('hidden', kind !== 'set' || !shopPiecesOpen);
  ui.sdPiecesToggle.setAttribute('aria-expanded', String(kind === 'set' && shopPiecesOpen));
  ui.sdPiecesToggle.querySelector('i').textContent = shopPiecesOpen ? '\u25be' : '\u25b8';
}

function openShopDetail(state) {
  if (!ui.shop) return;
  shopDetailState = state;
  const data = shopDetailData();
  if (!data) { shopDetailState = null; return; }
  shopPiecesOpen = true;
  ui.shop.classList.add('is-detail');
  ui.shopDetail?.classList.remove('hidden');
  const left = ui.shopDetail?.querySelector('.sd-left');
  if (left) left.scrollTop = 0;
  if (ui.shopDetail) ui.shopDetail.scrollTop = 0;
  renderShopDetail();
  shopPreview.setLook(Object.fromEntries(data.parts));
  shopPreview.show();
}

function closeShopDetail() {
  shopDetailState = null;
  ui.shop?.classList.remove('is-detail');
  ui.shopDetail?.classList.add('hidden');
  shopPreview.hide();
}

function buyFromShopDetail() {
  const data = shopDetailData();
  if (!data) return;
  if (data.kind === 'set') {
    if (!buySet(data.set)) return;
  } else if (data.owned) {
    equipColour(data.item.key, data.item.i);
    showToast(`EQUIPPED \u00b7 ${data.item.name}`);
  } else if (!buyColour(data.item.key, data.item.i)) return;
  renderShopDetail();
}

function openShop() {
  if (!ui.shop) return;
  closeInfo();
  closeParks();
  ui.optionsPanel?.classList.add('hidden');
  setCustomizer(false);
  closeShopDetail();
  ui.shop.classList.remove('hidden');
  renderShop();
  const body = ui.shop.querySelector('.shop-body');
  if (body) body.scrollTop = 0;
}

function closeShop() {
  closeShopDetail();
  ui.shop?.classList.add('hidden');
}

paintWallet();

function lockerCard(slot) {
  const idx = lookIndex(slot);
  const color = slot.list[idx];
  // The beanie is a single cap, not a colour rack: one tile, no swatch.
  const oneCap = slot.key === 'h';
  const name = oneCap ? 'BEANIE' : slot.item;
  return `<button type="button" class="locker-card" data-slot="${slot.key}" aria-label="${slot.label}: ${name}">
    <span class="locker-card-art"><img src="${lockerThumbs.thumb(slot.icon, idx)}" alt="" draggable="false" /></span>
    ${oneCap ? '' : `<span class="locker-card-swat" style="background:${colorHex(color)}"></span>`}
    <span class="locker-card-copy"><span class="locker-card-tag">${slot.label}</span><span class="locker-card-name">${name}</span></span>
  </button>`;
}

function renderLockerGrid() {
  if (!ui.lockerGrid) return;
  ui.lockerGrid.innerHTML = LOCKER_SLOTS.map(lockerCard).join('');
}

function lockerSwatches(slot, attr = 'data-color') {
  const idx = lookIndex(slot);
  return slot.list.map((color, i) => {
    const locked = !isUnlocked(slot, i);
    const price = priceOf(slot, i);
    const name = slot.names[i] || String(i + 1);
    return `<button type="button" class="locker-sw${i === idx ? ' is-on' : ''}${locked ? ' is-locked' : ''}" ${attr}="${i}" style="--sw:${colorHex(color)}" aria-label="${locked ? `${name} — ${price} Snowz` : name}" aria-pressed="${i === idx}"></button>`;
  }).join('');
}

function renderLockerDetail(slot) {
  if (!slot || !ui.lockerDetailBody) return;
  ui.lockerDetailTitle.textContent = slot.label;
  if (slot.key === 'h') {
    const skinSlot = { key: 'k', list: LOOK_PALETTES.skin, names: LOOK_PALETTES.names.skin };
    const skinIdx = lookIndex(skinSlot);
    const hatIdx = lookIndex(slot);
    ui.lockerDetailBody.innerHTML = `
      <div class="locker-block">
        <div class="locker-block-head"><span>SKIN TONE</span><b>${skinSlot.names[skinIdx]}</b></div>
        <div class="locker-swatches">${lockerSwatches(skinSlot, 'data-skin')}</div>
      </div>
      <div class="locker-block">
        <div class="locker-block-head"><span>HEADWEAR</span><b>BEANIE</b></div>
        <div class="locker-item-grid">
          <div class="locker-item is-on">
            <span class="locker-item-art"><img src="${lockerThumbs.thumb('beanie', hatIdx)}" alt="" draggable="false" /></span>
            <span class="locker-item-check" aria-hidden="true">&#10003;</span>
            <span class="locker-item-copy"><small>CAP</small><b>BEANIE</b><em>EQUIPPED</em></span>
          </div>
        </div>
      </div>`;
    return;
  }
  const idx = lookIndex(slot);
  const color = slot.list[idx];
  ui.lockerDetailBody.innerHTML = `
    <div class="locker-block">
      <div class="locker-block-head"><span>ITEM</span><b>${slot.item}</b></div>
      <div class="locker-item-grid">
        <div class="locker-item is-on">
          <span class="locker-item-art"><img src="${lockerThumbs.thumb(slot.icon, idx)}" alt="" draggable="false" /></span>
          <span class="locker-item-check" aria-hidden="true">&#10003;</span>
          <span class="locker-item-copy"><small>STANDARD</small><b>${slot.item}</b><em>FREE</em></span>
        </div>
      </div>
    </div>
    <div class="locker-block">
      <div class="locker-block-head"><span>COLOR</span><b>${slot.names[idx]}</b></div>
      <div class="locker-swatches">${lockerSwatches(slot)}</div>
    </div>`;
}

function openLockerSlot(key) {
  lockerSlotKey = key;
  if (!ui.lockerMain || !ui.lockerDetail) return;
  ui.lockerMain.classList.add('hidden');
  ui.lockerDetail.classList.remove('hidden');
  renderLockerDetail(slotOf(key));
  const body = ui.lockerDetail.parentElement;
  if (body) body.scrollTop = 0;
}

function showLockerMain() {
  lockerSlotKey = null;
  if (!ui.lockerMain || !ui.lockerDetail) return;
  ui.lockerDetail.classList.add('hidden');
  ui.lockerMain.classList.remove('hidden');
  renderLockerGrid();
  paintLook();
  const body = ui.lockerDetail.parentElement;
  if (body) body.scrollTop = 0;
}

function applyLockerColor(key, index) {
  if (!Number.isInteger(index)) return;
  const lengths = { j: LOOK_PALETTES.jacket.length, h: LOOK_PALETTES.hat.length, k: LOOK_PALETTES.skin.length, b: LOOK_PALETTES.boots.length, g: LOOK_PALETTES.gloves.length, p: LOOK_PALETTES.pants.length };
  if (!(key in lengths)) return;
  const slot = slotOf(key);
  if (!isUnlocked(slot, index)) { buyColour(key, index); return; }
  if (settings.look[key] === index) return;
  settings.look[key] = index % lengths[key];
  saveSettings();
  paintLook();
  preview.refresh();
  if (lockerSlotKey) renderLockerDetail(slotOf(lockerSlotKey));
}

function setCustomizer(open) {
  if (!ui.customize) return;
  ui.customize.classList.toggle('hidden', !open);
  document.body.classList.toggle('locker-open', open);
  ui.customizeBtn?.setAttribute('aria-expanded', String(open));
  if (!open) { lockerSlotKey = null; return; }
  setMenuTab('look');
  showLockerMain();
}

function createShowcase(canvas) {
  if (!canvas) return { refresh() {}, show() {}, hide() {}, spin() {}, setLook() {} };
  let renderer = null, scene = null, camera = null, ch = null;
  let raf = 0, last = 0, running = false, clock = 0;
  let overrideLook = null;
  // The showcase never spins by itself: the visitor drags to turn it and the
  // angle stays where the mitten let go. A little inertia, no spring-back.
  let yaw = Math.PI, yawVel = 0, dragging = false, dragX = 0;

  function ensure() {
    if (renderer) return;
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    // real shadows: they carve the sleeve out of the jacket and put the boots
    // on the snow instead of letting the character float
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(31, 1, 0.05, 20);
    camera.position.set(0, 1.0, 4.02);
    camera.lookAt(0, 0.92, 0);

    scene.add(new THREE.HemisphereLight(0xd6e8ff, 0x22303b, 1.45));
    const key = new THREE.DirectionalLight(0xfff1dd, 2.9);
    key.position.set(-2.0, 3.0, 2.5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -1.9;
    key.shadow.camera.right = 1.9;
    key.shadow.camera.top = 2.4;
    key.shadow.camera.bottom = -1.4;
    key.shadow.camera.near = 0.2;
    key.shadow.camera.far = 10;
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 4;
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x9fd2ff, 2.1);
    rim.position.set(2.4, 1.9, -2.4);
    scene.add(rim);
    const fill = new THREE.DirectionalLight(0xffd9c2, 0.7);
    fill.position.set(2.2, 0.6, 1.8);
    scene.add(fill);
    // candle-warm backlight: a thin gold edge on the beanie and shoulders,
    // the way the moon in the lobby art sits behind the rider
    const warmth = new THREE.DirectionalLight(0xffcf9a, 0.9);
    warmth.position.set(-1.5, 1.7, -2.3);
    scene.add(warmth);
    // soft frontal fill keeps the sleeve tubes from reading as dark slabs
    const front = new THREE.DirectionalLight(0xeaf4ff, 0.55);
    front.position.set(0.5, 1.3, 3.4);
    scene.add(front);

    // the key light casts a real silhouette onto this invisible catcher; the
    // sprite below only adds the soft ambient occlusion at the feet
    const catcher = new THREE.Mesh(
      new THREE.PlaneGeometry(4.4, 4.4),
      new THREE.ShadowMaterial({ color: 0x07131c, opacity: 0.38 })
    );
    catcher.rotation.x = -Math.PI / 2;
    catcher.position.y = 0.002;
    catcher.receiveShadow = true;
    scene.add(catcher);

    // soft contact shadow only: no pedestal, no frame, so the character floats
    const shadowCanvas = document.createElement('canvas');
    shadowCanvas.width = shadowCanvas.height = 128;
    const sctx = shadowCanvas.getContext('2d');
    const grad = sctx.createRadialGradient(64, 64, 4, 64, 64, 62);
    grad.addColorStop(0, 'rgba(3,10,18,0.55)');
    grad.addColorStop(0.55, 'rgba(3,10,18,0.24)');
    grad.addColorStop(1, 'rgba(3,10,18,0)');
    sctx.fillStyle = grad;
    sctx.fillRect(0, 0, 128, 128);
    const shadowTex = new THREE.CanvasTexture(shadowCanvas);
    const shadow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: shadowTex, transparent: true, depthWrite: false, opacity: 0.55
    }));
    shadow.scale.set(1.32, 0.42, 1);
    shadow.position.set(0, 0.012, 0);
    scene.add(shadow);
  }

  function build() {
    if (!scene) return;
    if (ch) scene.remove(ch.root);
    const look = overrideLook || settings.look;
    ch = createCharacter(characterColor(settings.name || 'du'), look);
    ch.root.position.set(0, 0, 0);
    ch.setHeldBall?.(true);
    scene.add(ch.root);
    pose(0);
  }

  function pose(dt) {
    if (!ch) return;
    // the character owns its root yaw, so the turn goes through update() --
    // that keeps the idle lean and turn smoothing in one place
    ch.update(dt, { speed: 0, grounded: true, yaw });
    // Relaxed stance: both sleeves hang beside the jacket and the right mitten
    // carries the snowball at hip height. Keep the character's own breathing,
    // weight shift and glance, and only offset the arms enough for the pose --
    // the old override froze them into a mannequin.
    const sway = Math.sin(clock * 1.3) * 0.012;
    ch.armR.shoulder.rotation.x += 0.02 + sway * 0.6;
    ch.armR.shoulder.rotation.z += 0.02;
    ch.armR.elbow.rotation.x = 0.15 + Math.sin(clock * 1.55 + 0.5) * 0.02;
    ch.armL.shoulder.rotation.x -= 0.02 + sway * 0.6;
    ch.armL.shoulder.rotation.z -= 0.005;
    ch.armL.elbow.rotation.x = 0.11 + Math.sin(clock * 1.55 + 1.4) * 0.018;
    ch.headGroup.rotation.y += Math.sin(clock * 0.37) * 0.05;
    ch.headGroup.rotation.x += Math.sin(clock * 0.9) * 0.01;
  }

  // drag the character to turn it; nothing rotates him on its own
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    dragging = true;
    dragX = e.clientX;
    yawVel = 0;
    canvas.classList.add('is-grabbing');
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - dragX;
    dragX = e.clientX;
    yaw += dx * 0.0095;
    yawVel = dx * 0.30;
  });
  function endDrag(e) {
    if (!dragging) return;
    dragging = false;
    canvas.classList.remove('is-grabbing');
    try { if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId); } catch {}
  }
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  function resize() {
    if (!renderer) return;
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
    if (canvas.width !== Math.floor(w * renderer.getPixelRatio()) || canvas.height !== Math.floor(h * renderer.getPixelRatio())) {
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
  }

  function frame(t) {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (t - last) / 1000 || 0.016);
    last = t;
    clock += dt;
    if (!dragging && yawVel !== 0) {
      yaw += yawVel * dt;
      yawVel *= Math.exp(-8 * dt);
      if (Math.abs(yawVel) < 0.15) yawVel = 0;
    }
    resize();
    pose(dt);
    renderer.render(scene, camera);
  }

  return {
    refresh() { ensure(); build(); },
    setLook(look) {
      overrideLook = look ? { ...settings.look, ...look } : null;
      if (renderer) build();
    },
    spin(step) {
      ensure();
      yaw += step * 0.52;
      yawVel = 0;
    },
    show() {
      ensure();
      if (!ch) build();
      if (running) return;
      running = true;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    },
    hide() {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }
  };
}

const preview = createShowcase(ui.preview);
const shopPreview = createShowcase(ui.shopPreview);

ui.customizeBtn?.addEventListener('click', () => setCustomizer(true));
ui.customizeClose?.addEventListener('click', () => setCustomizer(false));
ui.lockerBack?.addEventListener('click', () => showLockerMain());
ui.shopClose?.addEventListener('click', closeShop);
ui.shopSets?.addEventListener('click', (e) => {
  const btn = e.target instanceof Element ? e.target.closest('[data-set]') : null;
  if (!(btn instanceof HTMLElement)) return;
  const set = SHOP_SETS.find((s) => s.id === btn.dataset.set);
  if (set) openShopDetail({ kind: 'set', setId: set.id });
});
ui.shopItems?.addEventListener('click', (e) => {
  const btn = e.target instanceof Element ? e.target.closest('[data-item]') : null;
  if (!(btn instanceof HTMLElement) || !btn.dataset.item) return;
  const [key, i] = btn.dataset.item.split(':');
  openShopDetail({ kind: 'item', key, i: Number(i) });
});
ui.sdBack?.addEventListener('click', closeShopDetail);
ui.sdBuyBtn?.addEventListener('click', buyFromShopDetail);
ui.sdPiecesToggle?.addEventListener('click', () => {
  shopPiecesOpen = !shopPiecesOpen;
  renderShopDetail();
});
ui.sdPieces?.addEventListener('click', (e) => {
  const row = e.target instanceof Element ? e.target.closest('[data-sd-key]') : null;
  if (!(row instanceof HTMLElement)) return;
  openShopDetail({ kind: 'item', key: row.dataset.sdKey, i: Number(row.dataset.sdI) });
});
ui.sdSpinL?.addEventListener('click', () => shopPreview.spin(-1));
ui.sdSpinR?.addEventListener('click', () => shopPreview.spin(1));
ui.lockerGrid?.addEventListener('click', (e) => {
  const card = e.target instanceof Element ? e.target.closest('[data-slot]') : null;
  if (card instanceof HTMLElement && card.dataset.slot) openLockerSlot(card.dataset.slot);
});
ui.lockerDetailBody?.addEventListener('click', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;
  const color = target.closest('[data-color]');
  if (color instanceof HTMLElement && lockerSlotKey) {
    applyLockerColor(lockerSlotKey, Number(color.dataset.color));
    return;
  }
  const hat = target.closest('[data-hat]');
  if (hat instanceof HTMLElement) { applyLockerColor('h', Number(hat.dataset.hat)); return; }
  const skin = target.closest('[data-skin]');
  if (skin instanceof HTMLElement) applyLockerColor('k', Number(skin.dataset.skin));
});
ui.lockerSpinL?.addEventListener('click', () => preview.spin(-1));
ui.lockerSpinR?.addEventListener('click', () => preview.spin(1));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (ui.shop && !ui.shop.classList.contains('hidden')) {
    e.stopPropagation();
    if (shopDetailState) closeShopDetail();
    else closeShop();
    return;
  }
  if (ui.accountPanel && !ui.accountPanel.classList.contains('hidden')) {
    e.stopPropagation();
    closeAccount();
    return;
  }
  if (ui.friendsPanel && !ui.friendsPanel.classList.contains('hidden')) {
    e.stopPropagation();
    ui.friendsPanel.classList.add('hidden');
    return;
  }
  if (ui.infoPanel && !ui.infoPanel.classList.contains('hidden')) {
    e.stopPropagation();
    ui.infoPanel.classList.add('hidden');
    return;
  }
  if (ui.optionsPanel && !ui.optionsPanel.classList.contains('hidden')) {
    e.stopPropagation();
    ui.optionsPanel.classList.add('hidden');
    return;
  }
  if (!ui.customize || ui.customize.classList.contains('hidden')) return;
  e.stopPropagation();
  if (lockerSlotKey) {
    showLockerMain();
    ui.lockerGrid?.querySelector('[data-slot]')?.focus({ preventScroll: true });
    return;
  }
  setCustomizer(false);
  ui.customizeBtn?.focus({ preventScroll: true });
});

function setMenuTab(name) {
  document.querySelectorAll('.c7-tab[data-menu-tab], .c7-icon-btn[data-menu-tab]').forEach((tab) => {
    tab.classList.toggle('is-on', tab.dataset.menuTab === name);
  });
}
function closeInfo() { ui.infoPanel?.classList.add('hidden'); }

// ---------------------------------------------------------------------------
// Counters for the owner-only stats page (/stats.html). Three anonymous
// numbers and nothing about the player: one random id per browser, no name,
// no address. The beacon goes to this same site, so the page only counts
// traffic that actually reached the game.
// ---------------------------------------------------------------------------
const VISITOR_KEY = 'sbw.visitor';
const VISIT_KEY = 'sbw.statsSeen';
const NOCOUNT_KEY = 'sbw.noCount';
const PLAYER_KEY = 'sbw.knownPlayer';
let visitorId = '';
try { visitorId = localStorage.getItem(VISITOR_KEY) || ''; } catch {}
if (!/^[a-z0-9]{10,40}$/.test(visitorId)) {
  try {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    visitorId = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    visitorId = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  }
  try { localStorage.setItem(VISITOR_KEY, visitorId); } catch {}
}
function track(event) {
  try {
    // Once the stats page has been unlocked with the key, this browser stops
    // counting: no IP, no cookie, just a flag it keeps for itself.
    if (localStorage.getItem(NOCOUNT_KEY) === '1') return;
    const body = JSON.stringify({ e: event, id: visitorId });
    if (navigator.sendBeacon) {
      navigator.sendBeacon('/api/track', new Blob([body], { type: 'text/plain' }));
    } else {
      fetch('/api/track', { method: 'POST', body, keepalive: true, headers: { 'content-type': 'text/plain' } })
        .catch(() => {});
    }
  } catch {}
}

// ---------------------------------------------------------------------------
// Accounts: username, email and a salted PBKDF2 password hash. There is no
// server in this game, so an account lives in this browser -- but it is what
// unlocks the friends tab, carries the friend list and gives the player a face.
// ---------------------------------------------------------------------------
const ACCOUNTS_KEY = 'sbw.accounts.v1';
let accounts = { users: {}, session: null };
try {
  const raw = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || 'null');
  if (raw && typeof raw === 'object' && raw.users && typeof raw.users === 'object') {
    accounts = { users: raw.users, session: typeof raw.session === 'string' ? raw.session : null };
  }
} catch {}
if (accounts.session && !accounts.users[accounts.session]) accounts.session = null;

function saveAccounts() {
  try { localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts)); } catch {}
}
function currentUser() {
  return accounts.session ? accounts.users[accounts.session] || null : null;
}

// ---------------------------------------------------------------------------
// Creator tools. The instant replay is unlocked for exactly one account.
// Accounts live in this browser, so this is a convenience gate for the owner
// of the build, not real access control: it keeps the feature out of everyone
// else's game, but a determined visitor can always patch the client.
// The owner is identified by a SHA-256 of the lowercase email, so the address
// itself never sits in the shipped source.
// ---------------------------------------------------------------------------
const REPLAY_OWNER_SHA = '9f95625ca078baa70dac077dc06cfcec3e76d609e70a2116940920f7ed289d6c';
let replayOwner = false;
async function refreshReplayOwner() {
  const mail = String(currentUser()?.email || '').trim().toLowerCase();
  replayOwner = false;
  if (!mail || !crypto?.subtle) return replayOwner;
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(mail));
    const hex = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    replayOwner = hex === REPLAY_OWNER_SHA;
  } catch { replayOwner = false; }
  return replayOwner;
}
function bytesToB64(bytes) {
  let out = '';
  for (const b of bytes) out += String.fromCharCode(b);
  return btoa(out);
}
function b64ToBytes(b64) {
  const text = atob(b64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}
function newSalt() {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  return bytesToB64(salt);
}
async function hashPassword(password, saltB64) {
  if (!crypto.subtle) throw new Error('Accounts need a secure (https) connection');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: b64ToBytes(saltB64), iterations: 120000, hash: 'SHA-256' },
    key, 256
  );
  return bytesToB64(new Uint8Array(bits));
}
const validUsername = (name) => /^[A-Za-z0-9_]{3,14}$/.test(name);
const validEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
function avatarHue(name) {
  let hue = 205;
  for (const ch of String(name || '')) hue = (hue * 31 + ch.charCodeAt(0)) % 360;
  return hue;
}
const userInitial = (user) => (user?.username || '?').slice(0, 1).toUpperCase();
// The name above the character: the account's username, or Player#### as a guest.
function playerName() {
  const user = currentUser();
  if (user) return user.username.slice(0, 14);
  if (!settings.guestName) {
    settings.guestName = 'Player' + Math.floor(1000 + Math.random() * 9000);
    saveSettings();
  }
  return settings.guestName.slice(0, 14);
}

let authMode = 'in';
function setAuthMode(mode) {
  authMode = mode === 'up' ? 'up' : 'in';
  document.querySelectorAll('[data-auth-mode]').forEach((tab) => {
    const on = tab.dataset.authMode === authMode;
    tab.classList.toggle('is-on', on);
    tab.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  ui.signInForm?.classList.toggle('hidden', authMode !== 'in');
  ui.signUpForm?.classList.toggle('hidden', authMode !== 'up');
  if (ui.signInError) ui.signInError.textContent = '';
  if (ui.signUpError) ui.signUpError.textContent = '';
  renderAccount();
}

function renderAccount() {
  const user = currentUser();
  const signedOut = !user;
  ui.profileBtn?.classList.toggle('is-in', !signedOut);
  ui.profileAvatar?.style.setProperty('--av-h', String(avatarHue(user?.username || 'snowdown')));
  if (ui.profileInitial) ui.profileInitial.textContent = signedOut ? '' : userInitial(user);
  paintProfileFace();
  if (ui.profileName) ui.profileName.textContent = user ? user.username.toUpperCase() : 'SIGN IN';
  if (ui.profileSub) ui.profileSub.textContent = user ? user.email : 'NO ACCOUNT';
  ui.authSignedOut?.classList.toggle('hidden', !signedOut);
  ui.authSignedIn?.classList.toggle('hidden', signedOut);
  if (user) {
    if (ui.authAvatar) {
      if (ui.authInitial) ui.authInitial.textContent = userInitial(user);
      ui.authAvatar.style.setProperty('--av-h', String(avatarHue(user.username)));
    }
    if (ui.authName) ui.authName.textContent = user.username;
    if (ui.authEmail) ui.authEmail.textContent = user.email;
    if (ui.authFriendCount) ui.authFriendCount.textContent = String(friendNames().length);
    if (ui.authSince) ui.authSince.textContent = String(new Date(user.created || Date.now()).getFullYear());
  }
  if (ui.accountTitle) ui.accountTitle.textContent = user ? 'YOUR ACCOUNT' : (authMode === 'up' ? 'CREATE ACCOUNT' : 'SIGN IN');
  if (ui.friendsOwner) ui.friendsOwner.textContent = user ? 'SQUAD \u00b7 ' + user.username.toUpperCase() : 'SQUAD \u00b7 NO ACCOUNT';
  refreshReplayOwner();
}

function openAccount(mode) {
  if (mode) setAuthMode(mode);
  renderAccount();
  ui.accountPanel?.classList.remove('hidden');
  if (!currentUser()) {
    const target = authMode === 'up' ? ui.signUpName : ui.signInId;
    setTimeout(() => target?.focus({ preventScroll: true }), 40);
  }
}
function closeAccount() { ui.accountPanel?.classList.add('hidden'); }

async function createAccount(rawName, rawEmail, rawPass) {
  const username = String(rawName || '').trim();
  const email = String(rawEmail || '').trim();
  const password = String(rawPass || '');
  if (!validUsername(username)) return { error: 'Username: 3-14 letters, numbers or _' };
  if (!validEmail(email)) return { error: 'Enter a valid email address' };
  if (password.length < 6) return { error: 'Password needs at least 6 characters' };
  const key = username.toLowerCase();
  if (accounts.users[key]) return { error: 'That username is taken' };
  if (Object.values(accounts.users).some((u) => u.email.toLowerCase() === email.toLowerCase())) {
    return { error: 'That email already has an account' };
  }
  const salt = newSalt();
  let hash;
  try { hash = await hashPassword(password, salt); } catch (err) { return { error: err.message }; }
  // names collected before accounts existed move onto the first account
  const carried = Array.isArray(settings.friends) ? settings.friends.slice(0, 20) : [];
  accounts.users[key] = { username, email, salt, hash, friends: carried, created: Date.now() };
  accounts.session = key;
  saveAccounts();
  if (carried.length) { settings.friends = []; saveSettings(); }
  signedIn();
  track('account');
  return { user: accounts.users[key] };
}

async function signInAccount(rawId, rawPass) {
  const id = String(rawId || '').trim().toLowerCase();
  const password = String(rawPass || '');
  if (!id) return { error: 'Enter your username or email' };
  const user = accounts.users[id] || Object.values(accounts.users).find((u) => u.email.toLowerCase() === id);
  if (!user) return { error: 'No account with that username or email' };
  let hash;
  try { hash = await hashPassword(password, user.salt); } catch (err) { return { error: err.message }; }
  if (hash !== user.hash) return { error: 'Wrong password' };
  accounts.session = user.username.toLowerCase();
  saveAccounts();
  signedIn();
  return { user };
}

function signedIn() {
  const user = currentUser();
  if (!user) return;
  settings.name = user.username;
  saveSettings();
  if (ui.playerLabel) ui.playerLabel.textContent = user.username;
  if (ui.signInPass) ui.signInPass.value = '';
  if (ui.signUpPass) ui.signUpPass.value = '';
  renderAccount();
  renderFriends();
  closeAccount();
  ui.friendsPanel?.classList.add('hidden');
  showToast('Signed in as ' + user.username);
  audio.ui();
}

function signOutAccount() {
  accounts.session = null;
  saveAccounts();
  ui.friendsPanel?.classList.add('hidden');
  setAuthMode('in');
  renderFriends();
  if (ui.playerLabel) ui.playerLabel.textContent = playerName();
  showToast('Signed out');
}

// ---------------------------------------------------------------------------
// Friends: a squad list tied to the signed in account. There is no presence
// server, so the tab stores names and copies an invite link.
// ---------------------------------------------------------------------------
function friendNames() {
  const user = currentUser();
  return user && Array.isArray(user.friends) ? user.friends : [];
}
function saveFriendNames(next) {
  const user = currentUser();
  if (!user) return false;
  user.friends = next;
  saveAccounts();
  return true;
}

// The label under the rider follows the account, or Player#### for a guest.
if (ui.playerLabel) ui.playerLabel.textContent = playerName();

function renderFriends() {
  const names = friendNames();
  if (ui.friendsBadge) ui.friendsBadge.textContent = names.length;
  if (!ui.friendsList) return;
  ui.friendsList.textContent = '';
  names.forEach((name, i) => {
    const row = document.createElement('div');
    row.className = 'c7-friend';
    const av = document.createElement('i');
    av.className = 'c7-friend-av';
    av.textContent = name.slice(0, 1).toUpperCase();
    const text = document.createElement('div');
    text.className = 'c7-friend-text';
    const label = document.createElement('b');
    label.textContent = name;
    const sub = document.createElement('small');
    sub.textContent = 'on your list';
    text.append(label, sub);
    const inv = document.createElement('button');
    inv.type = 'button';
    inv.className = 'c7-friend-inv';
    inv.textContent = 'INVITE';
    inv.addEventListener('click', () => copyInvite(name));
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'c7-friend-del';
    del.textContent = '\u00d7';
    del.setAttribute('aria-label', 'Remove ' + name);
    del.addEventListener('click', () => {
      const next = friendNames().slice();
      next.splice(i, 1);
      saveFriendNames(next);
      renderFriends();
      renderAccount();
      showToast(name + ' removed');
    });
    row.append(av, text, inv, del);
    ui.friendsList.appendChild(row);
  });
  ui.friendsEmpty?.classList.toggle('hidden', names.length > 0);
}

function inviteText(forName) {
  const who = forName ? 'Hey ' + forName + '! ' : '';
  return who + "Come play Snowdown \u2014 one hit, you're out \u00b7 https://snowdown.vercel.app";
}

function copyText(text) {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).catch(() => legacyCopy(text));
  }
  legacyCopy(text);
  return Promise.resolve();
}

function legacyCopy(text) {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  try { document.execCommand('copy'); } catch {}
  area.remove();
}

function copyInvite(forName) {
  audio.init();
  copyText(inviteText(forName)).then(() => {
    showToast(forName ? 'Invite for ' + forName + ' copied' : 'Invite copied');
    audio.ui();
  });
}

function openFriends() {
  if (!currentUser()) {
    openAccount();
    showToast('Sign in to open your friends');
    return;
  }
  renderFriends();
  ui.friendsPanel?.classList.remove('hidden');
}

function addFriend(raw) {
  const name = String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 14);
  if (!name) { showToast('Enter a name first'); return; }
  const names = friendNames();
  if (names.some(n => n.toLowerCase() === name.toLowerCase())) {
    showToast(name + ' is already on your list');
    return;
  }
  if (names.length >= 20) { showToast('Your friend list is full (20)'); return; }
  if (!saveFriendNames([...names, name])) {
    openAccount();
    showToast('Sign in to add friends');
    return;
  }
  renderFriends();
  renderAccount();
  showToast(name + ' added to friends');
}

document.querySelectorAll('[data-menu-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.menuTab;
    if (btn.classList.contains('c7-tab') || btn.classList.contains('c7-icon-btn')) setMenuTab(tab);
    // the locker is a full screen layer; any other lobby tab leaves it first
    if (tab !== 'look') setCustomizer(false);
    if (tab !== 'shop') closeShop();
    if (tab === 'look') {
      closeInfo();
      ui.optionsPanel?.classList.add('hidden');
      setCustomizer(true);
    } else if (tab === 'modes') {
      closeInfo();
      ui.optionsPanel?.classList.remove('hidden');
      ui.qualitySel?.focus();
    } else if (tab === 'options') {
      closeInfo();
      ui.optionsPanel?.classList.toggle('hidden');
    } else if (tab === 'friends') {
      closeInfo();
      ui.optionsPanel?.classList.add('hidden');
      setCustomizer(false);
      openFriends();
    } else if (tab === 'info') {
      ui.optionsPanel?.classList.add('hidden');
      ui.infoPanel?.classList.remove('hidden');
    } else if (tab === 'shop') {
      openShop();
    } else {
      closeInfo();
      ui.optionsPanel?.classList.add('hidden');
      setCustomizer(false);
    }
  });
});

// Every key and every button answers with the same dry tick, so the lobby feels
// physical even where the action itself is silent (a tab switch, a toggle,
// Escape). During a match only the keys that act on the UI answer -- movement
// keys stay quiet, otherwise a strafe would turn into a rattle.
const CLICK_TARGETS = 'button, .c7-tab, .c7-card, .c7-opt, .c7-join-toggle, [data-menu-tab], [data-slot], [data-color], [data-hat], [data-skin], input[type="range"], select, summary';
const SILENT_KEYS = new Set(['Shift', 'ShiftLeft', 'ShiftRight', 'Control', 'ControlLeft', 'ControlRight', 'Alt', 'AltLeft', 'AltRight', 'Meta', 'MetaLeft', 'MetaRight', 'CapsLock', 'Fn', 'Dead', 'Unidentified']);
const UI_KEYS = new Set(['Escape', 'Tab', 'Enter', 'KeyM', 'KeyF']);

document.addEventListener('pointerdown', (e) => {
  const hit = e.target instanceof Element ? e.target.closest(CLICK_TARGETS) : null;
  if (!hit) return;
  audio.init();
  audio.click();
}, true);

window.addEventListener('keydown', (e) => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  if (SILENT_KEYS.has(e.key) || SILENT_KEYS.has(e.code)) return;
  const inMenu = !ui.menu || !ui.menu.classList.contains('hidden');
  if (!inMenu && !UI_KEYS.has(e.code)) return;
  audio.init();
  audio.click();
}, true);

ui.optionsBtn?.addEventListener('click', () => {
  setCustomizer(false);
  ui.optionsPanel.classList.toggle('hidden');
});
ui.optionsClose?.addEventListener('click', () => ui.optionsPanel.classList.add('hidden'));
ui.infoClose?.addEventListener('click', closeInfo);
ui.infoPanel?.addEventListener('click', (e) => { if (e.target === ui.infoPanel) closeInfo(); });
ui.friendsClose?.addEventListener('click', () => ui.friendsPanel.classList.add('hidden'));
ui.friendsPanel?.addEventListener('click', (e) => {
  if (e.target === ui.friendsPanel) ui.friendsPanel.classList.add('hidden');
});
ui.friendForm?.addEventListener('submit', (e) => {
  e.preventDefault();
  addFriend(ui.friendName.value);
  ui.friendName.value = '';
  ui.friendName.focus({ preventScroll: true });
});
ui.friendsInvite?.addEventListener('click', () => copyInvite(''));

ui.profileBtn?.addEventListener('click', () => openAccount());
ui.accountClose?.addEventListener('click', closeAccount);
ui.accountPanel?.addEventListener('click', (e) => {
  if (e.target === ui.accountPanel) closeAccount();
});
document.querySelectorAll('[data-auth-mode]').forEach((tab) => {
  tab.addEventListener('click', () => setAuthMode(tab.dataset.authMode));
});
ui.signInForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (ui.signInError) ui.signInError.textContent = '';
  const submit = ui.signInForm.querySelector('[type="submit"]');
  if (submit) submit.disabled = true;
  const result = await signInAccount(ui.signInId.value, ui.signInPass.value);
  if (submit) submit.disabled = false;
  if (result.error) {
    if (ui.signInError) ui.signInError.textContent = result.error;
    return;
  }
  ui.signInId.value = '';
});
ui.signUpForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (ui.signUpError) ui.signUpError.textContent = '';
  const submit = ui.signUpForm.querySelector('[type="submit"]');
  if (submit) submit.disabled = true;
  const result = await createAccount(ui.signUpName.value, ui.signUpEmail.value, ui.signUpPass.value);
  if (submit) submit.disabled = false;
  if (result.error) {
    if (ui.signUpError) ui.signUpError.textContent = result.error;
    return;
  }
});
ui.signOutBtn?.addEventListener('click', signOutAccount);
ui.eventPlay?.addEventListener('click', () => openModes());
ui.fullscreenBtn?.addEventListener('click', async () => {
  if (document.fullscreenElement) {
    fullscreenOptOut = true;
    document.exitFullscreen?.();
  } else {
    fullscreenOptOut = false;
    gestureTried = true;
    await goImmersive();
  }
});
ui.rotateGo?.addEventListener('click', async () => { await goImmersive(); syncOrientation(); });
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !ui.menu || ui.menu.classList.contains('hidden')) return;
  if (!ui.customize.classList.contains('hidden') || !ui.infoPanel.classList.contains('hidden') || !ui.optionsPanel.classList.contains('hidden') || !ui.accountPanel?.classList.contains('hidden')) return;
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
  ui.hostBtn.click();
});

ui.fpsToggle?.addEventListener('change', () => {
  settings.showFps = ui.fpsToggle.checked;
  saveSettings();
  ui.perfChip.classList.toggle('hidden', !settings.showFps);
});

renderLockerGrid();
const bootUser = currentUser();
if (bootUser) {
  settings.name = bootUser.username;
  saveSettings();
}
renderAccount();

// One visit per browser session: reloads are not new people.
try {
  if (sessionStorage.getItem(VISIT_KEY) !== '1') {
    sessionStorage.setItem(VISIT_KEY, '1');
    track('visit');
  }
} catch { track('visit'); }

// One player per browser, forever: the save lives on this device, so a device
// is one player.
try {
  if (localStorage.getItem(PLAYER_KEY) !== '1') {
    track('player');
    localStorage.setItem(PLAYER_KEY, '1');
  }
} catch {}
renderFriends();
if (ui.playerLabel) ui.playerLabel.textContent = playerName();
paintLook();
preview.refresh();

// The menu is toggled by class in several places, so follow the class instead
// of sprinkling show/hide calls through the session code.
if (ui.menu) {
  new MutationObserver(() => {
    if (ui.menu.classList.contains('hidden')) { setCustomizer(false); preview.hide(); }
    else preview.show();
  }).observe(ui.menu, { attributes: true, attributeFilter: ['class'] });
}
preview.show();

// ---------------------------------------------------------------------------
// Maps: the choose-your-map screen in front of the mountain. Player counts
// come from a small PeerJS relay (presence.js), so a second browser on the
// same map is counted for real; the local match is always included.
// ---------------------------------------------------------------------------
const PARKS = [
  { id: 'shirakumo', name: 'PINE HOLLOW', tag: 'DENSE PINES · FROZEN POND', desc: 'Close lanes through the pines and a pond that never quite freezes.', a: 'rgba(22, 94, 79, 0.64)', b: 'rgba(8, 39, 47, 0.82)' },
  { id: 'apex', name: 'SUMMIT SCAR', tag: 'RIDGE LINE · OPEN SLOPES', desc: 'A long open ridge with nowhere to hide once the whiteout rolls in.', a: 'rgba(42, 89, 129, 0.64)', b: 'rgba(12, 35, 57, 0.82)' },
  { id: 'aspen', name: 'GLACIER GULLY', tag: 'BLUE ICE · TIGHT GULLY', desc: 'Slick glacier walls and a narrow middle made for close-range duels.', a: 'rgba(38, 123, 142, 0.62)', b: 'rgba(9, 43, 55, 0.82)' },
  { id: 'forest', name: 'BLACKPINE RIDGE', tag: 'DEEP WOODS · LOW VISIBILITY', desc: 'Black pines swallow the light and every snowball comes out of nowhere.', a: 'rgba(28, 74, 63, 0.66)', b: 'rgba(8, 29, 30, 0.84)' },
  { id: 'bigair', name: 'LAUNCH RIDGE', tag: 'BIG AIR · SUNSET DROP', desc: 'Huge jumps, a burning horizon and long sight lines over the kickers.', a: 'rgba(146, 86, 48, 0.6)', b: 'rgba(49, 29, 28, 0.84)' },
  { id: 'bellevue', name: 'FROZEN FORT', tag: 'ICE WALLS · FORTIFIED', desc: 'A frozen fort with hard cover and short, brutal pushes across the yard.', a: 'rgba(58, 83, 113, 0.64)', b: 'rgba(14, 29, 45, 0.84)' },
  { id: 'yard', name: 'CRATE YARD', tag: 'CRATES · INDUSTRIAL', desc: 'Stacked crates, tight corners and a hundred ways to get blindsided.', a: 'rgba(123, 89, 45, 0.62)', b: 'rgba(40, 31, 22, 0.84)' },
  { id: 'birk', name: 'TERRACE STEPS', tag: 'HIGH GROUND · TERRACES', desc: 'Terraced steps reward the rider who owns the high ground.', a: 'rgba(89, 65, 121, 0.62)', b: 'rgba(28, 22, 42, 0.84)' }
];
let park = PARKS[0];
let presence = null;
let presenceCounts = {};

// Real players this client knows about: everyone in its match, or just you
// while sitting in the menu.
function livePlayers() {
  if (!G.session) return 1;
  return Math.max(1, [...G.roster.values()].filter((r) => !r.bot).length);
}

function mapPlayers(id) {
  const local = G.session && park.id === id ? livePlayers() : 0;
  return Math.max(local, presenceCounts[id] || 0);
}

function paintParkCounts() {
  for (const row of ui.parkPins?.children || []) {
    const count = row.querySelector('span');
    if (count) count.textContent = mapPlayers(row.dataset.park) + ' playing solo';
  }
  if (ui.parkPickCount) ui.parkPickCount.textContent = String(mapPlayers(park.id));
  if (ui.parkSoloCount) ui.parkSoloCount.textContent = String(mapPlayers(park.id));
}

function renderParks() {
  if (!ui.parkPins) return;
  ui.parkPins.textContent = '';
  for (const p of PARKS) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'map-row';
    row.dataset.park = p.id;
    const name = document.createElement('b');
    name.textContent = p.name;
    const count = document.createElement('span');
    count.textContent = mapPlayers(p.id) + ' playing solo';
    const arrow = document.createElement('i');
    arrow.textContent = '\u203a';
    arrow.setAttribute('aria-hidden', 'true');
    row.append(name, count, arrow);
    row.addEventListener('click', () => selectPark(p.id));
    row.addEventListener('dblclick', () => { selectPark(p.id); startRide(); });
    ui.parkPins.appendChild(row);
  }
  paintParkCounts();
}

function selectPark(id) {
  park = PARKS.find(p => p.id === id) || park;
  settings.park = park.id;
  saveSettings();
  for (const row of ui.parkPins?.children || []) {
    row.classList.toggle('is-on', row.dataset.park === park.id);
  }
  if (ui.parkPickName) ui.parkPickName.textContent = park.name;
  if (ui.parkRideMap) ui.parkRideMap.textContent = park.name;
  paintParkCounts();
}

function openParks() {
  audio.init();
  renderParks();
  selectPark(settings.park || park.id);
  ui.parks?.classList.remove('hidden');
}

function closeParks() {
  ui.parks?.classList.add('hidden');
}

ui.hostBtn.addEventListener('click', () => startMatchmaking());
ui.parkRide?.addEventListener('click', () => startMatchmaking());
ui.parksBack?.addEventListener('click', closeParks);
ui.mmCancel?.addEventListener('click', mmCancel);
ui.mmCopy?.addEventListener('click', copyRoomInvite);
ui.modeBtn?.addEventListener('click', openModes);
ui.parkModeBtn?.addEventListener('click', openModes);
ui.modesClose?.addEventListener('click', closeModes);
ui.modes?.addEventListener('click', (e) => { if (e.target === ui.modes) closeModes(); });
ui.modesPlay?.addEventListener('click', () => { closeModes(); startMatchmaking(); });
document.querySelectorAll('.mode-tile').forEach((tile) => {
  tile.addEventListener('click', () => setGameMode(tile.dataset.mode));
});
function submitJoinCode() {
  const code = String(ui.joinCode?.value || '').trim();
  if (!code) { ui.menuStatus.textContent = 'Enter the room code from your invite.'; ui.menuStatus.classList.add('err'); return; }
  closeModes();
  joinRide(code);
}
ui.joinBtn?.addEventListener('click', submitJoinCode);
ui.joinCode?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); submitJoinCode(); }
});
ui.copyRoomBtn?.addEventListener('click', copyRoomInvite);
renderParks();
selectPark(settings.park || park.id);
if (ui.soloCount) ui.soloCount.textContent = String(livePlayers());

presence = createPresence({
  onCounts: (counts) => { presenceCounts = counts; paintParkCounts(); },
  onMode: () => paintParkCounts()
});
presence.start();

async function startRide() {
  // Different map selected: rebuild the snow for it, then start there.
  if (park.id !== activeMapId()) {
    settings.park = park.id;
    saveSettings();
    setLoading(true, 'Loading ' + park.name + '…');
    const url = new URL(location.href);
    url.searchParams.set('map', park.id);
    url.searchParams.set('ride', '1');
    location.assign(url.toString());
    return;
  }
  closeParks();
  closeModes();
  audio.init();
  audio.setVolume(settings.vol);
  if (isTouch) goImmersive();
  const name = playerName();
  settings.name = name;
  saveSettings();
  G.matchMode = gameMode.id;
  G.teamSize = gameMode.size;
  G.guestLobby = false;
  setMenuStatus('Dropping into ' + park.name + '…');
  setLoading(true, 'Dropping into ' + park.name + '…');
  try {
    const session = hostGame({
      name,
      look: settings.look,
      teamSize: gameMode.size,
      mode: gameMode.id,
      map: activeMapId(),
      onState: handleState,
      onEvent: handleEvent,
      onRoster: handleRoster,
      onError: (msg) => {
        setMenuStatus(msg, 'err');
        showToast(msg);
      },
      onClosed: () => {}
    });
    await session.start();
    G.session = session;
    G.selfId = 'host';
    G.matchMode = gameMode.id;
    G.teamSize = gameMode.size;
    G.phase = 'lobby';
    G.round = 1;
    G.roundWins = { red: 0, blue: 0 };
    G.teamScores = { red: 0, blue: 0 };
    G.roundTime = ROUND_TIME_MS;
    G.phaseEnds = 0;
    G.suddenDeath = false;
    G.matchOver = false;
    G.matchEnd = false;
    G.earned = 0;
    hideRoundIntro();
    hideResultCard();
    syncSelfTeam(true);
    presence?.setState(park.id, livePlayers());
    ui.hud.classList.remove('hidden');
    ui.menu.classList.add('hidden');
    setMenuStatus('Ready.', 'ok');
    G.mode = 'paused';
    openPause(true);
    // The loader stays until the map actually has pixels on screen, but
    // never longer than 2.5 s if a slow renderer cannot feed two frames.
    await Promise.race([nextFrames(2), wait(2500)]);
    setLoading(false);
    showToast('Map: ' + park.name);
  } catch (err) {
    console.error(err);
    setLoading(false);
    ui.menu.classList.remove('hidden');
    openParks();
    setMenuStatus(err.message || 'Could not start the ride.', 'err');
  }
}

// The other side of an invite: connect to the host's PeerJS room, wait for the
// welcome, then sit in the ready room until the host starts the match.
async function joinRide(rawCode) {
  const code = String(rawCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  if (!code) {
    ui.menuStatus.textContent = 'Enter the room code from your invite.';
    ui.menuStatus.classList.add('err');
    return;
  }
  closeParks();
  closeModes();
  audio.init();
  audio.setVolume(settings.vol);
  const name = playerName();
  settings.name = name;
  saveSettings();
  setLoading(true, 'Joining room ' + code + '…');
  let session = null;
  try {
    session = joinGame({
      code,
      name,
      look: settings.look,
      onState: handleState,
      onEvent: handleEvent,
      onRoster: handleRoster,
      onError: (msg) => { setMenuStatus(msg, 'err'); showToast(msg); },
      onClosed: (msg) => {
        if (G.session !== session || MM.reloading) return;
        leaveGame(msg || 'The host left the game.');
      },
      onReady: (info) => {
        if (G.session !== session) return;
        G.selfId = info.id;
        G.matchMode = MODES[info.mode] ? info.mode : 'team';
        G.teamSize = Math.max(1, Math.min(5, Number(info.teamSize) || MODES[G.matchMode].size));
        gameMode = MODES[G.matchMode] || gameMode;
        syncModeUi();
        if (info.lobby) {
          if (!MM.active) mmBegin('guest', gameMode);
          MM.code = code;
          mmApplyLobby(info.lobby);
        }
      }
    });
    G.session = session;
    await session.start();
    // The room's map is authoritative. A reload keeps the same overlay and
    // auto-joins again with the host's snow underneath.
    if (session.map && session.map !== activeMapId()) {
      G.session = null;
      try { session.close(); } catch {}
      const url = new URL(location.href);
      url.searchParams.set('map', session.map);
      url.searchParams.set('join', code);
      location.assign(url.toString());
      return;
    }
    G.selfId = session.selfId || G.selfId;
    G.matchMode = MODES[session.mode] ? session.mode : 'team';
    G.teamSize = Math.max(1, Math.min(5, Number(session.teamSize) || MODES[G.matchMode].size));
    gameMode = MODES[G.matchMode] || gameMode;
    G.phase = 'lobby';
    G.round = 1;
    G.roundWins = { red: 0, blue: 0 };
    G.teamScores = { red: 0, blue: 0 };
    G.roundTime = ROUND_TIME_MS;
    G.phaseEnds = 0;
    G.suddenDeath = false;
    G.matchOver = false;
    G.matchEnd = false;
    G.earned = 0;
    hideRoundIntro();
    hideLineup();
    hideResultCard();
    syncSelfTeam(true);
    syncModeUi();
    presence?.setState(park.id, livePlayers());
    ui.menu.classList.add('hidden');
    if (session.lobby && session.lobby.phase !== 'starting') {
      if (!MM.active) mmBegin('guest', gameMode);
      MM.code = code;
      mmApplyLobby(session.lobby);
    }
    if (MM.active) {
      G.guestLobby = false;
      G.mode = 'menu';
      ui.hud.classList.add('hidden');
      closePause();
    } else if (session.lobby?.phase === 'starting' || G.phase === 'live' || G.phase === 'countdown') {
      G.guestLobby = false;
      G.mode = 'playing';
      ui.hud.classList.remove('hidden');
      closePause();
    } else {
      G.guestLobby = true;
      G.mode = 'paused';
      ui.hud.classList.remove('hidden');
      openGuestLobby();
    }
    await Promise.race([nextFrames(2), wait(2000)]);
    setLoading(false);
    showToast(MM.active ? 'Joined room ' + code + ' · waiting for riders' : 'Joined room ' + code + ' · ' + activeMatchup());
  } catch (err) {
    console.error(err);
    setLoading(false);
    try { session?.close(); } catch {}
    if (G.session === session) G.session = null;
    G.guestLobby = false;
    ui.menu.classList.remove('hidden');
    openModes();
    const msg = err.message || 'Could not join the room.';
    setMenuStatus(msg, 'err');
    showToast(msg);
  }
}

function clearPartyParams() {
  const url = new URL(location.href);
  url.searchParams.delete('partyHost');
  url.searchParams.delete('partyCode');
  url.searchParams.delete('partyJoin');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}

function normalizeRoomCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

// After a map vote reloads the arena, the host opens a fresh room with the
// code that was sent to the guests and waits a short moment for them.
async function resumePartyHost(rawCode, rawMode) {
  const code = normalizeRoomCode(rawCode);
  const mode = MODES[rawMode] || gameMode;
  if (!code) { showToast('Party code missing'); return; }
  gameMode = mode;
  settings.mode = mode.id;
  saveSettings();
  setLoading(false);
  await startMatchmaking({ roomCode: code, party: true, skipVote: true });
}

// The guest side of that reload: try the fresh code until the host has the
// new arena open, then follow the same lobby/lineup path as a normal join.
async function resumePartyJoin(rawCode, rawMode) {
  const code = normalizeRoomCode(rawCode);
  const mode = MODES[rawMode] || gameMode;
  if (!code) return;
  gameMode = mode;
  settings.mode = mode.id;
  saveSettings();
  G.matchMode = mode.id;
  G.teamSize = mode.size;
  mmBegin('guest', mode);
  MM.code = code;
  if (ui.mmTitle) ui.mmTitle.textContent = 'Finding room...';
  if (ui.mmSub) ui.mmSub.textContent = 'Reconnecting to your room...';
  setLoading(false);
  let session = null;
  let lastErr = null;
  for (let attempt = 0; attempt < 7 && !session; attempt++) {
    let candidate = null;
    try {
      candidate = joinGame({
        code,
        name: playerName(),
        look: settings.look,
        onState: handleState,
        onEvent: handleEvent,
        onRoster: handleRoster,
        onError: (msg) => showToast(msg),
        onClosed: (msg) => {
          if (G.session !== candidate || MM.reloading) return;
          leaveGame(msg || 'The host left the game.');
        },
        onReady: (info) => {
          if (G.session !== candidate) return;
          G.selfId = info.id;
          G.matchMode = MODES[info.mode] ? info.mode : mode.id;
          G.teamSize = Math.max(1, Math.min(5, Number(info.teamSize) || mode.size));
          gameMode = MODES[G.matchMode] || gameMode;
          syncModeUi();
          if (info.lobby) mmApplyLobby(info.lobby);
        }
      });
      G.session = candidate;
      await Promise.race([
        candidate.start(),
        wait(8000).then(() => { throw new Error('The room did not answer.'); })
      ]);
      session = candidate;
    } catch (err) {
      lastErr = err;
      try { candidate?.close(); } catch {}
      if (G.session === candidate) G.session = null;
      await wait(900 + attempt * 350);
    }
  }
  if (!session) {
    MM.active = false;
    mmStopClock();
    mmShowOverlay(false);
    ui.menu.classList.remove('hidden');
    openModes();
    const msg = lastErr?.message || 'Could not rejoin the room.';
    setMenuStatus(msg, 'err');
    showToast(msg);
    return;
  }
  G.session = session;
  G.selfId = session.selfId || G.selfId;
  G.matchMode = MODES[session.mode] ? session.mode : mode.id;
  G.teamSize = Math.max(1, Math.min(5, Number(session.teamSize) || mode.size));
  gameMode = MODES[G.matchMode] || gameMode;
  if (!session.lobby || session.lobby.phase === 'waiting' || session.lobby.phase === 'finding') G.phase = 'lobby';
  G.roundWins = { red: 0, blue: 0 };
  G.teamScores = { red: 0, blue: 0 };
  G.roundTime = ROUND_TIME_MS;
  G.phaseEnds = 0;
  G.suddenDeath = false;
  G.matchOver = false;
  G.matchEnd = false;
  G.earned = 0;
  G.guestLobby = false;
  hideRoundIntro();
  hideLineup();
  hideResultCard();
  syncSelfTeam(true);
  syncModeUi();
  presence?.setState(park.id, livePlayers());
  ui.menu.classList.add('hidden');
  if (session.lobby) {
    if (!MM.active && session.lobby.phase !== 'starting') mmBegin('guest', gameMode);
    mmApplyLobby(session.lobby);
  }
  if (!session.lobby) {
    MM.active = false;
    mmStopClock();
    mmShowOverlay(false);
    G.mode = 'playing';
    ui.hud.classList.remove('hidden');
    closePause();
  } else if (session.lobby.phase === 'starting') {
    MM.active = false;
    mmStopClock();
    mmShowOverlay(false);
    G.mode = 'playing';
    ui.hud.classList.remove('hidden');
    closePause();
  } else if (!MM.active) {
    G.guestLobby = true;
    G.mode = 'paused';
    ui.hud.classList.remove('hidden');
    openGuestLobby();
  } else {
    G.mode = 'menu';
    ui.hud.classList.add('hidden');
    closePause();
  }
  clearPartyParams();
  setLoading(false);
  showToast('Rejoined room ' + code + ' · ' + activeMatchup());
}

// ---------------------------------------------------------------------------
// Session handlers
// ---------------------------------------------------------------------------
function handleRoster(players) {
  G.roster.clear();
  for (const p of players) G.roster.set(p.id, { name: p.name, bot: p.bot, team: p.team, look: p.look || null });
  if (G.session) presence?.setState(park.id, livePlayers());
  // refresh existing name tags in their team colour
  for (const [id, r] of G.remotes) {
    const info = G.roster.get(id);
    if (info && r.tag) {
      r.tag.material.map.dispose();
      r.tag.material.dispose();
      r.root.remove(r.tag);
      r.tag = makeNameTag(info.name, teamColorIdx(info.team, id));
      r.root.add(r.tag);
    }
  }
  syncSelfTeam();
  if (MM.active) {
    const humans = mmHumans();
    if (MM.role === 'host' && MM.phase === 'waiting') {
      mmPaintSearch();
      if (humans !== MM.lastHumans) {
        MM.lastHumans = humans;
        mmPublish('waiting');
      }
      if (humans >= MM.total && !MM.finishSoon) {
        // Let the last guest's welcome and lobby render settle before the
        // countdown flips to the map vote.
        MM.finishSoon = true;
        setTimeout(() => {
          if (MM.active && MM.role === 'host' && MM.phase === 'waiting' && mmHumans() >= MM.total) mmFinishWaiting();
          else MM.finishSoon = false;
        }, 850);
      }
    } else if (MM.role === 'guest' && (MM.phase === 'finding' || MM.phase === 'waiting')) {
      mmPaintSearch();
    }
  }
}

function handleState(snap) {
  if (!snap || !snap.ps) return;
  G.scores.clear();
  for (const [id, k, d, p] of snap.sc || []) G.scores.set(id, { k, d, p: Math.max(0, Number(p) || 0) });
  ui.onlineCount.textContent = snap.n ?? 0;
  if (G.guestLobby && typeof snap.ph === 'string' && snap.ph !== 'lobby') {
    G.guestLobby = false;
    ui.resumeBtn.disabled = false;
    closePause();
    G.mode = 'playing';
    showToast('MATCH IN PROGRESS · CLICK TO AIM');
  }
  // A rider who misses the one-shot roundStart event (for example after a
  // map-vote reload) still enters the match from the first live snapshot.
  if (G.mode === 'menu' && !MM.active && G.session && snap.ph && snap.ph !== 'lobby' && ui.matchmaking?.classList.contains('hidden')) {
    G.guestLobby = false;
    closePause();
    G.mode = 'playing';
    ui.hud.classList.remove('hidden');
    ui.menu.classList.add('hidden');
  }
  if (Array.isArray(snap.ts)) {
    G.teamScores.red = Math.max(0, Number(snap.ts[0]) || 0);
    G.teamScores.blue = Math.max(0, Number(snap.ts[1]) || 0);
  }
  if (typeof snap.ph === 'string') G.phase = snap.ph;
  if (Number.isFinite(snap.rd)) G.round = Math.max(1, snap.rd);
  if (Array.isArray(snap.rw)) {
    G.roundWins.red = Math.max(0, Number(snap.rw[0]) || 0);
    G.roundWins.blue = Math.max(0, Number(snap.rw[1]) || 0);
  }
  if (snap.ph === 'live' && Number.isFinite(snap.rt)) G.roundTime = Math.max(0, snap.rt);
  if (Number.isFinite(snap.pe)) G.phaseEnds = Math.max(0, snap.pe);
  if (typeof snap.sd === 'boolean') G.suddenDeath = snap.sd;
  if (snap.ph === 'matchEnd') G.matchOver = true;
  if (Number.isFinite(snap.zr)) {
    G.zone = { r: snap.zr, phase: Number(snap.zp) || 0, sec: Math.max(0, Number(snap.zs) || 0) };
  }
  syncSelfTeam();
  updateTeamHud();

  const seen = new Set();
  let meEntry = null;

  for (const p of snap.ps) {
    const id = p[0];
    seen.add(id);
    if (id === G.selfId) { meEntry = p; continue; }
    updateRemote(id, p);
  }

  // drop stale remote players
  for (const [id, r] of G.remotes) {
    if (!seen.has(id)) {
      scene.remove(r.root);
      disposeObject(r.root);
      G.remotes.delete(id);
    }
  }

  if (meEntry) {
    const dead = !!meEntry[6];
    if (!G.spawned) {
      G.pos.set(meEntry[1], meEntry[2], meEntry[3]);
      G.spawned = true;
      G.yaw = meEntry[4];
      G.pitch = meEntry[5];
    }
    if (Number.isFinite(meEntry[8])) G.chill = meEntry[8];
    if (!dead && G.dead) reviveSelf(meEntry);
    else if (dead && !G.dead) dieSelf(G.killer || 'Unknown');
  }

  updateScoreboardVisibility();
}

function updateRemote(id, p) {
  let r = G.remotes.get(id);
  if (!r) {
    const info = G.roster.get(id) || { name: 'Player', bot: false };
    const ch = createCharacter(teamColorIdx(info.team, id), teamLook(info.team, info.look));
    const tag = makeNameTag(info.name, teamColorIdx(info.team, id));
    ch.root.add(tag);
    scene.add(ch.root);
    r = {
      root: ch.root, ch, tag, team: info.team || '', buf: [], dead: false, deadFrames: 0,
      lastPos: new THREE.Vector3(), foot: 0, side: 1, yaw: 0, pitch: 0
    };
    r.lastPos.set(p[1], p[2], p[3]);
    G.remotes.set(id, r);
  }
  r.buf.push({ t: nowMs(), x: p[1], y: p[2], z: p[3], yaw: p[4], pitch: p[5], dead: !!p[6], anim: p[7] });
  if (r.buf.length > 18) r.buf.shift();
  r.dead = !!p[6];
}

function handleEvent(msg) {
  if (!msg || !msg.t) return;

  if (msg.t === 'lobby') {
    mmApplyLobby(msg);
    return;
  }

  if (msg.t === 'throw') {
    if (msg.own !== G.selfId) {
      spawnProjectileVisual(msg.id, msg.o, msg.v);
      const r = G.remotes.get(msg.own);
      if (r) { r.ch.triggerThrow(); }
      audio.throwWhoosh();
    }
    return;
  }

  if (msg.t === 'impact') {
    const pr = G.projectiles.get(msg.id);
    if (pr) {
      scene.remove(pr.mesh);
      G.projectiles.delete(msg.id);
    }
    effects.impact(msg.x, msg.y, msg.z, msg.k);
    audio.impact({ x: msg.x, y: msg.y, z: msg.z }, camera, msg.k);
    if (msg.k === 'body') {
      // whoever took the hit flinches
      for (const [, r] of G.remotes) {
        if (Math.hypot(r.root.position.x - msg.x, r.root.position.z - msg.z) < 1.5) {
          r.ch.hit(1);
          break;
        }
      }
    }
    if (msg.k === 'body' && msg.own === G.selfId) {
      showHitmarker(false);
      audio.hitmarker();
      G.shake = Math.max(G.shake, 0.12);
    } else if (msg.k === 'body' && Math.hypot(msg.x - camera.position.x, msg.z - camera.position.z) < 3) {
      G.shake = Math.max(G.shake, 0.2);
    }
    return;
  }

  if (msg.t === 'near') {
    // a ball whistled past: small flinch + whoosh
    if (nowMs() - G.lastNear > 90) {
      G.lastNear = nowMs();
      const d = Math.hypot(msg.x - camera.position.x, msg.z - camera.position.z);
      if (d < 14) {
        G.shake = Math.max(G.shake, 0.05 * (1 - d / 14));
        audio.throwWhoosh();
      }
    }
    return;
  }

  if (msg.t === 'kill') {
    pushFeedNames(msg.s, msg.v, msg.s === G.selfId || msg.v === G.selfId, msg.sn);
    if (msg.v === G.selfId) {
      G.killer = msg.sn || 'Unknown';
      dieSelf(G.killer);
    }
    if (msg.s === G.selfId) {
      showHitmarker(true);
      audio.killConfirm();
      G.earned += POINTS_PER_KILL;
      addPoints(POINTS_PER_KILL);
    }
    updateScoreboardVisibility();
    return;
  }

  if (msg.t === 'respawn') {
    if (msg.id === G.selfId) {
      G.pos.set(msg.x, msg.y, msg.z);
      G.yaw = msg.yaw || 0;
      G.pitch = 0;
      reviveSelf(null);
    } else {
      const r = G.remotes.get(msg.id);
      if (r) {
        r.buf.length = 0;
        r.root.position.set(msg.x, msg.y, msg.z);
        r.dead = false;
      }
    }
    return;
  }

  if (msg.t === 'roundStart') {
    MM.active = false;
    mmStopClock();
    mmShowOverlay(false);
    ui.hud.classList.remove('hidden');
    G.guestLobby = false;
    G.mode = 'playing';
    closePause();
    G.phase = 'countdown';
    G.round = Math.max(1, Number(msg.round) || 1);
    G.roundWins = { red: Number(msg.red) || 0, blue: Number(msg.blue) || 0 };
    G.phaseEnds = (Number(msg.countdown) || 4.5) * 1000;
    G.roundTime = ROUND_TIME_MS;
    G.matchEnd = false;
    G.matchOver = false;
    G.suddenDeath = false;
    G.teamScores.red = 0;
    G.teamScores.blue = 0;
    G.scores.clear();
    G.zone = null;
    G.chill = 0;
    G.earned = 0;
    clearProjectileVisuals();
    hideResultCard();
    if (G.guestLobby) {
      G.guestLobby = false;
      ui.resumeBtn.disabled = false;
      closePause();
      G.mode = 'playing';
    }
    showRoundIntro(msg.countdown || 4.5);
    updateTeamHud();
    return;
  }

  if (msg.t === 'roundLive') {
    G.phase = 'live';
    // Only the host runs the round, so only it counts it.
    if (MM.role !== 'guest') track('round');
    replay.clear();
    G.round = Math.max(1, Number(msg.round) || G.round);
    hideRoundIntro();
    hideLineup();
    updateTeamHud();
    showToast(`ROUND ${G.round} — LIVE`);
    if (!isTouch && document.pointerLockElement !== canvas && G.mode === 'playing') {
      setTimeout(() => showToast('CLICK TO AIM'), 900);
    }
    return;
  }

  if (msg.t === 'suddenDeath') {
    G.suddenDeath = true;
    showToast('SUDDEN DEATH — next elimination wins the round');
    updateTeamHud();
    return;
  }

  if (msg.t === 'roundEnd') {
    G.phase = 'roundEnd';
    G.matchEnd = false;
    G.suddenDeath = false;
    G.roundWins = {
      red: Number(msg.wins?.red) || 0,
      blue: Number(msg.wins?.blue) || 0
    };
    if (Number.isFinite(msg.red)) G.teamScores.red = Math.max(0, msg.red);
    if (Number.isFinite(msg.blue)) G.teamScores.blue = Math.max(0, msg.blue);
    G.phaseEnds = (Number(msg.next) || 0) * 1000;
    if (!msg.matchOver && msg.winner && msg.winner === G.selfTeam) {
      G.earned += POINTS_ROUND_WIN;
      addPoints(POINTS_ROUND_WIN);
    }
    hideRoundIntro();
    if (!msg.matchOver) {
      showResultCard({
        kicker: `ROUND ${msg.round} OVER`,
        title: `${msg.winnerName || 'WINNER'} TAKES ROUND ${msg.round}`,
        sub: `ROUNDS ${G.roundWins.red} – ${G.roundWins.blue} · ${activeMatchup()}`,
        top: msg.top,
        points: G.earned,
        next: Number(msg.next) || 0,
        nextLabel: 'NEW ROUND IN'
      });
    }
    updateTeamHud();
    return;
  }

  if (msg.t === 'matchEnd') {
    showMatchResult(msg);
    return;
  }

  if (msg.t === 'reset') {
    const wasOver = G.matchOver;
    if (G.guestLobby) {
      G.guestLobby = false;
      ui.resumeBtn.disabled = false;
      closePause();
      G.mode = 'playing';
    }
    G.phase = 'countdown';
    G.round = Math.max(1, Number(msg.round) || 1);
    G.roundWins = { red: Number(msg.red) || 0, blue: Number(msg.blue) || 0 };
    G.phaseEnds = (Number(msg.countdown) || 4.5) * 1000;
    G.roundTime = ROUND_TIME_MS;
    G.matchEnd = false;
    G.matchOver = false;
    G.suddenDeath = false;
    G.scores.clear();
    G.teamScores.red = 0;
    G.teamScores.blue = 0;
    G.zone = null;
    G.chill = 0;
    if (msg.newMatch || wasOver) G.earned = 0;
    clearProjectileVisuals();
    hideResultCard();
    showRoundIntro(msg.countdown || 4.5);
    updateTeamHud();
    if (wasOver) {
      G.matchOver = false;
      resumeAfterResults();
      if (msg.newMatch) showToast('NEW MATCH · ROUND 1');
    }
    return;
  }

  if (msg.t === 'whiteout') {
    showToast('Whiteout closing — get to the middle');
    return;
  }

  if (msg.t === 'join') {
    const prev = G.roster.get(msg.id);
    G.roster.set(msg.id, {
      name: msg.name, bot: msg.bot,
      team: msg.team || prev?.team || null,
      look: msg.look || prev?.look || null
    });
    syncSelfTeam();
    if (!msg.bot && msg.id !== G.selfId) showToast(msg.name + ' joined');
    return;
  }

  if (msg.t === 'leave') {
    G.roster.delete(msg.id);
    const r = G.remotes.get(msg.id);
    if (r) {
      scene.remove(r.root);
      disposeObject(r.root);
      G.remotes.delete(msg.id);
    }
    if (!msg.bot) showToast(msg.name + ' left');
    return;
  }
}

function disposeObject(root) {
  root.traverse(o => {
    if (o.geometry) o.geometry.dispose?.();
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        m.map?.dispose?.();
        m.alphaMap?.dispose?.();
        m.normalMap?.dispose?.();
        m.dispose?.();
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Death / respawn
// ---------------------------------------------------------------------------
function dieSelf(killer) {
  if (G.dead) return;
  if (G.matchOver) { G.dead = true; return; }
  G.dead = true;
  G.deadAt = nowMs();
  G.deathT = 0;
  G.killer = killer;
  G.charging = false;
  G.charge = 0;
  G.sprintToggle = false;
  G.crouchToggle = false;
  G.sliding = false;
  G.desat = 0;
  G.flash = 0.8;
  viewmodel.setVisible(false);
  ui.death.classList.remove('hidden');
  ui.deathKiller.textContent = killer;
  ui.chargeRing.classList.remove('active');
  ui.chargeLabel.classList.remove('show');
  audio.death();
  effects.deathBurst(G.pos.x, G.pos.y, G.pos.z);
}

function reviveSelf(entry) {
  if (!G.dead && !entry) return;
  G.dead = false;
  G.deathT = 0;
  G.killer = '';
  ui.death.classList.add('hidden');
  viewmodel.setVisible(true);
  G.vy = 0;
  G.grounded = true;
  G.sprintToggle = false;
  G.crouchToggle = false;
  G.sliding = false;
  if (entry) {
    G.pos.set(entry[1], entry[2], entry[3]);
    G.yaw = entry[4];
    G.pitch = entry[5];
  }
  audio.respawn();
}

function updateDeathUI(dt) {
  if (!G.dead || G.matchOver) return;
  const elapsed = (nowMs() - G.deadAt) / 1000;
  const p = Math.min(1, elapsed / (RESPAWN_MS / 1000));
  ui.respawnBar.style.width = (p * 100) + '%';
  const remain = Math.max(0, RESPAWN_MS / 1000 - elapsed);
  ui.respawnText.textContent = remain > 0 ? `RESPAWNING IN ${remain.toFixed(1)} s` : 'RESPAWNING…';
  G.desat = Math.min(1, G.desat + dt * 2.2);
}

// ---------------------------------------------------------------------------
// Pause / pointer lock
// ---------------------------------------------------------------------------
function openPause(first = false) {
  const mode = activeMode();
  const size = activeTeamSize();
  ui.pause.classList.remove('hidden');
  ui.resumeBtn.disabled = false;
  ui.resumeBtn.textContent = first ? 'START MATCH' : 'RESUME';
  ui.pauseTitle.textContent = first ? 'READY' : 'PAUSE';
  const mine = G.selfTeam ? TEAMS[G.selfTeam].name : 'YOUR';
  const enemy = G.selfTeam === 'red' ? 'BLUE' : G.selfTeam === 'blue' ? 'RED' : 'OTHER';
  ui.pauseKicker.textContent = first ? `${mode.name} · BEST OF ${ROUNDS_TO_WIN * 2 - 1}` : 'MATCH PAUSED';
  ui.pauseText.textContent = first
    ? `You are on ${mine} TEAM against ${enemy} TEAM — ${size} vs ${size}. ${mode.id === 'team' ? 'Bots hold every free slot.' : 'Invite a friend with the room code; bots take the rest.'} First to ${ROUND_WIN_SCORE} takes a round; first to ${ROUNDS_TO_WIN} rounds takes the match.`
    : 'The match keeps running. You are vulnerable.';
  ui.pauseBrief.classList.toggle('hidden', !first);
  if (first) {
    if (ui.briefMap) ui.briefMap.textContent = park?.name || 'MAP';
    if (ui.briefFormat) ui.briefFormat.textContent = `BEST OF ${ROUNDS_TO_WIN * 2 - 1}`;
    if (ui.briefRound) ui.briefRound.textContent = `${G.round} / ${ROUNDS_TO_WIN * 2 - 1}`;
  }
  const code = G.session?.code || '';
  ui.pauseRoom?.classList.toggle('hidden', !first || !code);
  if (ui.roomCode) ui.roomCode.textContent = code || '—';
  ui.scoreboard.classList.add('hidden');
}

function openGuestLobby() {
  const mode = activeMode();
  const size = activeTeamSize();
  const code = G.session?.code || '';
  ui.pause.classList.remove('hidden');
  ui.resumeBtn.disabled = true;
  ui.resumeBtn.textContent = 'WAITING FOR HOST';
  ui.pauseTitle.textContent = 'READY';
  ui.pauseKicker.textContent = `${mode.name} · ${size} VS ${size}`;
  ui.pauseText.textContent = 'You joined the room. The host starts the match — invite more riders with the room code below.';
  ui.pauseBrief.classList.add('hidden');
  ui.pauseRoom?.classList.toggle('hidden', !code);
  if (ui.roomCode) ui.roomCode.textContent = code || '—';
  ui.scoreboard.classList.add('hidden');
}

function closePause() {
  ui.pause.classList.add('hidden');
}

function resumeGame() {
  if (G.matchOver || G.guestLobby) return;
  audio.init();
  audio.setVolume(settings.vol);
  // The round countdown starts only when the player really enters the match.
  G.session?.armMatch?.();
  closePause();
  if (isTouch) {
    G.mode = 'playing';
    goImmersive();
    return;
  }
  const p = canvas.requestPointerLock();
  if (p && p.catch) p.catch(() => { /* fallback below */ });
  setTimeout(() => {
    if (document.pointerLockElement !== canvas) {
      // Browser blockiert Pointer Lock in seltenen Fällen – ohne Lock weiterspielen.
      G.mode = 'playing';
    }
  }, 250);
}

document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === canvas) {
    G.mode = 'playing';
    closePause();
  } else if (G.mode === 'playing' && !G.dead) {
    G.mode = 'paused';
    openPause(false);
  }
});

canvas.addEventListener('click', () => {
  if (isTouch) return;
  if (G.session && G.mode === 'playing' && document.pointerLockElement !== canvas) {
    canvas.requestPointerLock();
  }
});

// Back to the lobby without a page reload. A reload here meant a black flash
// and a fresh PeerJS handshake every time someone quit; clearing the match in
// place is immediate and the menu preview is already running.
function leaveGame(message = '') {
  // Set the mode first: leaving pointer lock fires pointerlockchange, and that
  // handler would otherwise reopen the pause card behind the menu.
  G.mode = 'menu';
  try { if (document.pointerLockElement) document.exitPointerLock(); } catch {}

  const session = G.session;
  G.session = null;
  try { session?.close(); } catch {}
  presence?.setState(null, 0);
  G.zone = null;
  G.zoneVisR = WORLD.playRadius;
  G.chill = 0;
  G.selfTeam = null;
  G.teamScores.red = 0;
  G.teamScores.blue = 0;
  G.phase = 'lobby';
  G.round = 1;
  G.roundWins = { red: 0, blue: 0 };
  G.roundTime = ROUND_TIME_MS;
  G.phaseEnds = 0;
  G.suddenDeath = false;
  G.matchOver = false;
  ui.teamHud?.classList.add('hidden');
  whiteoutWall.visible = false;
  ui.whiteoutHud.classList.add('hidden');
  ui.whiteoutFx.classList.remove('on');
  hideRoundIntro();
  hideLineup();
  hideResultCard();
  closeModes();
  MM.active = false;
  MM.reloading = false;
  mmStopClock();
  mmShowOverlay(false);
  ui.pauseBrief?.classList.add('hidden');
  ui.pauseRoom?.classList.add('hidden');
  G.guestLobby = false;
  if (ui.resumeBtn) ui.resumeBtn.disabled = false;

  G.selfId = null;
  G.spawned = false;
  G.dead = false;
  G.deathT = 0;
  G.killer = '';
  G.matchEnd = false;
  G.matchOver = false;
  G.earned = 0;
  G.charging = false;
  G.charge = 0;
  G.cooldown = 0;
  G.flash = 0;
  G.desat = 0;
  G.focus = 0;
  G.shake = 0;
  G.vy = 0;
  G.grounded = true;
  G.stamina = 1;
  G.staminaLock = 0;
  G.jumpBuf = 0;
  G.coyote = 0;
  G.sprintToggle = false;
  G.crouchToggle = false;
  G.sliding = false;
  G.touchX = 0;
  G.touchY = 0;
  G.keys.clear();
  G.scores.clear();
  G.roster.clear();

  // Other players and snowballs belong to the match that just ended.
  for (const [, r] of G.remotes) { scene.remove(r.root); disposeObject(r.root); }
  G.remotes.clear();
  for (const [, pr] of G.projectiles) scene.remove(pr.mesh);
  G.projectiles.clear();

  // Drop every in-match layer before the lobby reappears.
  viewmodel.setVisible(false);
  ui.hud.classList.add('hidden');
  ui.pause.classList.add('hidden');
  ui.death.classList.add('hidden');
  ui.matchBanner.classList.add('hidden');
  ui.scoreboard.classList.add('hidden');
  ui.loading.classList.add('hidden');
  ui.chargeRing.classList.remove('active');
  ui.chargeLabel.classList.remove('show');
  ui.chargeWrap.classList.remove('full');
  ui.stick?.classList.remove('active');
  if (ui.stickKnob) ui.stickKnob.style.transform = '';
  ui.killfeed.innerHTML = '';
  ui.toast.innerHTML = '';
  ui.scoreRows.innerHTML = '';
  ui.respawnBar.style.width = '0%';
  ui.onlineCount.textContent = '1';
  ui.pingVal.textContent = '0';
  closeParks();
  setMenuStatus(message || 'Ready.', message ? 'err' : '');

  // A clean play tab, then the main screen.
  setMenuTab('play');
  closeInfo();
  setCustomizer(false);
  ui.optionsPanel?.classList.add('hidden');
  ui.menu.classList.remove('hidden');
  ui.menu.scrollTop = 0;
  preview.show();

  setLoading(false);
}

window.addEventListener('beforeunload', () => {
  try { G.session?.close(); } catch {}
  presence?.stop();
});

// ---------------------------------------------------------------------------
// Stance: sprint and crouch are taps, not holds. One tap flips the state, so
// both hands stay free for aiming. Tapping crouch while sprinting turns the
// run into a slide and leaves you crouched when the skid ends.
// ---------------------------------------------------------------------------
function stanceReady() {
  return !!G.session && G.mode === 'playing' && G.phase === 'live' && !G.dead && G.spawned;
}

function syncTouchStance() {
  ui.touchSprint?.classList.toggle('is-on', G.sprintToggle);
  ui.touchDuck?.classList.toggle('is-on', G.crouchToggle);
}

function toggleSprint() {
  if (!stanceReady()) return;
  G.sprintToggle = !G.sprintToggle;
  if (G.sprintToggle) {
    G.crouchToggle = false;
    G.sliding = false;
    G.slideT = 0;
  }
  syncTouchStance();
}

function toggleCrouch() {
  if (!stanceReady()) return;
  if (G.sliding) {
    G.sliding = false;
    G.crouchToggle = true;
    syncTouchStance();
    return;
  }
  const speed = Math.hypot(moveDir.x, moveDir.z);
  if (G.sprintToggle && G.grounded && speed > PLAYER.walk * 0.8) {
    startSlide(speed);
    syncTouchStance();
    return;
  }
  G.crouchToggle = !G.crouchToggle;
  if (G.crouchToggle) G.sprintToggle = false;
  syncTouchStance();
}

function startSlide(speed) {
  if (speed > 0.6) {
    G.slideDirX = moveDir.x / speed;
    G.slideDirZ = moveDir.z / speed;
  } else {
    G.slideDirX = -Math.sin(G.yaw);
    G.slideDirZ = -Math.cos(G.yaw);
  }
  G.sliding = true;
  G.slideT = 0;
  G.slideSpeed = Math.max(PLAYER.sprint, speed) * 1.12;
  G.slideFx = 0;
  G.crouchToggle = true;
  G.sprintToggle = false;
  G.shake = Math.max(G.shake, 0.02);
  effects.spray(G.pos.x, G.pos.z, -G.slideDirX, -G.slideDirZ, 1.1);
  audio.footstep(true);
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  const key = e.code;
  // any real keyboard key means desktop play; typing in a field is not a
  // hardware-keyboard signal (a phone's soft keyboard fires keydown too)
  const pressed = key || e.key;
  if (isTouch && pressed && pressed !== 'Unidentified' && !isTypingTarget(e.target)) setTouchMode(false);
  if (['Space', 'Tab', 'KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(key)) e.preventDefault();

  if (key === 'Tab') {
    if (G.session && !G.dead) {
      ui.scoreboard.classList.remove('hidden');
      renderScoreboard(true);
    }
    return;
  }
  if (key === 'Escape') {
    if (!ui.modes?.classList.contains('hidden')) { closeModes(); return; }
    if (!ui.matchmaking?.classList.contains('hidden') || !ui.mapVote?.classList.contains('hidden')) { mmCancel(); return; }
    if (!ui.parks?.classList.contains('hidden')) { closeParks(); return; }
    if (G.session && G.mode === 'playing') document.exitPointerLock?.();
    return;
  }
  if (key === 'KeyM') {
    audio.init();
    audio.setMuted(!audio.isMuted());
    ui.muteBtn.textContent = audio.isMuted() ? 'SOUND OFF' : 'SOUND ON';
    radio.setMuted(audio.isMuted());
    return;
  }
  if (key === 'KeyF') {
    settings.showFps = !settings.showFps;
    saveSettings();
    ui.perfChip.classList.toggle('hidden', !settings.showFps);
    showToast(settings.showFps ? 'FPS display on' : 'FPS display off');
    return;
  }
  if (key === 'ShiftLeft' || key === 'ShiftRight') {
    toggleSprint();
    return;
  }
  if (key === 'ControlLeft' || key === 'ControlRight') {
    toggleCrouch();
    return;
  }
  if (key === 'Space') G.jumpBuf = 0.16;
  G.keys.add(key);
});

window.addEventListener('keyup', (e) => {
  G.keys.delete(e.code);
  if (e.code === 'Tab') {
    ui.scoreboard.classList.add('hidden');
    updateScoreboardVisibility();
  }
});

window.addEventListener('blur', () => {
  G.keys.clear();
  G.charging = false;
  G.charge = 0;
  G.sprintToggle = false;
  G.sliding = false;
});

document.addEventListener('mousemove', (e) => {
  if (!hasMouse()) return;
  if (G.mode !== 'playing') return;
  const s = 0.0021 * settings.sens;
  G.yaw -= e.movementX * s;
  G.pitch -= e.movementY * s;
  G.pitch = Math.max(-1.5, Math.min(1.5, G.pitch));
  G.mouseSwayX = THREE.MathUtils.clamp(G.mouseSwayX + e.movementX * 0.05, -12, 12);
  G.mouseSwayY = THREE.MathUtils.clamp(G.mouseSwayY + e.movementY * 0.05, -12, 12);
});

function beginCharge() {
  if (G.mode !== 'playing' || G.phase !== 'live' || !G.session || G.dead) return;
  if (G.cooldown > 0 || G.charging) return;
  G.charging = true;
  G.charge = 0;
  ui.chargeRing.classList.add('active');
  ui.chargeLabel.classList.add('show');
}

document.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  audio.init();
  if (!hasMouse()) return;
  beginCharge();
});

document.addEventListener('mouseup', (e) => {
  if (e.button !== 0) return;
  if (!G.charging) return;
  G.charging = false;
  throwSnowball();
});

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

// ---------------------------------------------------------------------------
// Touch input: left stick, drag-to-look, hold-to-throw and stance buttons.
// ---------------------------------------------------------------------------
let stickId = null;
function updateStick(e) {
  if (!ui.stick) return;
  const r = ui.stick.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  let dx = (e.clientX - cx) / (r.width / 2);
  let dy = (e.clientY - cy) / (r.height / 2);
  const len = Math.hypot(dx, dy);
  if (len > 1) { dx /= len; dy /= len; }
  if (Math.hypot(dx, dy) < 0.16) { dx = 0; dy = 0; }
  G.touchX = dx;
  G.touchY = dy;
  const knob = ui.stickKnob;
  const travel = Math.max(0, (r.width - (knob?.offsetWidth || 0)) / 2 - 4);
  if (knob) knob.style.transform = `translate(${dx * travel}px, ${dy * travel}px)`;
}
function endStick(e) {
  if (e.pointerId !== stickId) return;
  stickId = null;
  G.touchX = 0;
  G.touchY = 0;
  ui.stick?.classList.remove('active');
  if (ui.stickKnob) ui.stickKnob.style.transform = '';
}
ui.stick?.addEventListener('pointerdown', (e) => {
  if (!isTouch) return;
  e.preventDefault();
  stickId = e.pointerId;
  ui.stick.classList.add('active');
  try { ui.stick.setPointerCapture(e.pointerId); } catch {}
  updateStick(e);
});
ui.stick?.addEventListener('pointermove', (e) => { if (e.pointerId === stickId) updateStick(e); });
ui.stick?.addEventListener('pointerup', endStick);
ui.stick?.addEventListener('pointercancel', endStick);

let lookId = null, lookX = 0, lookY = 0;
let throwAimId = null, throwAimX = 0, throwAimY = 0;
canvas.addEventListener('pointerdown', (e) => {
  if (!isTouch || e.pointerType === 'mouse') return;
  if (!G.session || G.mode !== 'playing' || G.dead) return;
  lookId = e.pointerId;
  lookX = e.clientX;
  lookY = e.clientY;
  try { canvas.setPointerCapture(e.pointerId); } catch {}
});
function applyLook(dx, dy) {
  const s = 0.0034 * settings.sens;
  G.yaw -= dx * s;
  G.pitch = Math.max(-1.5, Math.min(1.5, G.pitch - dy * s));
}
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerId !== lookId) return;
  const dx = e.clientX - lookX, dy = e.clientY - lookY;
  lookX = e.clientX;
  lookY = e.clientY;
  applyLook(dx, dy);
});
function endLook(e) { if (e.pointerId === lookId) lookId = null; }
canvas.addEventListener('pointerup', endLook);
canvas.addEventListener('pointercancel', endLook);

// Switching input while the match runs: park the virtual stick and the touch
// look, and hand the controls back to mouse and keyboard (or the other way).
function setTouchMode(on) {
  if (isTouch === on) return;
  isTouch = on;
  document.body.classList.toggle('is-touch', on);
  setRadioCollapsed(on);
  G.touchX = 0;
  G.touchY = 0;
  stickId = null;
  lookId = null;
  throwAimId = null;
  ui.stick?.classList.remove('active');
  if (ui.stickKnob) ui.stickKnob.style.transform = '';
  if (on && document.pointerLockElement) {
    try { document.exitPointerLock(); } catch {}
  }
  syncOrientation();
}

// A real finger brings the touch layout; a mouse movement or click leaves it
// immediately, without waiting for a key press.
document.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch' && !isTouch) setTouchMode(true);
  else if (e.pointerType === 'mouse' && isTouch) setTouchMode(false);
}, true);
document.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse' && isTouch) setTouchMode(false);
}, { passive: true });

ui.touchThrow?.addEventListener('pointerdown', (e) => {
  if (!isTouch) return;
  e.preventDefault();
  audio.init();
  try { ui.touchThrow.setPointerCapture(e.pointerId); } catch {}
  throwAimId = e.pointerId;
  throwAimX = e.clientX;
  throwAimY = e.clientY;
  beginCharge();
});
// The throw finger also aims: keep holding, drag to turn, release to throw.
ui.touchThrow?.addEventListener('pointermove', (e) => {
  if (e.pointerId !== throwAimId) return;
  const dx = e.clientX - throwAimX;
  const dy = e.clientY - throwAimY;
  throwAimX = e.clientX;
  throwAimY = e.clientY;
  applyLook(dx, dy);
});
ui.touchThrow?.addEventListener('pointerup', (e) => {
  if (!isTouch) return;
  e.preventDefault();
  if (e.pointerId === throwAimId) throwAimId = null;
  if (G.charging) { G.charging = false; throwSnowball(); }
});
ui.touchThrow?.addEventListener('pointercancel', () => {
  throwAimId = null;
  if (G.charging) {
    G.charging = false;
    G.charge = 0;
    ui.chargeRing.classList.remove('active');
    ui.chargeLabel.classList.remove('show');
  }
});
ui.touchJump?.addEventListener('click', () => { if (stanceReady()) G.jumpBuf = 0.16; });
ui.touchDuck?.addEventListener('click', () => { toggleCrouch(); syncTouchStance(); });
ui.touchSprint?.addEventListener('click', () => { toggleSprint(); syncTouchStance(); });
ui.touchScore?.addEventListener('click', () => {
  if (!G.session) return;
  const nowHidden = ui.scoreboard.classList.toggle('hidden');
  if (!nowHidden) renderScoreboard(true);
});
ui.scoreboard?.addEventListener('pointerdown', () => { if (isTouch) ui.scoreboard.classList.add('hidden'); });

// ---------------------------------------------------------------------------
// Throw
// ---------------------------------------------------------------------------
function throwSnowball() {
  const power = Math.min(1, G.charge);
  G.charge = 0;
  ui.chargeRing.classList.remove('active');
  ui.chargeLabel.classList.remove('show');
  ui.chargeWrap.classList.remove('full');
  if (!G.session || G.dead || G.mode !== 'playing' || G.phase !== 'live') return;

  // a rushed throw is weaker and less accurate than a full wind-up
  const speed = 15 + power * 19;
  const moveSpread = Math.min(1, Math.hypot(moveDir.x, moveDir.z) / PLAYER.sprint);
  const spread = 0.004 + moveSpread * 0.017 + (1 - power) * 0.011 + (G.grounded ? 0 : 0.008);

  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  dir.x += (Math.random() - 0.5) * spread;
  dir.y += (Math.random() - 0.5) * spread * 0.7;
  dir.z += (Math.random() - 0.5) * spread;
  dir.normalize();

  const right = new THREE.Vector3().crossVectors(dir, camera.up).normalize();
  const origin = camera.position.clone()
    .add(dir.clone().multiplyScalar(0.46))
    .add(right.clone().multiplyScalar(0.15))
    .add(new THREE.Vector3(0, -0.10, 0));

  const vel = dir.clone().multiplyScalar(speed);
  vel.x += WIND.x * 0.25;
  vel.z += WIND.z * 0.25;

  G.throwSeq++;
  const id = `${G.selfId}:${G.throwSeq}`;
  spawnProjectileVisual(id, origin.toArray(), vel.toArray());
  G.session.throwBall(G.throwSeq, origin.toArray(), vel.toArray());

  viewmodel.throwBall();
  G.cooldown = 0.30 + (1 - power) * 0.14;
  G.fovKick = 2.6 + power * 1.2;
  G.recoil += 0.005 + power * 0.013;
  G.shake = Math.max(G.shake, 0.028 + power * 0.012);
  audio.throwWhoosh();
}

function spawnProjectileVisual(id, o, v) {
  if (G.projectiles.has(id)) return;
  const mesh = effects.createBallMesh();
  mesh.position.set(o[0], o[1], o[2]);
  scene.add(mesh);
  G.projectiles.set(id, {
    id, mesh,
    p: new THREE.Vector3(o[0], o[1], o[2]),
    v: new THREE.Vector3(v[0], v[1], v[2]),
    life: 0, trailT: 0,
    spin: new THREE.Vector3(Math.random() * 4, Math.random() * 4, Math.random() * 4)
  });
}

// ---------------------------------------------------------------------------
// Aim arc: while the world is frozen for a throw, draw where the snowball will
// actually go (gravity, drag and wind included) plus a landing ring.
// ---------------------------------------------------------------------------
const aim = (() => {
  const N = 64;
  const geo = new THREE.BufferGeometry();
  const pts = new Float32Array(N * 3);
  geo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
  // a dotted glow reads far better than a hairline in a snowstorm
  const dotC = document.createElement('canvas');
  dotC.width = dotC.height = 64;
  const dctx = dotC.getContext('2d');
  const dg = dctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  dg.addColorStop(0, 'rgba(255,255,255,1)');
  dg.addColorStop(0.35, 'rgba(210,240,255,0.85)');
  dg.addColorStop(1, 'rgba(180,225,255,0)');
  dctx.fillStyle = dg;
  dctx.fillRect(0, 0, 64, 64);
  const dotTex = new THREE.CanvasTexture(dotC);
  const mat = new THREE.PointsMaterial({
    map: dotTex, color: 0xbfe9ff, size: 6.5, sizeAttenuation: false,
    transparent: true, opacity: 0, depthWrite: false, alphaTest: 0.02,
    blending: THREE.AdditiveBlending, fog: false
  });
  const line = new THREE.Points(geo, mat);
  line.frustumCulled = false;
  line.visible = false;
  scene.add(line);

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.26, 0.36, 40),
    new THREE.MeshBasicMaterial({
      color: 0xcdeeff, transparent: true, opacity: 0, depthWrite: false,
      side: THREE.DoubleSide, fog: false, blending: THREE.AdditiveBlending
    })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.visible = false;
  scene.add(ring);

  const p = new THREE.Vector3(), v = new THREE.Vector3(), dir = new THREE.Vector3();
  let fade = 0;

  function update(dt, charge) {
    const targetFade = (charge > 0.10 && !G.dead && G.mode === 'playing') ? Math.min(1, (charge - 0.1) * 3.4) : 0;
    fade += (targetFade - fade) * Math.min(1, dt * 16);
    if (fade < 0.02) { line.visible = false; ring.visible = false; return; }

    const power = Math.min(1, charge);
    camera.updateMatrixWorld();
    camera.getWorldDirection(dir);
    p.copy(camera.position).addScaledVector(dir, 0.46);
    p.y -= 0.10;
    v.copy(dir).multiplyScalar(15 + power * 19);
    v.x += WIND.x * 0.25;
    v.z += WIND.z * 0.25;

    const step = 0.032;
    let n = 0;
    for (let i = 0; i < N; i++) {
      pts[i * 3] = p.x; pts[i * 3 + 1] = p.y; pts[i * 3 + 2] = p.z;
      n = i;
      v.y -= BALL.gravity * step;
      const dragF = Math.max(0, 1 - BALL.drag * step);
      v.x *= dragF; v.y *= dragF; v.z *= dragF;
      v.x += WIND.x * step;
      v.z += WIND.z * step;
      p.addScaledVector(v, step);
      const g = terrainHeight(p.x, p.z) + 0.06;
      if (p.y <= g) { p.y = g; n = i + 1; break; }
    }
    for (let i = n + 1; i < N; i++) {
      pts[i * 3] = p.x; pts[i * 3 + 1] = p.y; pts[i * 3 + 2] = p.z;
    }
    geo.attributes.position.needsUpdate = true;
    geo.setDrawRange(0, Math.min(N, n + 2));
    line.visible = true;
    mat.opacity = 0.85 * fade;

    ring.position.set(p.x, p.y + 0.04, p.z);
    ring.visible = true;
    ring.material.opacity = 0.45 * fade;
    ring.scale.setScalar(1 + (1 - fade) * 0.5);
  }

  return { update };
})();

function updateProjectiles(dt) {
  for (const [id, pr] of G.projectiles) {
    pr.life += dt;
    pr.v.y -= BALL.gravity * dt;
    const dragF = Math.max(0, 1 - BALL.drag * dt);
    pr.v.x *= dragF; pr.v.y *= dragF; pr.v.z *= dragF;
    pr.v.x += WIND.x * dt;
    pr.v.z += WIND.z * dt;
    pr.p.addScaledVector(pr.v, dt);
    pr.mesh.position.copy(pr.p);
    pr.mesh.rotation.x += pr.spin.x * dt;
    pr.mesh.rotation.y += pr.spin.y * dt;

    pr.trailT += dt;
    if (pr.trailT > 0.016) {
      pr.trailT = 0;
      effects.trail(pr.p.x, pr.p.y, pr.p.z);
    }

    const ground = terrainHeight(pr.p.x, pr.p.z);
    if (pr.p.y < ground - 0.25 || pr.life > 9 || Math.hypot(pr.p.x, pr.p.z) > WORLD.half) {
      scene.remove(pr.mesh);
      G.projectiles.delete(id);
    }
  }
}

// ---------------------------------------------------------------------------
// Local movement
// ---------------------------------------------------------------------------
const moveDir = new THREE.Vector3();
const wishDir = new THREE.Vector3();

function updateLocalPlayer(dt, realDt = dt) {
  if (!G.spawned || !G.session) return;

  const alive = !G.dead;
  let wishX = 0, wishZ = 0;
  if (alive && G.mode === 'playing' && G.phase === 'live' && (hasMouse() || isTouch)) {
    let fwd = 0, side = 0;
    if (isTouch && Math.hypot(G.touchX, G.touchY) > 0.12) {
      fwd = -G.touchY;
      side = G.touchX;
    } else {
      fwd = (G.keys.has('KeyW') ? 1 : 0) - (G.keys.has('KeyS') ? 1 : 0);
      side = (G.keys.has('KeyD') ? 1 : 0) - (G.keys.has('KeyA') ? 1 : 0);
    }
    if (fwd || side) {
      const sin = Math.sin(G.yaw), cos = Math.cos(G.yaw);
      wishX = -sin * fwd + cos * side;
      wishZ = -cos * fwd - sin * side;
      const len = Math.hypot(wishX, wishZ) || 1;
      wishX /= len; wishZ /= len;
    }
  }

  // --- stance: sprint and crouch are toggles ------------------------------
  const wantsToMove = Math.hypot(wishX, wishZ) > 0.01;
  const sprinting = G.sprintToggle && wantsToMove && alive && G.mode === 'playing' &&
    !G.crouchToggle && !G.sliding && G.stamina > 0.02 && G.staminaLock <= 0;

  if (sprinting) {
    G.stamina = Math.max(0, G.stamina - dt * 0.29);
    if (G.stamina <= 0) { G.staminaLock = 1.1; G.sprintToggle = false; }
  } else {
    G.stamina = Math.min(1, G.stamina + dt * (wantsToMove ? 0.16 : 0.32));
  }
  G.staminaLock = Math.max(0, G.staminaLock - dt);

  // --- slide --------------------------------------------------------------
  // Tapping crouch while sprinting converts the run into a skid: the momentum
  // stays, the body drops, and A/D carve the line instead of steering it.
  let slideLean = 0;
  if (G.sliding) {
    G.slideT += dt;
    const k = Math.min(1, G.slideT / G.slideDur);
    if (!alive || G.mode !== 'playing' || !G.grounded || G.slideT >= G.slideDur) {
      G.sliding = false;
    } else {
      const speed = G.slideSpeed * (1 - 0.62 * k * k);
      const steer = ((G.keys.has('KeyD') ? 1 : 0) - (G.keys.has('KeyA') ? 1 : 0)) ||
        (isTouch && Math.abs(G.touchX) > 0.2 ? Math.sign(G.touchX) : 0);
      if (steer) {
        const a = steer * dt * 1.45;
        const c = Math.cos(a), s = Math.sin(a);
        const dx = G.slideDirX * c - G.slideDirZ * s;
        const dz = G.slideDirX * s + G.slideDirZ * c;
        G.slideDirX = dx; G.slideDirZ = dz;
        slideLean = steer;
      }
      moveDir.x = G.slideDirX * speed;
      moveDir.z = G.slideDirZ * speed;
      G.slideFx -= dt;
      if (G.slideFx <= 0) {
        G.slideFx = 0.055;
        effects.spray(G.pos.x, G.pos.z, -G.slideDirX, -G.slideDirZ, 0.85);
        audio.footstep(true);
      }
    }
  }

  const maxSpeed = G.crouchToggle ? PLAYER.crouch : (sprinting ? PLAYER.sprint : PLAYER.walk);
  const accel = G.grounded ? 32 : 7.5;

  // steep ground pulls you downhill instead of letting you stand on a wall
  if (alive && G.grounded && !G.sliding) {
    const slope = terrainSlope(G.pos.x, G.pos.z);
    if (slope > 0.26) {
      const n = terrainNormal(G.pos.x, G.pos.z);
      const pull = (slope - 0.26) * 26;
      moveDir.x += n.x * pull * dt;
      moveDir.z += n.z * pull * dt;
    }
  }

  if (!G.sliding) {
    moveDir.x += (wishX * maxSpeed - moveDir.x) * Math.min(1, accel * dt);
    moveDir.z += (wishZ * maxSpeed - moveDir.z) * Math.min(1, accel * dt);

    if (G.grounded && !wantsToMove) {
      const f = Math.max(0, 1 - dt * 9);
      moveDir.x *= f;
      moveDir.z *= f;
    }
  }

  G.coyote = G.grounded ? 0.12 : Math.max(0, G.coyote - dt);
  G.jumpBuf = Math.max(0, G.jumpBuf - dt);

  if (alive) {
    G.pos.x += moveDir.x * dt;
    G.pos.z += moveDir.z * dt;
    resolvePlayerCollision(G.pos);
    clampToWorld(G.pos);

    if (G.jumpBuf > 0 && G.coyote > 0 && G.mode === 'playing') {
      // jumping stands you up out of a crouch or a slide
      G.sliding = false;
      G.crouchToggle = false;
      G.vy = 6.1;
      G.grounded = false;
      G.coyote = 0;
      G.jumpBuf = 0;
      effects.spray(G.pos.x, G.pos.z, moveDir.x, moveDir.z, 0.8);
    }

    G.vy -= 24 * dt;
    G.pos.y += G.vy * dt;
    const ground = terrainHeight(G.pos.x, G.pos.z);
    if (G.pos.y <= ground) {
      const impact = Math.max(0, -G.vy);
      if (!G.grounded && impact > 1.5) {
        const force = Math.min(1.7, impact / 9);
        G.landDip = Math.min(0.17, 0.04 + force * 0.13);
        G.shake = Math.max(G.shake, 0.015 + force * 0.07);
        effects.landing(G.pos.x, ground, G.pos.z, force);
        audio.footstep(force > 0.8);
      }
      G.pos.y = ground;
      G.vy = 0;
      G.grounded = true;
    } else {
      G.grounded = false;
    }
    if (G.pos.y < -30) { G.pos.y = terrainHeight(G.pos.x, G.pos.z) + 1; }
  } else {
    moveDir.multiplyScalar(0.9);
  }

  // camera
  const speed = Math.hypot(moveDir.x, moveDir.z);
  const speedFactor = Math.min(1, speed / PLAYER.walk);
  G.bobT += dt * (2.2 + speed * 1.45);
  // crouch and slide are smoothed so a tap never pops the view
  const crouchTarget = (G.crouchToggle || G.sliding) && alive ? 1 : 0;
  G.crouchBlend += (crouchTarget - G.crouchBlend) * Math.min(1, dt * 12);
  G.slideBlend += ((G.sliding ? 1 : 0) - G.slideBlend) * Math.min(1, dt * 10);
  const stanceDrop = 0.60 * G.crouchBlend + 0.10 * G.slideBlend;
  const bobScale = 1 - 0.55 * G.crouchBlend;

  const bobY = Math.sin(G.bobT * 2) * 0.028 * speedFactor * bobScale;
  const bobRoll = Math.sin(G.bobT) * 0.008 * speedFactor * bobScale;

  G.recoil *= Math.max(0, 1 - dt * 9);
  G.shake *= Math.max(0, 1 - dt * 6);

  G.landDip *= Math.max(0, 1 - dt * 7);
  let eye = PLAYER.eye - G.landDip - stanceDrop;

  if (G.dead) {
    G.deathT = Math.min(1, G.deathT + dt * 1.8);
    const k = 1 - Math.pow(1 - G.deathT, 3);
    eye = PLAYER.eye + (0.42 - PLAYER.eye) * k;
    camera.rotation.z = 0.6 * k;
    G.pitch += (Math.min(1.2, G.pitch + 0.9) - G.pitch) * Math.min(1, dt * 3);
  } else {
    const rollTarget = bobRoll - G.slideBlend * (0.055 - slideLean * 0.035);
    camera.rotation.z += (rollTarget - camera.rotation.z) * Math.min(1, dt * 10);
  }

  const shakeX = (Math.random() - 0.5) * G.shake;
  const shakeY = (Math.random() - 0.5) * G.shake;

  camera.position.set(
    G.pos.x + shakeX,
    G.pos.y + eye + (G.dead ? 0 : bobY) + shakeY,
    G.pos.z
  );
  camera.rotation.set(
    G.pitch + G.recoil + shakeY * 0.6,
    G.yaw + shakeX * 0.3,
    camera.rotation.z,
    'YXZ'
  );

  // FOV
  const sprintFov = (sprinting && speed > 1 && !G.dead) ? 2.5 : 0;
  G.fovKick *= Math.max(0, 1 - dt * 6);
  const targetFov = 76 + sprintFov + (G.dead ? 8 : 0) + G.fovKick - G.focus * 2.6
    + G.slideBlend * 6.5 - G.crouchBlend * 1.5;
  camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 8);
  camera.updateProjectionMatrix();

  // footprints + crunch
  if (alive && G.grounded && speed > 0.8 && G.mode === 'playing' && !G.sliding) {
    G.footAccum += speed * dt;
    const stepDist = G.crouchToggle ? 0.78 : (sprinting ? 1.45 : 1.05);
    if (G.footAccum >= stepDist) {
      G.footAccum = 0;
      G.footSide *= -1;
      effects.footstep(G.pos.x, G.pos.z, G.yaw + Math.PI, G.footSide);
      if (sprinting) effects.spray(G.pos.x, G.pos.z, -moveDir.x, -moveDir.z, 0.45);
      audio.footstep(sprinting && !G.crouchToggle);
    }
  } else if (G.footAccum > 0) {
    G.footAccum = Math.max(0, G.footAccum - dt);
  }

  // breath vapor
  if (!G.dead && G.mode === 'playing') {
    G.breathTimer -= realDt;
    if (G.breathTimer <= 0) {
      G.breathTimer = 2.8 + Math.random() * 1.6;
      const dir = new THREE.Vector3();
      camera.getWorldDirection(dir);
      effects.breath(
        camera.position.x + dir.x * 0.28 + 0.06,
        camera.position.y - 0.12,
        camera.position.z + dir.z * 0.28,
        dir.x, dir.z
      );
    }
  }

  // viewmodel
  const swayX = THREE.MathUtils.clamp(G.mouseSwayX, -14, 14);
  const swayY = THREE.MathUtils.clamp(G.mouseSwayY, -14, 14);
  G.mouseSwayX *= Math.max(0, 1 - realDt * 7);
  G.mouseSwayY *= Math.max(0, 1 - realDt * 7);

  // The arm sits at a fixed distance from the eye, so a narrow window makes it
  // read as a tree trunk. Scale the pivots with the field of view instead of
  // pushing them back, which would drag the hand into the middle of the screen.
  const vmScale = THREE.MathUtils.clamp(camera.aspect / 1.62, 0.60, 1.0) * 1.10;
  for (const part of viewmodel.group.children) {
    if (part.scale.x !== vmScale) part.scale.setScalar(vmScale);
  }
  viewmodel.update(realDt, {
    speed, sprinting, charging: G.charge,
    swayX, swayY, grounded: G.grounded, spread: vmScale,
    crouch: G.crouchBlend, sliding: G.slideBlend
  });
  viewmodel.setVisible(!G.dead && G.mode !== 'menu');
  aim.update(realDt, G.charging ? G.charge : 0);
}

// ---------------------------------------------------------------------------
// Remote players
// ---------------------------------------------------------------------------
function updateRemotes(dt) {
  const renderTime = nowMs() - 115;

  for (const [, r] of G.remotes) {
    const buf = r.buf;
    if (buf.length === 0) continue;

    let a = buf[0], b = buf[buf.length - 1];
    for (let i = 0; i < buf.length - 1; i++) {
      if (buf[i].t <= renderTime && buf[i + 1].t >= renderTime) { a = buf[i]; b = buf[i + 1]; break; }
    }
    if (renderTime >= b.t) { a = b = buf[buf.length - 1]; }

    const span = Math.max(1, b.t - a.t);
    const k = Math.max(0, Math.min(1, (renderTime - a.t) / span));

    const x = a.x + (b.x - a.x) * k;
    const y = a.y + (b.y - a.y) * k;
    const z = a.z + (b.z - a.z) * k;

    let dy = b.yaw - a.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    const yaw = a.yaw + dy * k;
    const pitch = a.pitch + (b.pitch - a.pitch) * k;

    const animId = b.anim | 0;
    r.lastAnim = animId;
    r.ch.root.position.set(x, y, z);
    r.ch.update(dt, {
      yaw,
      pitch,
      moving: animId === 1 || animId === 2 || animId === 4,
      sprinting: animId === 2,
      crouching: animId === 3 || animId === 4,
      sliding: animId === 5,
      dead: !!b.dead
    });
    if (r.tag) r.tag.visible = !b.dead;

    // collapse puff for remote players
    if (b.dead && !r.wasDead) {
      r.wasDead = true;
      effects.deathBurst(x, y, z);
      audio.impact({ x, y: y + 1, z }, camera, 'body');
    } else if (!b.dead) {
      r.wasDead = false;
    }

    // cold breath vapour
    if (!b.dead) {
      r.breathT = (r.breathT || 0) - dt;
      if (r.breathT <= 0) {
        r.breathT = 3.2 + Math.random() * 3.2;
        const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
        effects.breath(x + fx * 0.30, y + 1.48, z + fz * 0.30, fx, fz);
      }
    }

    // footprints + powder for moving players
    const moved = Math.hypot(x - r.lastPos.x, z - r.lastPos.z);
    r.lastPos.set(x, y, z);
    if (!b.dead && moved > 0.02 && moved < 2) {
      r.foot += moved;
      if (r.foot > 1.15) {
        r.foot = 0;
        r.side *= -1;
        effects.addFootprint(x, z, yaw + Math.PI, r.side);
      }
    }
    r.yaw = yaw; r.pitch = pitch;
  }
}

// ---------------------------------------------------------------------------
// Networking loop
// ---------------------------------------------------------------------------
function sendState() {
  if (!G.session || !G.spawned) return;
  const now = nowMs();
  if (now - G.lastInput < 50) return;
  G.lastInput = now;
  const speed = Math.hypot(moveDir.x, moveDir.z);
  const moving = speed > 0.6;
  let anim = 0;
  if (G.sliding) anim = 5;
  else if (G.crouchToggle) anim = moving ? 4 : 3;
  else if (moving) anim = (G.sprintToggle && speed > PLAYER.walk * 1.02) ? 2 : 1;
  G.session.input({
    t: 's',
    p: [Number(G.pos.x.toFixed(2)), Number(G.pos.y.toFixed(2)), Number(G.pos.z.toFixed(2))],
    y: Number(G.yaw.toFixed(3)),
    pitch: Number(G.pitch.toFixed(3)),
    a: anim,
    m: moving ? 1 : 0,
    sp: anim === 2 || anim === 5 ? 1 : 0
  });
}

// Optional FPS readout (key F) with the current adaptive render scale.
function updateFpsChip() {
  if (!settings.showFps) return;
  const t = performance.now();
  if (t - (G.lastFpsUpdate || 0) < 250) return;
  G.lastFpsUpdate = t;
  const fps = fpsFrames > 0 ? fpsFrames / Math.max(0.001, fpsAccum) : 0;
  ui.fpsVal.textContent = fps > 0 ? fps.toFixed(0) : '–';
  ui.fpsVal.classList.toggle('warn', fps > 0 && fps < 50);
  ui.fpsScale.textContent = renderScale.toFixed(2) + '×';
}

function updateHud(dt) {
  if (G.session) {
    const now = nowMs();
    if (now - G.lastPingUpdate > 1000) {
      G.lastPingUpdate = now;
      G.ping = G.session.ping();
      ui.pingVal.textContent = G.ping;
    }
  }

  // stamina bar + dynamic crosshair spread
  if (ui.staminaFill) {
    ui.staminaFill.style.width = (G.stamina * 100).toFixed(1) + '%';
    ui.staminaWrap.classList.toggle('empty', G.stamina < 0.22);
    ui.staminaWrap.classList.toggle('sprinting', G.staminaLock > 0);
  }
  const speedNow = Math.hypot(moveDir.x, moveDir.z);
  const targetSpread = (speedNow / PLAYER.sprint) * 0.55 + (G.charging ? G.charge * 0.5 : 0) + (G.grounded ? 0 : 0.45);
  G.spread += (targetSpread - G.spread) * Math.min(1, dt * 9);
  ui.chargeWrap.style.setProperty('--spread', G.spread.toFixed(3));

  if (G.charging && G.mode === 'playing') {
    G.charge = Math.min(1, G.charge + dt / 0.85);
    const c = 276.5 * (1 - G.charge);
    ui.chargeArc.style.strokeDashoffset = String(c);
    ui.chargeWrap.classList.toggle('full', G.charge > 0.985);
    const power = G.charge > 0.985 ? 'MAXIMALE WUCHT' : 'WUCHT ' + Math.round(G.charge * 100) + '%';
    ui.chargeLabel.textContent = power;
  }
  post.composite.uniforms.uFocus.value = G.focus;

  if (G.cooldown > 0) G.cooldown = Math.max(0, G.cooldown - dt);

  if (G.phase === 'countdown' && G.session) {
    if (ui.lineup && !ui.lineup.classList.contains('hidden')) {
      ui.roundIntro.classList.add('hidden');
      if (ui.lineupCount) ui.lineupCount.textContent = String(Math.max(1, Math.ceil(G.phaseEnds / 1000)));
    } else {
      ui.roundIntro.classList.remove('hidden');
      ui.riCount.textContent = String(Math.max(1, Math.ceil(G.phaseEnds / 1000)));
    }
  } else if (G.phase !== 'countdown') {
    ui.roundIntro.classList.add('hidden');
    hideLineup();
  }

  // The result card counts down on its own to the next round or match.
  if ((G.phase === 'roundEnd' || G.phase === 'matchEnd') && ui.podiumNext && !ui.podiumNext.classList.contains('hidden')) {
    ui.podiumNextVal.textContent = String(Math.max(0, Math.ceil((G.phaseEnds || 0) / 1000)));
  }

  updateDeathUI(dt);
  if (G.flash > 0) G.flash = Math.max(0, G.flash - dt * 1.7);
  post.composite.uniforms.uDesat.value = G.dead ? Math.min(0.85, G.desat) : Math.max(0, post.composite.uniforms.uDesat.value - dt * 2);
  post.composite.uniforms.uFlash.value = G.flash;

  if (!ui.scoreboard.classList.contains('hidden')) {
    if (nowMs() - G.lastScoreRender > 300) {
      G.lastScoreRender = nowMs();
      renderScoreboard(false);
    }
  }
}

function updateWhiteout(dt) {
  const zone = G.zone;
  const live = !!(G.session && G.phase === 'live' && zone && zone.phase >= 0);
  const frost = post.composite.uniforms.uFrost;

  if (!live) {
    whiteoutWall.visible = false;
    ui.whiteoutHud.classList.add('hidden');
    ui.whiteoutHud.style.setProperty('--chill', '0');
    ui.whiteoutFx.classList.remove('on');
    frost.value += (0.55 - frost.value) * Math.min(1, dt * 2);
    return;
  }

  G.zoneVisR += (zone.r - G.zoneVisR) * Math.min(1, dt * 1.9);
  whiteoutWall.visible = true;
  whiteoutWall.scale.set(G.zoneVisR, 72, G.zoneVisR);
  whiteoutMat.uniforms.uTime.value += dt;
  whiteoutMat.uniforms.uOpacity.value = zone.phase === 0 ? 0.09 : zone.phase === 2 ? 0.38 : 0.24;

  const dist = Math.hypot(G.pos.x, G.pos.z);
  const outside = zone.phase >= 1 && dist > zone.r && !G.dead;
  ui.whiteoutHud.classList.remove('hidden');
  ui.whiteoutHud.classList.toggle('danger', outside);
  ui.woKicker.textContent = outside
    ? 'FREEZING'
    : zone.phase === 2 ? 'FINAL WHITEOUT' : zone.phase === 0 ? 'STORM IN' : 'WHITEOUT';
  ui.woTime.textContent = zone.phase === 2
    ? Math.round(zone.r) + ' M'
    : Math.floor(zone.sec / 60) + ':' + String(zone.sec % 60).padStart(2, '0');
  ui.woMeta.textContent = outside
    ? 'GET INSIDE THE SAFE ZONE'
    : zone.phase === 0
      ? 'GET TO THE MIDDLE'
      : 'SAFE ZONE · ' + Math.round(zone.r) + ' M';
  ui.whiteoutFx.classList.toggle('on', outside);
  ui.whiteoutHud.style.setProperty('--chill', outside ? String(Math.min(1, G.chill || 0)) : '0');

  const targetFrost = outside ? 1.6 : 0.55;
  frost.value += (targetFrost - frost.value) * Math.min(1, dt * 2.4);
  if (outside) G.shake = Math.max(G.shake, 0.012);
}

function renderScoreboard(force) {
  if (!G.session) return;
  const rows = [];
  for (const [id, info] of G.roster) {
    const sc = G.scores.get(id) || { k: 0, d: 0, p: 0 };
    rows.push({ id, name: info.name, bot: info.bot, team: info.team === 'blue' ? 'blue' : 'red', p: 0, ...sc });
  }
  rows.sort((a, b) => {
    const at = a.team === 'blue' ? 1 : 0;
    const bt = b.team === 'blue' ? 1 : 0;
    return at - bt || b.k - a.k || a.d - b.d || a.name.localeCompare(b.name);
  });
  let lastTeam = '';
  const out = [];
  rows.forEach((r, i) => {
    if (r.team !== lastTeam) {
      lastTeam = r.team;
      const info = TEAMS[lastTeam] || TEAMS.red;
      const score = G.teamScores[lastTeam] || 0;
      out.push(`<div class="score-team ${lastTeam} ${lastTeam === G.selfTeam ? 'is-mine' : ''}">
        <span><i></i>${info.name} TEAM</span><b>${score}</b>
      </div>`);
    }
    const info = TEAMS[r.team] || TEAMS.red;
    out.push(`<div class="score-row ${r.id === G.selfId ? 'me' : ''}">
      <span class="rank">${i + 1}</span>
      <span class="name"><i class="swatch" style="background:${info.css}"></i>${escapeHtml(r.name)}${r.bot ? '<span class="bot-tag">BOT</span>' : ''}</span>
      <span class="k">${r.k}</span>
      <span class="d">${r.d}</span>
      <span class="p">${r.p || 0}</span>
    </div>`);
  });
  ui.scoreRows.innerHTML = out.join('');
}

function updateScoreboardVisibility() {
  if (!ui.scoreboard.classList.contains('hidden')) renderScoreboard(false);
}

function updateRoomInfo() {
  if (ui.soloCount) ui.soloCount.textContent = String(livePlayers());
  paintParkCounts();
  if (!G.session) return;
  presence?.setState(park.id, livePlayers());
  ui.onlineCount.textContent = livePlayers();
}

// ---------------------------------------------------------------------------
// Menu camera
// ---------------------------------------------------------------------------
function menuCamera(dt) {
  G.menuT += dt * 0.055;
  const t = G.menuT;
  const radius = 46 + Math.sin(t * 0.6) * 6;
  const cx = 4 + Math.cos(t) * radius;
  const cz = -8 + Math.sin(t) * radius;
  const cy = Math.max(terrainHeight(cx, cz) + 9, 11) + Math.sin(t * 0.8) * 2.5;
  camera.position.lerp(new THREE.Vector3(cx, cy, cz), Math.min(1, dt * 0.7));
  camera.lookAt(new THREE.Vector3(0, terrainHeight(0, -8) + 2.5, -8));
  camera.rotation.z = Math.sin(t * 0.4) * 0.015;
  camera.fov += (68 - camera.fov) * Math.min(1, dt * 2);
  camera.updateProjectionMatrix();
}

// ---------------------------------------------------------------------------
// Resize
// ---------------------------------------------------------------------------
function onResize() {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  post.resize(w, h, renderer.getPixelRatio());
  world.setSnowQuality(renderer.getPixelRatio());
}
window.addEventListener('resize', onResize);
onResize();

// ---------------------------------------------------------------------------
// Instant replay: records the last ~20 s and plays it back from other angles
// ---------------------------------------------------------------------------
const replay = createReplay({
  getScene: () => scene, getCanvas: () => renderer.domElement,
  getRenderer: () => renderer,
  makeThumbTarget: (size) => new THREE.WebGLRenderTarget(size, size),
  camera, G, effects, viewmodel, teamColorIdx, teamLook,
  getSelfLook: () => settings.look,
  getSelfTeam: () => G.selfTeam || '',
  terrainAt: (x, z) => terrainHeight(x, z),
  canUse: () => replayOwner
});
refreshReplayOwner();

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
let elapsed = 0;
let fpsAccum = 0;
let fpsFrames = 0;

function loop(fixedDt) {
  const now = performance.now();
  let dt = fixedDt ?? (now - G.lastFrame) / 1000;
  G.lastFrame = now;
  if (!Number.isFinite(dt) || dt <= 0) return;
  dt = Math.min(dt, 0.05);
  elapsed += dt;

  // Charging a throw only sets the power and the ring: the match keeps its
  // normal speed, so aiming never freezes the fight around you.
  G.focus = 0;
  const worldDt = dt;

  // Replay replaces the whole frame: the match is frozen and the ghosts follow
  // the recorded snapshots, the camera follows the selected view.
  if (replay.active) {
    replay.update(worldDt);
    viewmodel.setVisible(false);
    world.update(worldDt, camera, camera.position);
    effects.update(worldDt, camera);
    // The storm wall belongs to the live match: hide it while replaying so the
    // frost overlay never covers the recorded action.
    const liveZone = G.zone;
    G.zone = null;
    updateWhiteout(worldDt);
    G.zone = liveZone;
    post.render(scene, camera, elapsed);
    replay.afterRender();
    return;
  }

  if (G.session) {
    G.session.tick(worldDt);
    updateLocalPlayer(worldDt, dt);
    updateRemotes(worldDt);
    updateProjectiles(worldDt);
    sendState();
    updateHud(dt);
    world.update(worldDt, camera, G.pos);
  } else {
    menuCamera(dt);
    world.update(dt, camera, camera.position);
  }

  if (G.session && G.phase === 'live') replay.record(worldDt);

  effects.update(worldDt, camera);
  audio.setMuted?.(audio.isMuted());
  updateWhiteout(worldDt);

  post.render(scene, camera, elapsed);
  updateFpsChip();

  // frame-time governor: aim for a steady 60 fps (off in debug so captures
  // keep full quality on software renderers). Only step down -- switching back
  // up reallocated the post buffers every few seconds on phones, which showed
  // up as a regular hitch; quality recovers on the next settings change/reload.
  fpsAccum += dt;
  fpsFrames++;
  if (!DEBUG && fpsAccum > 1.5) {
    const fps = fpsFrames / fpsAccum;
    fpsAccum = 0;
    fpsFrames = 0;
    if (fps < 50 && renderScale > 0.61) applyRenderScale(renderScale - 0.1);
    else if (fps < 43 && renderScale <= 0.61 && !G.lowFx) {
      G.lowFx = true;
      post.setBloom(false);
      world.setLowFx(true);
    }
  }
}

// Start the render loop and the menu scene
G.lastFrame = performance.now();
renderer.setAnimationLoop(() => loop());

// Warm the pointer-lock gesture path and audio on first interaction
window.addEventListener('pointerdown', () => {
  audio.init();
  audio.setVolume(settings.vol);
}, { once: true });

// Keep audio volume in sync
audio.setVolume(settings.vol);

// Update online count from roster changes
setInterval(updateRoomInfo, 1000);

// A deploy that switched maps reloads once with ?ride=1: start the chosen
// solo round right away, after stripping the one-shot flag from the URL.
// A ?join=CODE invite does the same for a friend: wait for the boot gate, then
// connect to the host's room automatically.
const joinCodeParam = String(params.get('join') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
const partyHostCode = params.get('partyHost') === '1' ? normalizeRoomCode(params.get('partyCode')) : '';
const partyJoinCode = normalizeRoomCode(params.get('partyJoin'));
const partyModeParam = MODES[params.get('mode')] ? params.get('mode') : '';
const hasParty = !!(partyHostCode || partyJoinCode);
const autoRide = params.get('ride') === '1' && !G.session && !joinCodeParam && !hasParty;
if (autoRide) {
  const clean = new URL(location.href);
  clean.searchParams.delete('ride');
  history.replaceState(null, '', clean.pathname + clean.search + clean.hash);
}

// ---------------------------------------------------------------------------
// Boot gate: the lobby appears only after fonts, menu art and the first frame
// are ready. A ride reload keeps the same overlay and hands it to startRide.
// ---------------------------------------------------------------------------
const BOOT_IMAGES = ['./assets/menu-sunset.png', './assets/map-arena.jpg', './assets/menu-resort.jpg', './assets/Schneesballwurf im Beanie-Silhouettenstil.png'];
const BOOT_FONTS = [
  '400 24px "Knewave"',
  '500 16px "Barlow Condensed"',
  '400 16px "DM Sans"',
  '400 24px "Anton"',
  '400 24px "Permanent Marker"',
  '600 16px "Barlow Condensed"',
  '700 16px "Barlow Condensed"'
];

function preloadBootImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    img.onload = () => {
      if (img.decode) img.decode().then(finish, finish);
      else finish();
    };
    img.onerror = finish;
    setTimeout(finish, 12000);
    img.src = src;
  });
}

async function runBoot(wasAutoRide) {
  const started = performance.now();
  const total = BOOT_IMAGES.length + 3;
  let done = 0;
  const paint = (label) => setLoading(true, label, Math.min(0.96, done / total));

  setLoading(true, 'PREPARING THE MOUNTAIN', 0.04);
  await Promise.all(BOOT_IMAGES.map(async (src) => {
    await preloadBootImage(src);
    done++;
    paint('PREPARING THE MOUNTAIN');
  }));

  done++;
  paint('PREPARING THE SLOPES…');
  await Promise.race([
    Promise.allSettled(BOOT_FONTS.map((font) => document.fonts?.load(font) || Promise.resolve())),
    wait(6000)
  ]);

  if (document.readyState !== 'complete') {
    await Promise.race([
      new Promise((resolve) => window.addEventListener('load', resolve, { once: true })),
      wait(3000)
    ]);
  }

  done++;
  paint('PREPARING THE SLOPES…');
  await nextFrames(2);

  done++;
  paint('READY');
  setLoading(true, 'READY', 1);
  await wait(Math.max(0, 700 - (performance.now() - started)));

  // With ?ride=1 startRide takes over this overlay right away.
  if (!wasAutoRide) setLoading(false);

  // The music is there the moment the mountain is ready. A browser that has
  // not seen a gesture yet refuses to play, and then wakeRadio takes over on
  // the first click or key press.
  if (!radio.playing) radio.play();
}

runBoot(autoRide || !!joinCodeParam || hasParty).then(() => {
  if (partyHostCode) resumePartyHost(partyHostCode, partyModeParam);
  else if (partyJoinCode) resumePartyJoin(partyJoinCode, partyModeParam);
  else if (joinCodeParam) joinRide(joinCodeParam);
  else if (autoRide) startRide();
});

// Debug / automated test hooks (only with ?debug)
if (DEBUG) {
  window.__sbw = {
    G, camera, world, scene, renderer,
    forceInput: false,
    get session() { return G.session; },
    startHost: () => openParks(),
    startRide: () => startRide(),
    step: (dt = 1 / 60) => loop(dt),
    get replay() { return replay.allowed ? replay : null; },
    get renderScale() { return renderScale; },
    get fps() { return fpsFrames / Math.max(0.001, fpsAccum); },
    get presenceMode() { return presence?.mode || 'none'; },
    get presenceError() { return presence?.lastError || ''; }
  };
  window.__capture = (w = 720, q = 0.72) => {
    const c = document.createElement('canvas');
    const k = w / window.innerWidth;
    c.width = w;
    c.height = Math.round(window.innerHeight * k);
    c.getContext('2d').drawImage(renderer.domElement, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', q);
  };
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    G.keys.clear();
    G.charging = false;
    G.charge = 0;
    G.sprintToggle = false;
    G.sliding = false;
    ui.chargeRing.classList.remove('active');
  }
});
