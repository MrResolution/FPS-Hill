/**
 * Enemy.ts — hostile tactical operator: model, rig, procedural animation and AI.
 *
 * Model
 *   Built once from rounded primitives and merged per (bone, material) into a
 *   shared blueprint, so every enemy reuses the same GPU geometry and draws in
 *   ~35 calls instead of ~80. Each enemy only clones the 5 materials (for its
 *   own hit flash).
 *
 * Rig (enemy faces +Z, its right side is -X)
 *   root ─ hips ─┬─ spine ─ chest ─┬─ head
 *                │                 ├─ rifle (aims at the player)
 *                │                 └─ upperArm ─ forearm ─ hand   (L and R, 2-bone IK onto the rifle)
 *                └─ thigh ─ shin ─ foot                            (L and R)
 *
 * Animation (all procedural)
 *   Speed-matched walk/run with grounded feet and a lower body that turns toward
 *   the movement direction while the torso keeps aiming; low-ready vs shouldered
 *   aim; breathing and idle sway; spring recoil; directional hit flinches; and
 *   three death variants in which the rifle drops to the ground.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CONFIG, MossyHollowMap, MapCollider } from './MapGenerator';

/** Must match Player.eyeHeight. */
export const PLAYER_EYE_HEIGHT = 1.7;
/** Beyond this the valley haze hides the player. */
const ENEMY_SIGHT_RANGE = 60;
const MAG_SIZE = 24;
const RELOAD_TIME = 2.3;

type AIState = 'ADVANCE' | 'ENGAGE' | 'COVER' | 'RELOAD' | 'SEARCH';
export type EnemyRole = 'rifleman' | 'assault' | 'flanker';

/**
 * Squad roles. Riflemen hold mid range, assaulters push close, flankers swing
 * wide around the player before engaging.
 */
const ROLE_PROFILES: Record<
  EnemyRole,
  { preferred: number; minRange: number; engageRange: number; flank: number; damage: number }
> = {
  rifleman: { preferred: 15, minRange: 8, engageRange: 32, flank: 0.3, damage: 7 },
  assault: { preferred: 7, minRange: 3.5, engageRange: 22, flank: 0.45, damage: 7 },
  flanker: { preferred: 11, minRange: 5, engageRange: 28, flank: 1.3, damage: 7 },
};

// Scratch objects (module-level to avoid per-frame allocation)
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vD = new THREE.Vector3();
const _vE = new THREE.Vector3();
const _vSupport = new THREE.Vector3();
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _mA = new THREE.Matrix4();
const _eA = new THREE.Euler();
const _losRaycaster = new THREE.Raycaster();
const _losOrigin = new THREE.Vector3();
const _losDir = new THREE.Vector3();
const _losBlockers: THREE.Object3D[] = [];
const _losHits: THREE.Intersection[] = [];

// ============================================================================
// 1. PROCEDURAL FABRIC TEXTURES (shared)
// ============================================================================
interface OperatorTextures {
  camoTex: THREE.CanvasTexture;
  corduraTex: THREE.CanvasTexture;
  helmetTex: THREE.CanvasTexture;
}

let _operatorTextures: OperatorTextures | null = null;

function getOperatorTextures(): OperatorTextures {
  if (_operatorTextures) return _operatorTextures;
  // 1. Procedural Woodland Multi-Cam Ripstop Fabric Texture (256x256)
  const camoCanvas = document.createElement('canvas');
  camoCanvas.width = 256;
  camoCanvas.height = 256;
  const cCtx = camoCanvas.getContext('2d')!;
  cCtx.fillStyle = '#4c5344';
  cCtx.fillRect(0, 0, 256, 256);

  // Layered organic multi-cam blotches (coyote tan, dark olive, charcoal bark, sage)
  const palette = ['#383f32', '#615946', '#2b2e27', '#736c56', '#3f4a38'];
  let seed = 918273;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 140; i++) {
    cCtx.fillStyle = palette[i % palette.length];
    const cx = nextRand() * 256;
    const cy = nextRand() * 256;
    const rx = 10 + nextRand() * 26;
    const ry = 6 + nextRand() * 16;
    const rot = nextRand() * Math.PI;
    for (const ox of [-256, 0, 256]) {
      for (const oy of [-256, 0, 256]) {
        cCtx.save();
        cCtx.translate(cx + ox, cy + oy);
        cCtx.rotate(rot);
        cCtx.beginPath();
        cCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        cCtx.fill();
        cCtx.restore();
      }
    }
  }
  // Fine ripstop crosshatch micro-grid
  cCtx.strokeStyle = 'rgba(15, 18, 14, 0.16)';
  cCtx.lineWidth = 1;
  for (let g = 0; g < 256; g += 4) {
    cCtx.beginPath();
    cCtx.moveTo(g, 0);
    cCtx.lineTo(g, 256);
    cCtx.moveTo(0, g);
    cCtx.lineTo(256, g);
    cCtx.stroke();
  }
  const camoTex = new THREE.CanvasTexture(camoCanvas);
  camoTex.colorSpace = THREE.SRGBColorSpace;
  camoTex.wrapS = THREE.RepeatWrapping;
  camoTex.wrapT = THREE.RepeatWrapping;
  camoTex.repeat.set(2, 2);

  // 2. Procedural 1000D Cordura Nylon & MOLLE Webbing Texture (256x256)
  const corduraCanvas = document.createElement('canvas');
  corduraCanvas.width = 256;
  corduraCanvas.height = 256;
  const vCtx = corduraCanvas.getContext('2d')!;
  vCtx.fillStyle = '#36332c';
  vCtx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 2) {
    for (let x = 0; x < 256; x += 2) {
      const n = Math.floor((nextRand() - 0.5) * 18);
      vCtx.fillStyle = `rgb(${54 + n}, ${51 + n}, ${44 + n})`;
      vCtx.fillRect(x, y, 2, 2);
    }
  }
  // Horizontal PALS/MOLLE webbing straps & bar-tack stitching
  for (let row = 16; row < 256; row += 32) {
    vCtx.fillStyle = 'rgba(28, 26, 22, 0.55)';
    vCtx.fillRect(0, row, 256, 12);
    vCtx.fillStyle = 'rgba(85, 79, 66, 0.35)';
    vCtx.fillRect(0, row + 1, 256, 2);
    vCtx.fillStyle = 'rgba(18, 16, 13, 0.7)';
    for (let col = 12; col < 256; col += 24) {
      vCtx.fillRect(col, row - 1, 3, 14);
    }
  }
  const corduraTex = new THREE.CanvasTexture(corduraCanvas);
  corduraTex.colorSpace = THREE.SRGBColorSpace;
  corduraTex.wrapS = THREE.RepeatWrapping;
  corduraTex.wrapT = THREE.RepeatWrapping;

  // 3. Ballistic Matte Kevlar / Carbon-Weave Helmet Texture (128x128)
  const helmCanvas = document.createElement('canvas');
  helmCanvas.width = 128;
  helmCanvas.height = 128;
  const hCtx = helmCanvas.getContext('2d')!;
  hCtx.fillStyle = '#2d322b';
  hCtx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 2) {
    for (let x = 0; x < 128; x += 2) {
      const diag = ((x + y) >> 1) & 1;
      const v = diag ? 49 : 41;
      hCtx.fillStyle = `rgb(${v}, ${v + 4}, ${v - 2})`;
      hCtx.fillRect(x, y, 2, 2);
    }
  }
  const helmetTex = new THREE.CanvasTexture(helmCanvas);
  helmetTex.colorSpace = THREE.SRGBColorSpace;
  helmetTex.wrapS = THREE.RepeatWrapping;
  helmetTex.wrapT = THREE.RepeatWrapping;
  helmetTex.repeat.set(3, 3);

    _operatorTextures = { camoTex, corduraTex, helmetTex };
  return _operatorTextures;
}

// ============================================================================
// 2. MATERIALS & COLOURS
// ============================================================================
type MatKind = 'cloth' | 'gear' | 'hard' | 'metal' | 'glow';
const MAT_KINDS: MatKind[] = ['cloth', 'gear', 'hard', 'metal', 'glow'];

let _baseMaterials: Record<MatKind, THREE.MeshStandardMaterial> | null = null;

function getBaseMaterials(): Record<MatKind, THREE.MeshStandardMaterial> {
  if (_baseMaterials) return _baseMaterials;
  const tex = getOperatorTextures();
  _baseMaterials = {
    // Per-part tint comes from vertex colours, multiplied over the fabric maps.
    cloth: new THREE.MeshStandardMaterial({ map: tex.camoTex, vertexColors: true, roughness: 0.88, metalness: 0.03 }),
    gear: new THREE.MeshStandardMaterial({ map: tex.corduraTex, vertexColors: true, roughness: 0.8, metalness: 0.05 }),
    hard: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.56, metalness: 0.16 }),
    metal: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.36, metalness: 0.78 }),
    glow: new THREE.MeshStandardMaterial({
      color: 0x1a0505,
      emissive: 0xd41a10,
      emissiveIntensity: 0.9,
      roughness: 0.2,
      metalness: 0.3,
    }),
  };
  return _baseMaterials;
}

/** Vertex-colour tints (sRGB hex). Cloth/gear tints multiply the fabric textures. */
const COL = {
  bdu: 0xf2f4ec,
  bduShade: 0xc4c9bc,
  vest: 0xd8cfb4,
  pouch: 0xb3a988,
  strap: 0x8d846c,
  helmet: 0xb7b99b,
  balaclava: 0x34363a,
  skin: 0xc0906f,
  glove: 0x4a4236,
  boot: 0x3b342b,
  sole: 0x1e1c19,
  pad: 0x3a3e38,
  polymer: 0x24272b,
  metal: 0x3a4048,
  brass: 0xc7a259,
  white: 0xffffff,
};

// ============================================================================
// 3. SKELETON DIMENSIONS (metres)
// ============================================================================
const HIPS_REST_Y = 0.96;
const HIP_JOINT = { x: 0.1, y: -0.07 };
const THIGH_LEN = 0.4;
const SHIN_LEN = 0.39;
const ANKLE_TO_SOLE = 0.1;
const SPINE_Y = 0.06;
const CHEST_Y = 0.16;
const NECK_Y = 0.4;
const SHOULDER = { x: 0.205, y: 0.3, z: 0 };
const UPPER_ARM_LEN = 0.29;
const FOREARM_LEN = 0.27;

// Rifle-space points (origin = butt end of the stock, +Z toward the muzzle)
const RIFLE_GRIP_WRIST = new THREE.Vector3(0, -0.105, 0.18); // right (trigger) wrist
const RIFLE_FORE_WRIST = new THREE.Vector3(0.028, -0.098, 0.47); // left (support) wrist
const RIFLE_MUZZLE = new THREE.Vector3(0, 0.02, 1.06);
const RIFLE_MAG_WRIST = new THREE.Vector3(0.03, -0.2, 0.34); // support hand on the magazine (reload)

// Rifle carry positions in chest space
const RIFLE_POS_LOW = new THREE.Vector3(-0.1, 0.2, 0.13);
const RIFLE_POS_AIM = new THREE.Vector3(-0.118, 0.33, 0.07);

// Elbow pole hints in chest space (where each elbow should point)
const POLE_R = new THREE.Vector3(-0.55, -0.82, -0.12).normalize();
const POLE_L = new THREE.Vector3(0.45, -0.88, 0.1).normalize();

type BoneName =
  | 'hips'
  | 'spine'
  | 'chest'
  | 'head'
  | 'rifle'
  | 'uArmR'
  | 'fArmR'
  | 'handR'
  | 'uArmL'
  | 'fArmL'
  | 'handL'
  | 'thighR'
  | 'shinR'
  | 'footR'
  | 'thighL'
  | 'shinL'
  | 'footL';

const HEAD_BONES: ReadonlySet<BoneName> = new Set<BoneName>(['head']);

// ============================================================================
// 4. SHARED BLUEPRINT (built once, merged per bone & material)
// ============================================================================
type Blueprint = Map<BoneName, { geometry: THREE.BufferGeometry; mat: MatKind }[]>;
let _blueprint: Blueprint | null = null;

type V3 = [number, number, number];

function buildBlueprint(): Blueprint {
  const buckets = new Map<BoneName, Map<MatKind, THREE.BufferGeometry[]>>();
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const eul = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const col = new THREE.Color();

  const add = (
    bone: BoneName,
    geo: THREE.BufferGeometry,
    mat: MatKind,
    color: number,
    p: V3,
    r: V3 = [0, 0, 0],
    s: V3 = [1, 1, 1]
  ): void => {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    geo.dispose();
    eul.set(r[0], r[1], r[2]);
    q.setFromEuler(eul);
    m4.compose(pos.set(p[0], p[1], p[2]), q, scl.set(s[0], s[1], s[2]));
    g.applyMatrix4(m4);

    const n = g.getAttribute('position').count;
    if (!g.getAttribute('uv')) {
      g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
    }
    col.setHex(color); // converted to linear by three's colour management
    const colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;
    }
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    for (const name of Object.keys(g.attributes)) {
      if (name !== 'position' && name !== 'normal' && name !== 'uv' && name !== 'color') {
        g.deleteAttribute(name);
      }
    }
    g.clearGroups();

    let byMat = buckets.get(bone);
    if (!byMat) {
      byMat = new Map();
      buckets.set(bone, byMat);
    }
    let list = byMat.get(mat);
    if (!list) {
      list = [];
      byMat.set(mat, list);
    }
    list.push(g);
  };

  // Triangle budget matters (up to ~40 enemies on screen): rounded boxes use one
  // bevel segment (108 tris), and tiny parts are plain boxes (12 tris).
  const rbox = (w: number, h: number, d: number, r = 0.02): THREE.BufferGeometry => {
    const minDim = Math.min(w, h, d);
    if (minDim < 0.05 || r < 0.02) return new THREE.BoxGeometry(w, h, d);
    return new RoundedBoxGeometry(w, h, d, 1, Math.min(r, minDim * 0.49));
  };
  const cap = (r: number, len: number, seg = 8): THREE.BufferGeometry =>
    new THREE.CapsuleGeometry(r, len, 2, seg);
  const cyl = (rt: number, rb: number, h: number, seg = 10): THREE.BufferGeometry =>
    new THREE.CylinderGeometry(rt, rb, h, seg);
  const sph = (r: number, ws = 10, hs = 8): THREE.BufferGeometry => new THREE.SphereGeometry(r, ws, hs);
  const HALF_PI = Math.PI * 0.5;

  // ---- HIPS: pelvis, battle belt, pouches -------------------------------------------
  add('hips', rbox(0.32, 0.2, 0.22, 0.08), 'cloth', COL.bdu, [0, -0.03, 0]);
  add('hips', rbox(0.355, 0.075, 0.25, 0.03), 'gear', COL.strap, [0, 0.055, 0]);
  add('hips', rbox(0.07, 0.052, 0.02, 0.008), 'metal', COL.brass, [0, 0.055, 0.127]);
  for (const sx of [-1, 1]) {
    add('hips', rbox(0.07, 0.11, 0.095, 0.02), 'gear', COL.pouch, [sx * 0.19, 0.02, 0.025]);
  }
  add('hips', rbox(0.13, 0.12, 0.075, 0.025), 'gear', COL.pouch, [0.055, 0.01, -0.14]);
  add('hips', rbox(0.11, 0.1, 0.07, 0.025), 'gear', COL.vest, [-0.075, 0.02, -0.14]);

  // ---- LEGS ----------------------------------------------------------------------
  for (const side of ['R', 'L'] as const) {
    const sx = side === 'R' ? -1 : 1;
    const thigh: BoneName = side === 'R' ? 'thighR' : 'thighL';
    const shin: BoneName = side === 'R' ? 'shinR' : 'shinL';
    const foot: BoneName = side === 'R' ? 'footR' : 'footL';

    add(thigh, cap(0.082, 0.24), 'cloth', COL.bdu, [0, -0.19, 0], [0, 0, 0], [1.04, 1, 1.1]);
    add(thigh, rbox(0.03, 0.15, 0.11, 0.012), 'cloth', COL.bduShade, [sx * 0.082, -0.22, 0.01]);
    if (side === 'R') {
      // Drop-leg holster with sidearm
      add(thigh, rbox(0.05, 0.17, 0.1, 0.018), 'hard', COL.pad, [-0.095, -0.17, 0.0]);
      add(thigh, rbox(0.032, 0.075, 0.045, 0.01), 'hard', COL.polymer, [-0.1, -0.075, -0.012], [0.25, 0, 0]);
      add(thigh, rbox(0.17, 0.025, 0.17, 0.01), 'gear', COL.strap, [-0.01, -0.24, 0], [0, 0, 0], [1, 1, 1]);
    }

    add(shin, rbox(0.11, 0.12, 0.06, 0.026), 'hard', COL.pad, [0, -0.01, 0.068]);
    add(shin, cap(0.066, 0.22), 'cloth', COL.bdu, [0, -0.19, -0.005]);
    add(shin, cyl(0.07, 0.075, 0.13), 'hard', COL.boot, [0, -0.34, 0]);

    add(foot, rbox(0.11, 0.1, 0.27, 0.036), 'hard', COL.boot, [0, -0.035, 0.045]);
    add(foot, rbox(0.118, 0.03, 0.28, 0.01), 'hard', COL.sole, [0, -0.085, 0.045]);
  }

  // ---- SPINE (abdomen) -----------------------------------------------------------
  add('spine', rbox(0.31, 0.2, 0.21, 0.085), 'cloth', COL.bdu, [0, 0.08, 0]);

  // ---- CHEST: torso, plate carrier, pouches, radio, pack ------------------------------
  add('chest', rbox(0.38, 0.38, 0.235, 0.09), 'cloth', COL.bdu, [0, 0.18, 0]);
  add('chest', rbox(0.32, 0.32, 0.06, 0.026), 'gear', COL.vest, [0, 0.2, 0.135], [-0.04, 0, 0]);
  add('chest', rbox(0.32, 0.34, 0.06, 0.026), 'gear', COL.vest, [0, 0.21, -0.135], [0.03, 0, 0]);
  add('chest', rbox(0.4, 0.13, 0.27, 0.05), 'gear', COL.vest, [0, 0.045, 0]);
  for (const sx of [-1, 1]) {
    add('chest', rbox(0.08, 0.035, 0.28, 0.014), 'gear', COL.strap, [sx * 0.12, 0.37, 0]);
    // Rounded shoulder caps hide the arm joints
    add('chest', sph(0.074), 'cloth', COL.bdu, [sx * SHOULDER.x, SHOULDER.y, SHOULDER.z]);
  }
  for (let m = -1; m <= 1; m++) {
    add('chest', rbox(0.085, 0.15, 0.06, 0.016), 'gear', COL.pouch, [m * 0.095, 0.12, 0.182]);
    add('chest', rbox(0.064, 0.04, 0.035, 0.008), 'hard', COL.polymer, [m * 0.095, 0.205, 0.182]);
  }
  add('chest', rbox(0.17, 0.075, 0.022, 0.008), 'gear', COL.pouch, [0, 0.3, 0.168]);
  add('chest', rbox(0.05, 0.026, 0.012, 0.004), 'glow', COL.white, [0.04, 0.305, 0.181]);
  add('chest', rbox(0.06, 0.13, 0.045, 0.012), 'hard', COL.polymer, [0.135, 0.31, 0.16]);
  add('chest', cyl(0.005, 0.006, 0.3, 5), 'hard', COL.polymer, [0.152, 0.5, 0.15], [0, 0, -0.08]);
  add('chest', rbox(0.27, 0.33, 0.13, 0.045), 'gear', COL.pouch, [0, 0.21, -0.225]);
  add('chest', rbox(0.22, 0.13, 0.05, 0.02), 'gear', COL.vest, [0, 0.12, -0.3]);
  add('chest', cyl(0.085, 0.1, 0.06, 10), 'cloth', COL.bduShade, [0, 0.39, 0]);

  // ---- HEAD (all head-bone parts count as headshots) --------------------------------
  add('head', cyl(0.058, 0.068, 0.1), 'hard', COL.balaclava, [0, 0.04, 0]);
  add('head', sph(0.112, 14, 10), 'hard', COL.balaclava, [0, 0.15, 0.01], [0, 0, 0], [0.93, 1.08, 1.02]);
  add('head', rbox(0.15, 0.045, 0.07, 0.016), 'hard', COL.skin, [0, 0.165, 0.083]);
  add('head', rbox(0.192, 0.07, 0.08, 0.024), 'hard', COL.pad, [0, 0.168, 0.09]);
  add('head', rbox(0.15, 0.022, 0.012, 0.004), 'glow', COL.white, [0, 0.17, 0.13]);
  add(
    'head',
    new THREE.SphereGeometry(0.138, 16, 7, 0, Math.PI * 2, 0, Math.PI * 0.55),
    'gear',
    COL.helmet,
    [0, 0.168, -0.008],
    [-0.15, 0, 0],
    [1, 1.02, 1.08]
  );
  for (const sx of [-1, 1]) {
    add('head', rbox(0.02, 0.026, 0.12, 0.008), 'hard', COL.polymer, [sx * 0.134, 0.2, 0.0]);
    add('head', cyl(0.045, 0.045, 0.035, 10), 'hard', COL.pad, [sx * 0.127, 0.15, -0.005], [0, 0, HALF_PI]);
    // Stowed NVG tubes
    add('head', cyl(0.018, 0.02, 0.07, 10), 'hard', COL.polymer, [sx * 0.032, 0.258, 0.168], [Math.PI * 0.38, 0, 0]);
    add('head', cyl(0.011, 0.011, 0.006, 8), 'glow', COL.white, [sx * 0.032, 0.247, 0.2], [Math.PI * 0.38, 0, 0]);
  }
  add('head', rbox(0.045, 0.05, 0.04, 0.01), 'hard', COL.polymer, [0, 0.255, 0.135]);
  add('head', rbox(0.11, 0.02, 0.03, 0.008), 'hard', COL.polymer, [0, 0.26, 0.165]);

  // ---- ARMS ----------------------------------------------------------------------
  for (const side of ['R', 'L'] as const) {
    const uArm: BoneName = side === 'R' ? 'uArmR' : 'uArmL';
    const fArm: BoneName = side === 'R' ? 'fArmR' : 'fArmL';
    const hand: BoneName = side === 'R' ? 'handR' : 'handL';
    const sx = side === 'R' ? -1 : 1;

    add(uArm, cap(0.064, 0.17), 'cloth', COL.bdu, [0, -0.14, 0]);
    // The IK keeps each forearm bending toward +Z, so the elbow tip is on -Z.
    add(uArm, rbox(0.078, 0.085, 0.05, 0.02), 'hard', COL.pad, [0, -UPPER_ARM_LEN, -0.052]);
    add(fArm, cap(0.055, 0.17), 'cloth', COL.bdu, [0, -0.13, 0]);
    add(fArm, cyl(0.058, 0.058, 0.045, 12), 'hard', COL.glove, [0, -0.245, 0]);

    // Hands live in rifle orientation; geometry is offset from the wrist to the grip.
    if (side === 'R') {
      add(hand, rbox(0.072, 0.095, 0.085, 0.026), 'hard', COL.glove, [sx * 0.012, 0.035, 0.06], [-0.3, 0, 0]);
      add(hand, rbox(0.028, 0.028, 0.06, 0.012), 'hard', COL.glove, [sx * -0.03, 0.075, 0.075]);
    } else {
      add(hand, rbox(0.085, 0.07, 0.095, 0.026), 'hard', COL.glove, [-0.018, 0.03, 0.03]);
      add(hand, rbox(0.026, 0.026, 0.065, 0.012), 'hard', COL.glove, [-0.05, 0.06, 0.05]);
    }
  }

  // ---- RIFLE (origin at the butt, +Z toward the muzzle) --------------------------------
  add('rifle', rbox(0.045, 0.12, 0.03, 0.01), 'hard', COL.polymer, [0, -0.02, 0.015]);
  add('rifle', rbox(0.042, 0.1, 0.17, 0.02), 'hard', COL.polymer, [0, -0.01, 0.1]);
  add('rifle', cyl(0.016, 0.016, 0.1, 10), 'metal', COL.metal, [0, 0.02, 0.2], [HALF_PI, 0, 0]);
  add('rifle', rbox(0.052, 0.085, 0.24, 0.012), 'metal', COL.metal, [0, 0.015, 0.33]);
  add('rifle', rbox(0.034, 0.16, 0.065, 0.01), 'hard', COL.polymer, [0, -0.1, 0.38], [0.22, 0, 0]);
  add('rifle', rbox(0.034, 0.095, 0.045, 0.01), 'hard', COL.polymer, [0, -0.065, 0.25], [-0.32, 0, 0]);
  add('rifle', rbox(0.058, 0.062, 0.3, 0.015), 'metal', COL.metal, [0, 0.018, 0.6]);
  add('rifle', cyl(0.015, 0.017, 0.085, 8), 'hard', COL.polymer, [0, -0.045, 0.5]);
  add('rifle', rbox(0.044, 0.055, 0.085, 0.01), 'hard', COL.polymer, [0, 0.088, 0.34]);
  add('rifle', rbox(0.03, 0.03, 0.006, 0.003), 'glow', COL.white, [0, 0.094, 0.384]);
  add('rifle', rbox(0.04, 0.026, 0.07, 0.008), 'gear', COL.pouch, [0.035, 0.02, 0.66]);
  add('rifle', cyl(0.011, 0.011, 0.08, 8), 'metal', COL.metal, [0, 0.02, 0.79], [HALF_PI, 0, 0]);
  add('rifle', cyl(0.021, 0.021, 0.2, 12), 'hard', COL.polymer, [0, 0.02, 0.92], [HALF_PI, 0, 0]);

  // ---- MERGE ----------------------------------------------------------------------
  const blueprint: Blueprint = new Map();
  for (const [bone, byMat] of buckets) {
    const entries: { geometry: THREE.BufferGeometry; mat: MatKind }[] = [];
    for (const kind of MAT_KINDS) {
      const list = byMat.get(kind);
      if (!list || list.length === 0) continue;
      const merged = mergeGeometries(list, false);
      for (const g of list) g.dispose();
      if (!merged) continue;
      merged.computeBoundingSphere();
      merged.computeBoundingBox();
      entries.push({ geometry: merged, mat: kind });
    }
    blueprint.set(bone, entries);
  }
  return blueprint;
}

function getBlueprint(): Blueprint {
  if (!_blueprint) _blueprint = buildBlueprint();
  return _blueprint;
}

// ============================================================================
// 5. SMALL MATH HELPERS
// ============================================================================
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, t: number): number => {
  const x = clamp01((t - a) / (b - a));
  return x * x * (3 - 2 * x);
};
const easeInQuad = (t: number): number => t * t;
const wrapAngle = (a: number): number => {
  a = (a + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
};
const dampAngle = (from: number, to: number, lambda: number, dt: number): number =>
  from + wrapAngle(to - from) * (1 - Math.exp(-lambda * dt));
const damp = THREE.MathUtils.damp;

/** Critically-damped-ish spring state. */
class Spring {
  value = 0;
  velocity = 0;
  constructor(private stiffness: number, private damping: number) {}
  step(dt: number): void {
    const acc = -this.stiffness * this.value - this.damping * this.velocity;
    this.velocity += acc * dt;
    this.value += this.velocity * dt;
  }
  kick(impulse: number): void {
    this.velocity += impulse;
  }
  reset(): void {
    this.value = 0;
    this.velocity = 0;
  }
}

type DeathVariant = 'back' | 'forward' | 'side';

// ============================================================================
// 6. ENEMY
// ============================================================================
export class Enemy {
  public readonly group = new THREE.Group();
  public hp = 100;
  public readonly maxHp = 100;
  public speed = 4.6;
  public state: 'CHASING' | 'DYING' | 'DEAD' = 'CHASING';
  public hitFlashTimer = 0;
  public deathTimer = 0;
  public attackCooldown = 0;
  public readonly radius = 0.52;

  private readonly scene: THREE.Scene;

  // Bones
  private readonly hips = new THREE.Group();
  private readonly spine = new THREE.Group();
  private readonly chest = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly rifle = new THREE.Group();
  private readonly uArmR = new THREE.Group();
  private readonly fArmR = new THREE.Group();
  private readonly handR = new THREE.Group();
  private readonly uArmL = new THREE.Group();
  private readonly fArmL = new THREE.Group();
  private readonly handL = new THREE.Group();
  private readonly thighR = new THREE.Group();
  private readonly shinR = new THREE.Group();
  private readonly footR = new THREE.Group();
  private readonly thighL = new THREE.Group();
  private readonly shinL = new THREE.Group();
  private readonly footL = new THREE.Group();

  private readonly muzzleFlashMesh: THREE.Mesh;
  private muzzleFlashTimer = 0;

  // Per-enemy material clones (for the hit flash)
  private readonly materials: Record<MatKind, THREE.MeshStandardMaterial>;
  private readonly matOriginals: { mat: THREE.MeshStandardMaterial; color: number; emissive: number; intensity: number }[] = [];

  // ---- Squad-wide fire discipline ----
  /** How many enemies may be firing a burst at the same moment (raised with waves). */
  public static maxConcurrentShooters = 2;
  private static activeShooters = 0;
  /** Call when a match resets (all enemies removed). */
  public static resetSquad(): void {
    Enemy.activeShooters = 0;
  }

  // AI
  public readonly role: EnemyRole;
  /** 0..1: reaction time, accuracy and fire rate. */
  public readonly skill: number;
  private aiState: AIState = 'ADVANCE';
  private stateTime = 0;
  private firstUpdate = true;
  private advanceAngle = 0;
  private readonly flankSign = Math.random() < 0.5 ? -1 : 1;
  private losTimer = Math.random() * 0.2;
  private hasLOS = false;
  private timeSinceSeen = 99;
  private lastSeenX = 0;
  private lastSeenZ = 0;
  private aimTime = 0;
  private suppression = 0;
  private wantsCover = false;
  private coverCooldown = 0;
  private hasCoverGoal = false;
  private coverX = 0;
  private coverZ = 0;
  private coverArrived = false;
  private coverTimer = 0;
  private reloadTimer = 0;
  private mag = MAG_SIZE;
  private burstLeft = 0;
  private shotTimer = 0;
  private burstCooldown = 0.5 + Math.random();
  private holdsFireToken = false;
  private strafeTimer = 0;
  private strafeDir = 1;
  private moveX = 0;
  private moveZ = 0;
  private moveSpeedMul = 0;
  private goalDist = 99;
  private playerSpeed = 0;
  private prevPlayerX = 0;
  private prevPlayerZ = 0;
  private hasPrevPlayer = false;
  // Animation inputs set by the AI
  private aimWanted = false;
  private crouchTarget = 0;
  private crouchAmt = 0;
  private reloadProgress = 0;

  private pathTimer = Math.random() * 0.4;
  private stuckWindow = 0;
  private stuckRefX = 0;
  private stuckRefZ = 0;
  private escapeTimer = 0;
  private stuckTimer = 0;
  private waypointX = 0;
  private waypointZ = 0;
  private staggerTimer = 0;

  // Animation state
  private time = Math.random() * 10;
  private yaw = 0;
  private hipYaw = 0;
  private velX = 0;
  private velZ = 0;
  private gaitPhase = Math.random() * Math.PI * 2;
  private moveAmt = 0;
  private runAmt = 0;
  private aimBlend = 0.3;
  private aimPitch = 0;
  private readonly recoil = new Spring(220, 20);
  private readonly hitPitch = new Spring(140, 13);
  private readonly hitYaw = new Spring(140, 13);
  private readonly hitHead = new Spring(160, 12);

  // Death
  private deathVariant: DeathVariant = 'back';
  private deathSide = 1;
  private rifleDetached = false;
  private readonly rifleVel = new THREE.Vector3();
  private readonly rifleSpin = new THREE.Vector3();
  private deathGroundY = 0;
  /** Joints checked against the ground while falling. */
  private readonly deathContactBones: THREE.Object3D[] = [
    this.head,
    this.chest,
    this.hips,
    this.shinL,
    this.shinR,
    this.footL,
    this.footR,
  ];

  constructor(
    scene: THREE.Scene,
    spawnPos: THREE.Vector3,
    speed: number,
    isSoftwareGl: boolean,
    role: EnemyRole = 'rifleman',
    skill = 0.5
  ) {
    this.scene = scene;
    this.speed = speed;
    this.role = role;
    this.skill = THREE.MathUtils.clamp(skill, 0, 1);
    this.lastSeenX = spawnPos.x;
    this.lastSeenZ = spawnPos.z;
    this.group.position.copy(spawnPos);
    this.waypointX = spawnPos.x;
    this.waypointZ = spawnPos.z;
    this.yaw = Math.random() * Math.PI * 2;
    // Yaw first, then pitch/roll, so death falls happen in the enemy's own frame.
    this.group.rotation.order = 'YXZ';
    this.group.rotation.y = this.yaw;

    // ---- Materials (cloned so the hit flash only affects this enemy) ----
    const base = getBaseMaterials();
    this.materials = {} as Record<MatKind, THREE.MeshStandardMaterial>;
    for (const kind of MAT_KINDS) {
      const m = base[kind].clone();
      this.materials[kind] = m;
      this.matOriginals.push({
        mat: m,
        color: m.color.getHex(),
        emissive: m.emissive.getHex(),
        intensity: m.emissiveIntensity,
      });
    }

    // ---- Skeleton ----
    this.group.add(this.hips);
    this.hips.position.set(0, HIPS_REST_Y, 0);
    this.hips.add(this.spine);
    this.spine.position.set(0, SPINE_Y, 0);
    this.spine.add(this.chest);
    this.chest.position.set(0, CHEST_Y, 0);
    this.chest.add(this.head);
    this.head.position.set(0, NECK_Y, 0);
    this.chest.add(this.rifle);
    this.rifle.position.copy(RIFLE_POS_LOW);

    const arm = (u: THREE.Group, f: THREE.Group, h: THREE.Group, sx: number): void => {
      this.chest.add(u);
      u.position.set(sx * SHOULDER.x, SHOULDER.y, SHOULDER.z);
      u.add(f);
      f.position.set(0, -UPPER_ARM_LEN, 0);
      f.add(h);
      h.position.set(0, -FOREARM_LEN, 0);
    };
    arm(this.uArmR, this.fArmR, this.handR, -1);
    arm(this.uArmL, this.fArmL, this.handL, 1);

    const leg = (t: THREE.Group, s: THREE.Group, f: THREE.Group, sx: number): void => {
      this.hips.add(t);
      t.position.set(sx * HIP_JOINT.x, HIP_JOINT.y, 0);
      t.add(s);
      s.position.set(0, -THIGH_LEN, 0);
      s.add(f);
      f.position.set(0, -SHIN_LEN, 0);
    };
    leg(this.thighR, this.shinR, this.footR, -1);
    leg(this.thighL, this.shinL, this.footL, 1);

    // ---- Meshes from the shared blueprint ----
    const bones: Record<BoneName, THREE.Group> = {
      hips: this.hips,
      spine: this.spine,
      chest: this.chest,
      head: this.head,
      rifle: this.rifle,
      uArmR: this.uArmR,
      fArmR: this.fArmR,
      handR: this.handR,
      uArmL: this.uArmL,
      fArmL: this.fArmL,
      handL: this.handL,
      thighR: this.thighR,
      shinR: this.shinR,
      footR: this.footR,
      thighL: this.thighL,
      shinL: this.shinL,
      footL: this.footL,
    };
    const castShadow = !isSoftwareGl;
    for (const [bone, entries] of getBlueprint()) {
      for (const entry of entries) {
        const mesh = new THREE.Mesh(entry.geometry, this.materials[entry.mat]);
        mesh.castShadow = castShadow && entry.mat !== 'glow';
        mesh.receiveShadow = castShadow;
        mesh.userData = { enemy: this, isHead: HEAD_BONES.has(bone) };
        bones[bone].add(mesh);
      }
    }

    // ---- Muzzle flash ----
    const flashMat = new THREE.MeshBasicMaterial({ color: 0xffb703, transparent: true, opacity: 0.92 });
    this.muzzleFlashMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.09, 0), flashMat);
    this.muzzleFlashMesh.scale.set(0.85, 0.85, 2.2);
    this.muzzleFlashMesh.position.copy(RIFLE_MUZZLE);
    this.muzzleFlashMesh.visible = false;
    // Raycasting ignores `visible`, so the hidden flash would otherwise soak up
    // shots aimed at the barrel tip and count them as environment hits.
    this.muzzleFlashMesh.raycast = () => {};
    this.rifle.add(this.muzzleFlashMesh);

    this.animateAlive(0, 20, 0, false);
    scene.add(this.group);
  }

  // --------------------------------------------------------------------------
  // DAMAGE
  // --------------------------------------------------------------------------
  /**
   * @param fromPos where the shot came from (drives the flinch and death direction)
   * @param isHead headshot: adds a head snap
   */
  public takeDamage(amount: number, fromPos?: THREE.Vector3, isHead = false): boolean {
    if (this.state !== 'CHASING') return false;
    this.hp -= amount;
    this.hitFlashTimer = 0.12;
    this.setFlashColor(true);

    // Direction the bullet travels, in the enemy's local frame (+Z forward, +X left).
    let localFwd = -1;
    let localSide = 0;
    if (fromPos) {
      _vA.subVectors(this.group.position, fromPos);
      _vA.y = 0;
      if (_vA.lengthSq() > 1e-6) {
        _vA.normalize();
        const s = Math.sin(this.yaw);
        const c = Math.cos(this.yaw);
        localFwd = _vA.x * s + _vA.z * c;
        localSide = _vA.x * c - _vA.z * s;
      }
    }

    // Flinch: pushed along the bullet direction, twisted by side hits.
    this.hitPitch.kick(localFwd * (isHead ? 6.5 : 9));
    this.hitYaw.kick(-localSide * 9);
    if (isHead) this.hitHead.kick(localFwd * 14 + 3);
    this.staggerTimer = 0.22;

    // Getting shot: spot the shooter, get rattled, and (when hurt) look for cover.
    if (fromPos) {
      this.lastSeenX = fromPos.x;
      this.lastSeenZ = fromPos.z;
      this.timeSinceSeen = Math.min(this.timeSinceSeen, 0.5);
    }
    this.suppression = Math.min(2.5, this.suppression + 0.5);
    if (this.hp < 55 && Math.random() < 0.7) this.wantsCover = true;

    if (this.hp <= 0) {
      this.hp = 0;
      this.state = 'DYING';
      this.deathTimer = 0;
      this.muzzleFlashMesh.visible = false;
      this.deathGroundY = this.group.position.y;
      // Shot from behind → fall forward; strong side hit or headshot → spin to the side.
      const r = Math.random();
      if (localFwd > 0.4 && r < 0.75) this.deathVariant = 'forward';
      else if (Math.abs(localSide) > 0.55 || (isHead && r < 0.5)) this.deathVariant = 'side';
      else this.deathVariant = r < 0.18 ? 'forward' : 'back';
      this.deathSide = localSide >= 0 ? 1 : -1;
      return true;
    }
    return false;
  }

  private setFlashColor(flashing: boolean): void {
    for (const o of this.matOriginals) {
      if (flashing) {
        o.mat.color.setHex(0xff3030);
        o.mat.emissive.setHex(0x990000);
        o.mat.emissiveIntensity = 0.85;
      } else {
        o.mat.color.setHex(o.color);
        o.mat.emissive.setHex(o.emissive);
        o.mat.emissiveIntensity = o.intensity;
      }
    }
  }

  // --------------------------------------------------------------------------
  // UPDATE (AI + animation)
  // --------------------------------------------------------------------------
  /**
   * @param onAttackPlayer called for each enemy bullet that hits the player
   * @param onShotFired called for every enemy bullet (tracer + sound): muzzle → end point
   */
  public update(
    dt: number,
    playerPos: THREE.Vector3,
    map: MossyHollowMap,
    otherEnemies: Enemy[],
    onAttackPlayer: (damage: number, enemyPos: THREE.Vector3, role?: EnemyRole) => void,
    onShotFired?: (from: THREE.Vector3, to: THREE.Vector3, hit: boolean) => void
  ): void {
    this.time += dt;

    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer -= dt;
      if (this.hitFlashTimer <= 0) this.setFlashColor(false);
    }
    if (this.muzzleFlashTimer > 0) {
      this.muzzleFlashTimer -= dt;
      this.muzzleFlashMesh.rotation.z += dt * 28;
      if (this.muzzleFlashTimer <= 0) this.muzzleFlashMesh.visible = false;
    }
    this.recoil.step(dt);
    this.hitPitch.step(dt);
    this.hitYaw.step(dt);
    this.hitHead.step(dt);
    if (this.staggerTimer > 0) this.staggerTimer -= dt;

    if (this.state === 'DYING') {
      this.releaseFireToken();
      this.animateDeath(dt);
      return;
    }
    if (this.state === 'DEAD') return;

    const px = playerPos.x;
    const pz = playerPos.z;
    const dxToPlayer = px - this.group.position.x;
    const dzToPlayer = pz - this.group.position.z;
    const distToPlayer = Math.hypot(dxToPlayer, dzToPlayer);

    // Player ground speed (moving targets are harder to hit)
    if (this.hasPrevPlayer && dt > 0) {
      const ps = Math.hypot(px - this.prevPlayerX, pz - this.prevPlayerZ) / dt;
      this.playerSpeed = damp(this.playerSpeed, Math.min(ps, 12), 6, dt);
    }
    this.prevPlayerX = px;
    this.prevPlayerZ = pz;
    this.hasPrevPlayer = true;
    if (this.firstUpdate) {
      this.firstUpdate = false;
      this.enter('ADVANCE');
    }

    // ---- Perception: line of sight is re-checked ~5x per second ----
    this.losTimer -= dt;
    if (this.losTimer <= 0) {
      this.losTimer = 0.17 + Math.random() * 0.08;
      this.hasLOS = distToPlayer < ENEMY_SIGHT_RANGE && this.hasLineOfSightTo(playerPos, map);
    }
    if (this.hasLOS) {
      this.timeSinceSeen = 0;
      this.lastSeenX = px;
      this.lastSeenZ = pz;
      this.aimTime += dt;
    } else {
      this.timeSinceSeen += dt;
      this.aimTime = Math.max(0, this.aimTime - dt * 2);
    }
    this.suppression = Math.max(0, this.suppression - dt * 0.45);
    if (this.coverCooldown > 0) this.coverCooldown -= dt;
    this.stateTime += dt;

    // ---- Decide where to go ----
    this.think(dt, distToPlayer, playerPos, map);

    // ---- Move ----
    const prevX = this.group.position.x;
    const prevZ = this.group.position.z;
    let isSprinting = false;
    if (this.moveSpeedMul > 0.01 && (this.moveX !== 0 || this.moveZ !== 0)) {
      isSprinting = this.aiState === 'ADVANCE' && distToPlayer > 28 && !this.hasLOS;
      const staggerMul = this.staggerTimer > 0 ? 0.45 : 1;
      const speed = this.speed * this.moveSpeedMul * (isSprinting ? 1.3 : 1) * staggerMul;
      this.moveAlong(dt, speed, map, otherEnemies);
    } else {
      this.stuckTimer = 0;
    }

    // ---- Shoot ----
    this.updateFiring(dt, distToPlayer, playerPos, onAttackPlayer, onShotFired);

    // ---- Face: the player when they are (or were just) in sight, else the way we walk ----
    const tracking = this.hasLOS || this.timeSinceSeen < 2.5 || this.aiState === 'COVER' || this.aiState === 'RELOAD';
    let targetYaw = this.yaw;
    if (tracking) {
      targetYaw = Math.atan2(this.lastSeenX - this.group.position.x, this.lastSeenZ - this.group.position.z);
    } else if (Math.hypot(this.velX, this.velZ) > 0.5) {
      targetYaw = Math.atan2(this.velX, this.velZ);
    }
    this.yaw = dampAngle(this.yaw, targetYaw, tracking ? 8 : 5, dt);
    this.group.rotation.y = this.yaw;

    // Measured velocity drives the gait, so animation always matches real movement.
    if (dt > 0) {
      const vx = (this.group.position.x - prevX) / dt;
      const vz = (this.group.position.z - prevZ) / dt;
      this.velX = damp(this.velX, vx, 12, dt);
      this.velZ = damp(this.velZ, vz, 12, dt);
    }

    // Animation inputs
    const prof = ROLE_PROFILES[this.role];
    this.aimWanted = (this.hasLOS && distToPlayer < prof.engageRange * 1.1) || this.burstLeft > 0;
    const hiding = this.aiState === 'COVER' && this.coverArrived && this.burstLeft === 0;
    const reloadingInCover = this.aiState === 'RELOAD' && this.coverArrived;
    this.crouchTarget = hiding || reloadingInCover ? 1 : 0;
    this.reloadProgress = this.aiState === 'RELOAD' ? 1 - this.reloadTimer / RELOAD_TIME : 0;

    const dyToPlayer = playerPos.y - (this.group.position.y + 1.45);
    const pitchToPlayer = THREE.MathUtils.clamp(Math.atan2(dyToPlayer, Math.max(1.0, distToPlayer)), -0.7, 0.7);
    this.animateAlive(dt, distToPlayer, pitchToPlayer, isSprinting);
  }

  /** A player bullet passed close by: raises suppression (drives cover-seeking). */
  public notifyNearMiss(): void {
    if (this.state !== 'CHASING') return;
    this.suppression = Math.min(2.5, this.suppression + 0.4);
    // Being shot at reveals roughly where the shooter is
    this.aimTime = Math.max(this.aimTime, 0.15);
  }

  // --------------------------------------------------------------------------
  // DECISIONS
  // --------------------------------------------------------------------------
  private enter(state: AIState): void {
    this.aiState = state;
    this.stateTime = 0;
    if (state === 'ADVANCE') {
      // Pick the angle around the player to approach from. Flankers swing wide.
      const fromPlayer = Math.atan2(this.group.position.x - this.prevPlayerX, this.group.position.z - this.prevPlayerZ);
      const prof = ROLE_PROFILES[this.role];
      this.advanceAngle = fromPlayer + this.flankSign * prof.flank * (0.75 + Math.random() * 0.5);
      this.pathTimer = 0;
    } else if (state === 'COVER') {
      this.coverArrived = false;
      this.coverTimer = 1.6 + Math.random() * 1.8;
    } else if (state === 'RELOAD') {
      this.reloadTimer = RELOAD_TIME;
      this.coverArrived = false;
      this.releaseFireToken();
      this.burstLeft = 0;
    } else if (state === 'ENGAGE') {
      this.strafeTimer = 0;
    }
  }

  private think(dt: number, dist: number, playerPos: THREE.Vector3, map: MossyHollowMap): void {
    const prof = ROLE_PROFILES[this.role];
    this.moveX = 0;
    this.moveZ = 0;
    this.moveSpeedMul = 0;

    if (this.aiState !== 'RELOAD' && this.mag <= 0) {
      this.enter('RELOAD');
      if (this.coverCooldown <= 0) this.hasCoverGoal = this.findCover(map, playerPos);
    }

    switch (this.aiState) {
      case 'ADVANCE': {
        const gx = THREE.MathUtils.clamp(playerPos.x + Math.sin(this.advanceAngle) * prof.preferred, -110, 110);
        const gz = THREE.MathUtils.clamp(playerPos.z + Math.cos(this.advanceAngle) * prof.preferred, -110, 110);
        this.steerTowards(gx, gz, dt, map, 1.0);

        const angleNow = Math.atan2(this.group.position.x - playerPos.x, this.group.position.z - playerPos.z);
        const flankDone = Math.abs(wrapAngle(angleNow - this.advanceAngle)) < 0.4 || this.stateTime > 9;
        if (this.hasLOS && dist <= prof.engageRange && (flankDone || dist < prof.preferred)) {
          this.enter('ENGAGE');
        } else if (!this.hasLOS && this.timeSinceSeen > 6 && this.stateTime > 4) {
          this.enter('SEARCH');
        }
        break;
      }

      case 'ENGAGE': {
        if (!this.hasLOS && this.timeSinceSeen > 1.4) {
          this.enter('ADVANCE');
          break;
        }
        if (dist > prof.engageRange * 1.2) {
          this.enter('ADVANCE');
          break;
        }
        const wantsCover = this.suppression > 1.0 || this.wantsCover;
        if (wantsCover && this.coverCooldown <= 0 && this.burstLeft === 0) {
          this.wantsCover = false;
          this.coverCooldown = 2.5;
          if (this.findCover(map, playerPos)) {
            this.hasCoverGoal = true;
            this.enter('COVER');
            break;
          }
        }
        // Keep the preferred distance; otherwise strafe side to side while shooting.
        const ax = this.group.position.x - playerPos.x;
        const az = this.group.position.z - playerPos.z;
        const len = Math.max(0.001, Math.hypot(ax, az));
        const awayX = ax / len;
        const awayZ = az / len;
        if (dist < prof.minRange) {
          this.moveX = awayX;
          this.moveZ = awayZ;
          this.moveSpeedMul = 0.6;
        } else if (dist > prof.preferred * 1.35) {
          this.moveX = -awayX;
          this.moveZ = -awayZ;
          this.moveSpeedMul = 0.5;
        } else {
          this.strafeTimer -= dt;
          if (this.strafeTimer <= 0) {
            this.strafeTimer = 1.1 + Math.random() * 1.6;
            this.strafeDir = Math.random() < 0.25 ? 0 : Math.random() < 0.5 ? -1 : 1;
          }
          this.moveX = -awayZ * this.strafeDir;
          this.moveZ = awayX * this.strafeDir;
          this.moveSpeedMul = this.strafeDir === 0 ? 0 : 0.38;
        }
        break;
      }

      case 'COVER': {
        if (!this.hasCoverGoal) {
          this.enter('ENGAGE');
          break;
        }
        const d = Math.hypot(this.coverX - this.group.position.x, this.coverZ - this.group.position.z);
        if (!this.coverArrived) {
          // Tight arrival: a few tens of cm sideways is enough to lean out from behind a trunk
          if (d < 0.3 || this.stateTime > 6) {
            this.coverArrived = true;
          } else {
            this.steerTowards(this.coverX, this.coverZ, dt, map, 1.05);
          }
        } else {
          this.coverTimer -= dt;
          // Player has moved round and can see us anyway: fight from here, or relocate.
          if (this.hasLOS && this.stateTime > 1.0 && this.coverTimer > 0.6) this.coverTimer = 0.6;
          if (this.coverTimer <= 0) {
            this.hasCoverGoal = false;
            this.coverCooldown = 3 + Math.random() * 2;
            this.enter('ENGAGE'); // pop out and fight
          }
        }
        break;
      }

      case 'RELOAD': {
        this.reloadTimer -= dt;
        if (this.hasCoverGoal && !this.coverArrived) {
          const d = Math.hypot(this.coverX - this.group.position.x, this.coverZ - this.group.position.z);
          if (d < 0.3) this.coverArrived = true;
          else this.steerTowards(this.coverX, this.coverZ, dt, map, 1.0);
        } else if (!this.hasCoverGoal && dist < prof.preferred) {
          // No cover nearby: back away while reloading
          const ax = this.group.position.x - playerPos.x;
          const az = this.group.position.z - playerPos.z;
          const len = Math.max(0.001, Math.hypot(ax, az));
          this.moveX = ax / len;
          this.moveZ = az / len;
          this.moveSpeedMul = 0.45;
        }
        if (this.reloadTimer <= 0) {
          this.mag = MAG_SIZE;
          this.hasCoverGoal = false;
          this.coverArrived = false;
          this.coverCooldown = 2;
          this.enter(this.hasLOS ? 'ENGAGE' : 'ADVANCE');
        }
        break;
      }

      case 'SEARCH': {
        // Head for where the player was last seen
        this.steerTowards(this.lastSeenX, this.lastSeenZ, dt, map, 0.85);
        const d = Math.hypot(this.lastSeenX - this.group.position.x, this.lastSeenZ - this.group.position.z);
        if (this.hasLOS) this.enter('ENGAGE');
        else if (d < 2.5 || this.stateTime > 10) this.enter('ADVANCE');
        break;
      }
    }
  }

  /** Sets the move direction toward a goal: straight when close, A* when far. */
  private steerTowards(gx: number, gz: number, dt: number, map: MossyHollowMap, speedMul: number): void {
    const ex = this.group.position.x;
    const ez = this.group.position.z;
    const distGoal = Math.hypot(gx - ex, gz - ez);
    if (distGoal < 0.2) return;

    this.pathTimer -= dt;
    if (this.pathTimer <= 0) {
      this.pathTimer = 0.45;
      // Straight line when close, unless that has left us stuck: then use A*.
      if (distGoal > 12 || this.stuckTimer > 0.6) {
        const wp = map.findNextWaypoint(ex, ez, gx, gz);
        this.waypointX = wp.x;
        this.waypointZ = wp.z;
      } else {
        this.waypointX = gx;
        this.waypointZ = gz;
      }
    }
    // Close to the goal, aim straight for it (the waypoint may lag behind)
    const tx = distGoal < 6 ? gx : this.waypointX;
    const tz = distGoal < 6 ? gz : this.waypointZ;
    const len = Math.hypot(tx - ex, tz - ez);
    if (len < 0.05) return;
    this.moveX = (tx - ex) / len;
    this.moveZ = (tz - ez) / len;
    this.moveSpeedMul = speedMul * Math.max(0.25, Math.min(1, distGoal / 1.5)); // ease into the goal
    this.goalDist = distGoal;
  }

  /** Moves along (moveX, moveZ) with obstacle/squad avoidance, collision and terrain checks. */
  private moveAlong(dt: number, speed: number, map: MossyHollowMap, otherEnemies: Enemy[]): void {
    let mx = this.moveX;
    let mz = this.moveZ;
    // Stuck for a while: side-step for a moment to break out of local minima.
    if (this.escapeTimer > 0) {
      this.escapeTimer -= dt;
      const ex = -mz * this.flankSign;
      const ez = mx * this.flankSign;
      mx = mx * 0.3 + ex;
      mz = mz * 0.3 + ez;
    }
    _vB.set(mx, 0, mz);
    const nearby = map.getNearbyColliders(this.group.position.x, this.group.position.z);

    // Steer around trees, rocks and walls, except right next to a cover spot we
    // are heading into. Obstacles AHEAD get a sideways (tangential) push so we
    // walk around them; a purely radial push would cancel the forward motion
    // and leave the enemy jittering in place.
    const nearCoverGoal = (this.aiState === 'COVER' || this.aiState === 'RELOAD') && this.goalDist < 2.5;
    if (!nearCoverGoal) {
      for (let i = 0; i < nearby.length; i++) {
        const c = nearby[i];
        let ox: number;
        let oz: number;
        let avoidR: number;
        if (c.type === 'cylinder') {
          ox = c.x;
          oz = c.z;
          avoidR = c.r + 1.4;
        } else if (!c.isRamp) {
          ox = c.cx;
          oz = c.cz;
          avoidR = Math.max(c.w, c.d) * 0.5 + 1.2;
          // Long walls: only react when actually close to the box itself
          const lx = Math.abs(this.group.position.x - ox) - c.w * 0.5;
          const lz = Math.abs(this.group.position.z - oz) - c.d * 0.5;
          if (Math.max(lx, lz) > 1.2) continue;
        } else {
          continue;
        }
        const rx = this.group.position.x - ox;
        const rz = this.group.position.z - oz;
        const d = Math.hypot(rx, rz);
        if (d >= avoidR || d < 0.001) continue;
        const w = 1 - d / avoidR + 0.3;
        const nx = rx / d;
        const nz = rz / d;
        _vB.x += nx * 0.9 * w;
        _vB.z += nz * 0.9 * w;
        const ahead = -(mx * nx + mz * nz); // > 0: obstacle in front of us
        if (ahead > 0) {
          // Tangent that keeps us moving forward; dead-ahead ties go to our preferred side
          let tx = -nz;
          let tz = nx;
          const along = tx * mx + tz * mz;
          if (along < -0.05 || (Math.abs(along) <= 0.05 && this.flankSign < 0)) {
            tx = -tx;
            tz = -tz;
          }
          _vB.x += tx * 1.8 * w * ahead;
          _vB.z += tz * 1.8 * w * ahead;
        }
      }
    }

    // Separation from squad mates (no bunching)
    for (let i = 0; i < otherEnemies.length; i++) {
      const other = otherEnemies[i];
      if (other === this || other.state !== 'CHASING') continue;
      const sx = this.group.position.x - other.group.position.x;
      const sz = this.group.position.z - other.group.position.z;
      const dSq = sx * sx + sz * sz;
      if (dSq < 3.2 && dSq > 0.0001) {
        const d = Math.sqrt(dSq);
        _vB.x += (sx / d) * 1.2;
        _vB.z += (sz / d) * 1.2;
      }
    }

    if (_vB.lengthSq() < 1e-6) return;
    _vB.normalize();

    const prevX = this.group.position.x;
    const prevZ = this.group.position.z;

    // Move one axis at a time and undo only the axis that lands in deep water
    // or on a too-steep slope, so enemies slide along banks instead of freezing.
    this.group.position.x += _vB.x * speed * dt;
    this.resolveEnemyCollision(nearby, 'x');
    if (this.isImpassableAt(map, this.group.position.x, prevZ)) this.group.position.x = prevX;

    this.group.position.z += _vB.z * speed * dt;
    this.resolveEnemyCollision(nearby, 'z');
    if (this.isImpassableAt(map, this.group.position.x, this.group.position.z)) this.group.position.z = prevZ;

    // Stuck detection over 0.6 s windows (per-frame checks miss back-and-forth
    // jitter): little net progress → A* repath, and after a while a side-step.
    this.stuckWindow += dt;
    if (this.stuckWindow >= 0.6) {
      const net = Math.hypot(this.group.position.x - this.stuckRefX, this.group.position.z - this.stuckRefZ);
      if (net < speed * this.stuckWindow * 0.25) {
        this.stuckTimer += this.stuckWindow;
        if (this.stuckTimer > 1.5 && this.escapeTimer <= 0) {
          this.escapeTimer = 0.8;
          this.pathTimer = 0; // and repath right after
        }
      } else {
        this.stuckTimer = 0;
      }
      this.stuckWindow = 0;
      this.stuckRefX = this.group.position.x;
      this.stuckRefZ = this.group.position.z;
    }

    const nextH = map.getSupportHeightAt(this.group.position.x, this.group.position.z, this.group.position.y);
    this.group.position.y = damp(this.group.position.y, nextH, 16, dt);

    const limit = CONFIG.HALF_SIZE - 5.0;
    this.group.position.x = THREE.MathUtils.clamp(this.group.position.x, -limit, limit);
    this.group.position.z = THREE.MathUtils.clamp(this.group.position.z, -limit, limit);
  }

  /**
   * Find a spot behind a nearby tree, rock, crate or wall that hides us from the
   * player. Candidates are scored by distance and range, and the best few are
   * checked with a line-of-sight ray from the player's eyes.
   */
  private findCover(map: MossyHollowMap, playerPos: THREE.Vector3): boolean {
    const ex = this.group.position.x;
    const ez = this.group.position.z;
    const prof = ROLE_PROFILES[this.role];
    const nearby = map.getNearbyColliders(ex, ez);
    const candidates: { x: number; z: number; score: number }[] = [];

    for (let i = 0; i < nearby.length; i++) {
      const c = nearby[i];
      const height = c.maxY - c.minY;
      let cx: number;
      let cz: number;
      let extent: number;
      if (c.type === 'cylinder') {
        if (c.r < 0.42 || height < 1.2) continue; // thinner trunks don't hide a body
        cx = c.x;
        cz = c.z;
        extent = c.r;
      } else {
        if (c.isRamp || height < 0.9) continue;
        cx = c.cx;
        cz = c.cz;
        // Half-extent of the box along the away-from-player direction
        let ax = cx - playerPos.x;
        let az = cz - playerPos.z;
        const al = Math.max(0.001, Math.hypot(ax, az));
        ax /= al;
        az /= al;
        const yaw = c.yaw ?? 0;
        const lx = ax * Math.cos(yaw) - az * Math.sin(yaw);
        const lz = ax * Math.sin(yaw) + az * Math.cos(yaw);
        extent = Math.abs(lx) * c.w * 0.5 + Math.abs(lz) * c.d * 0.5;
        if (extent > 4) continue; // huge structures make poor point cover
      }
      const awayX = cx - playerPos.x;
      const awayZ = cz - playerPos.z;
      const awayLen = Math.max(0.001, Math.hypot(awayX, awayZ));
      const off = extent + this.radius + 0.35;
      const x = cx + (awayX / awayLen) * off;
      const z = cz + (awayZ / awayLen) * off;
      const toMe = Math.hypot(x - ex, z - ez);
      const toPlayer = Math.hypot(x - playerPos.x, z - playerPos.z);
      if (toMe > 14 || toPlayer < 4) continue;
      if (this.isImpassableAt(map, x, z)) continue;
      const score = toMe + Math.abs(toPlayer - prof.preferred) * 0.35;
      candidates.push({ x, z, score });
    }
    if (candidates.length === 0) return false;
    candidates.sort((a, b) => a.score - b.score);

    for (let i = 0; i < Math.min(3, candidates.length); i++) {
      const cand = candidates[i];
      const gy = map.getSupportHeightAt(cand.x, cand.z, this.group.position.y);
      _vD.set(cand.x, gy + 1.05, cand.z); // crouched head height
      if (!this.lineClear(playerPos, _vD, map)) {
        this.coverX = cand.x;
        this.coverZ = cand.z;
        return true;
      }
    }
    return false;
  }

  // --------------------------------------------------------------------------
  // FIRING
  // --------------------------------------------------------------------------
  private releaseFireToken(): void {
    if (this.holdsFireToken) {
      this.holdsFireToken = false;
      Enemy.activeShooters = Math.max(0, Enemy.activeShooters - 1);
    }
  }

  private updateFiring(
    dt: number,
    dist: number,
    playerPos: THREE.Vector3,
    onAttackPlayer: (damage: number, enemyPos: THREE.Vector3, role?: EnemyRole) => void,
    onShotFired?: (from: THREE.Vector3, to: THREE.Vector3, hit: boolean) => void
  ): void {
    const prof = ROLE_PROFILES[this.role];
    if (this.aiState === 'RELOAD' || (this.aiState === 'COVER' && this.coverArrived && !this.hasLOS)) {
      this.releaseFireToken();
      this.burstLeft = 0;
      return;
    }

    if (this.burstLeft > 0) {
      this.shotTimer -= dt;
      if (this.shotTimer > 0) return;
      if (!this.hasLOS || this.mag <= 0) {
        this.endBurst();
        return;
      }
      this.fireRound(dist, playerPos, prof.damage, onAttackPlayer, onShotFired);
      this.burstLeft--;
      this.shotTimer = 0.1 + Math.random() * 0.03;
      if (this.burstLeft <= 0 || this.mag <= 0) this.endBurst();
      return;
    }

    this.burstCooldown -= dt;
    const reaction = THREE.MathUtils.lerp(0.8, 0.3, this.skill);
    const ready =
      this.hasLOS &&
      this.aimTime >= reaction &&
      dist <= prof.engageRange * 1.1 &&
      this.burstCooldown <= 0 &&
      this.mag > 0;
    // Squad fire discipline: only a few enemies shoot at once, so fights stay readable.
    if (ready && Enemy.activeShooters < Enemy.maxConcurrentShooters) {
      this.burstLeft = 2 + Math.floor(Math.random() * 3); // 2–4 round bursts
      this.shotTimer = 0;
      this.holdsFireToken = true;
      Enemy.activeShooters++;
    }
  }

  private endBurst(): void {
    this.burstLeft = 0;
    this.releaseFireToken();
    this.burstCooldown = THREE.MathUtils.lerp(1.6, 0.8, this.skill) + Math.random() * 0.5;
  }

  private fireRound(
    dist: number,
    playerPos: THREE.Vector3,
    damage: number,
    onAttackPlayer: (damage: number, enemyPos: THREE.Vector3, role?: EnemyRole) => void,
    onShotFired?: (from: THREE.Vector3, to: THREE.Vector3, hit: boolean) => void
  ): void {
    this.mag--;
    this.recoil.kick(6.5);
    this.muzzleFlashTimer = 0.06;
    this.muzzleFlashMesh.visible = true;

    // Hit chance: skill, range, target movement, aim settle time, own movement, suppression
    let p = THREE.MathUtils.lerp(0.3, 0.62, this.skill) * THREE.MathUtils.clamp(1.25 - dist / 40, 0.2, 1.1);
    p *= 1 - THREE.MathUtils.clamp((this.playerSpeed - 1.5) / 6, 0, 0.5);
    p *= THREE.MathUtils.clamp(0.45 + this.aimTime * 0.5, 0.45, 1);
    if (this.moveSpeedMul > 0.55) p *= 0.6;
    if (this.crouchAmt > 0.5) p *= 1.08;
    p *= 1 - Math.min(0.5, this.suppression * 0.3);
    const hit = Math.random() < p;

    // Muzzle position in world space (for the tracer)
    this.group.updateMatrixWorld(true);
    const from = _vC.copy(RIFLE_MUZZLE);
    this.rifle.localToWorld(from);

    const to = _vD.set(
      playerPos.x + (Math.random() - 0.5) * 0.25,
      playerPos.y - 0.45 + (Math.random() - 0.5) * 0.3,
      playerPos.z + (Math.random() - 0.5) * 0.25
    );
    if (!hit) {
      // Miss: offset sideways/up around the player and carry on past them
      _vE.subVectors(to, from).normalize();
      _vA.set(-_vE.z, 0, _vE.x).normalize();
      const side = (Math.random() < 0.5 ? -1 : 1) * (0.6 + Math.random() * 1.4);
      to.addScaledVector(_vA, side);
      to.y += (Math.random() - 0.3) * 1.2;
      _vE.subVectors(to, from).normalize();
      to.copy(from).addScaledVector(_vE, Math.max(30, dist + 20));
    }

    if (hit) onAttackPlayer(damage, this.group.position, this.role);
    onShotFired?.(from, to, hit);
  }

  // --------------------------------------------------------------------------
  // LIVING POSE
  // --------------------------------------------------------------------------
  private animateAlive(dt: number, distToPlayer: number, pitchToPlayer: number, isSprinting: boolean): void {
    const t = this.time;
    const speed = Math.hypot(this.velX, this.velZ);

    // Movement in the enemy's frame (+Z forward, +X = its left)
    const s = Math.sin(this.yaw);
    const c = Math.cos(this.yaw);
    const vFwd = this.velX * s + this.velZ * c;
    const vSide = this.velX * c - this.velZ * s;

    this.moveAmt = dt > 0 ? damp(this.moveAmt, clamp01(speed / 3.0), 8, dt) : clamp01(speed / 3.0);
    this.crouchAmt = dt > 0 ? damp(this.crouchAmt, this.crouchTarget, 7, dt) : this.crouchTarget;
    const crouch = this.crouchAmt * (1 - this.moveAmt);
    this.runAmt = dt > 0 ? damp(this.runAmt, isSprinting ? 1 : clamp01((speed - 3.5) / 2.5), 5, dt) : 0;
    const move = this.moveAmt;
    const run = this.runAmt;

    // Lower body turns toward the movement direction (strafe / backpedal); the
    // torso counter-rotates so it keeps facing the player.
    let gaitDir = 1;
    let moveAngle = 0;
    if (speed > 0.3) {
      moveAngle = Math.atan2(vSide, vFwd);
      if (Math.abs(moveAngle) > Math.PI * 0.6) {
        gaitDir = -1; // backpedal: legs keep facing forward and walk backward
        moveAngle = wrapAngle(moveAngle + Math.PI);
      }
    }
    const hipYawTarget = THREE.MathUtils.clamp(moveAngle * 0.85, -1.0, 1.0) * move;
    this.hipYaw = dt > 0 ? dampAngle(this.hipYaw, hipYawTarget, 6, dt) : hipYawTarget;

    // ---- Gait ----
    const strideLen = THREE.MathUtils.lerp(1.35, 2.5, clamp01(speed / 6.2));
    this.gaitPhase += ((Math.PI * 2 * speed) / strideLen) * dt * gaitDir;
    const phase = this.gaitPhase;

    const legPose = (side: number): { thigh: number; knee: number; ankle: number; splay: number } => {
      // side: +1 = left leg (+X), -1 = right leg
      const phi = phase + (side > 0 ? 0 : Math.PI);
      const swing = Math.sin(phi); // +1 = leg forward
      const forwardMotion = Math.cos(phi); // > 0 while the leg swings forward
      const swingAmp = (0.42 + 0.26 * run) * move;
      const thigh = -swing * swingAmp;
      const lift = Math.pow(Math.max(0, forwardMotion), 1.4);
      const knee = (0.07 + (0.6 + 0.55 * run) * lift) * move + 0.06 * run * move;

      // Idle combat stance: left foot forward, feet apart, soft knees; deep
      // knee bend when crouched behind cover.
      const stanceThigh = (side > 0 ? -0.16 : 0.1) - crouch * (side > 0 ? 0.95 : 0.55);
      const stanceKnee = (side > 0 ? 0.2 : 0.14) + crouch * (side > 0 ? 1.55 : 1.85);
      const idle = 1 - move;
      const th = thigh + stanceThigh * idle;
      const kn = knee + stanceKnee * idle;
      // Keep the sole roughly flat; push off with the toes at the end of the stance phase.
      const pushOff = 0.35 * move * Math.max(0, -swing) * Math.max(0, forwardMotion + 0.2);
      return { thigh: th, knee: kn, ankle: -(th + kn) + pushOff, splay: side * (0.035 + 0.04 * idle) };
    };

    const L = legPose(1);
    const R = legPose(-1);
    this.thighL.rotation.set(L.thigh, 0, L.splay);
    this.shinL.rotation.set(L.knee, 0, 0);
    this.footL.rotation.set(L.ankle, 0, -L.splay);
    this.thighR.rotation.set(R.thigh, 0, R.splay);
    this.shinR.rotation.set(R.knee, 0, 0);
    this.footR.rotation.set(R.ankle, 0, -R.splay);

    // Ground the pelvis on whichever leg reaches lower: natural bob, no floating feet.
    const legReach = (p: { thigh: number; knee: number }): number =>
      THIGH_LEN * Math.cos(p.thigh) + SHIN_LEN * Math.cos(p.thigh + p.knee) + ANKLE_TO_SOLE;
    const reach = Math.max(legReach(L), legReach(R));
    const flight = run * 0.035 * Math.max(0, Math.sin(phase * 2)); // tiny airborne lift when running
    this.hips.position.set(
      Math.sin(t * 0.55) * 0.012 * (1 - move), // idle weight shift
      -HIP_JOINT.y + reach + flight,
      0
    );

    // Pelvis twist/roll with the stride
    this.hips.rotation.set(0, this.hipYaw + Math.sin(phase) * 0.09 * move, Math.cos(phase) * 0.045 * move);

    // ---- Aim ----
    const aimTarget = this.aimWanted ? 1 : 0.15 + 0.15 * (1 - run);
    void distToPlayer;
    this.aimBlend = dt > 0 ? damp(this.aimBlend, aimTarget, 4.5, dt) : aimTarget;
    const aim = this.aimBlend;
    this.aimPitch = dt > 0 ? damp(this.aimPitch, pitchToPlayer, 8, dt) : pitchToPlayer;

    // Bladed shooting stance: torso twists so the support shoulder leads.
    const twist = THREE.MathUtils.lerp(-0.14, -0.42, aim);
    const breathe = Math.sin(t * 1.7) * 0.014 * (1 - 0.6 * move);
    const lean = 0.06 + (0.12 + 0.12 * run) * move + 0.22 * crouch;
    const recoil = this.recoil.value;
    const hitP = this.hitPitch.value;
    const hitY = this.hitYaw.value;

    const counter = -(this.hips.rotation.y); // undo the hip yaw so the torso keeps facing the player
    this.spine.rotation.set(lean * 0.55 + hitP * 0.5, counter * 0.5 + twist * 0.4 + hitY * 0.4, -Math.cos(phase) * 0.03 * move);
    this.chest.rotation.set(
      lean * 0.45 + breathe - this.aimPitch * 0.3 * aim - recoil * 0.035 + hitP * 0.5,
      counter * 0.5 + twist * 0.6 + hitY * 0.6,
      0
    );
    const torsoPitch = this.spine.rotation.x + this.chest.rotation.x;
    const torsoYaw = this.hips.rotation.y + this.spine.rotation.y + this.chest.rotation.y;

    // Rifle: low ready while moving, shouldered and aimed when engaged.
    const sway = 1 - aim * 0.7;
    _vA.lerpVectors(RIFLE_POS_LOW, RIFLE_POS_AIM, aim);
    _vA.y += Math.abs(Math.cos(phase)) * 0.012 * move;
    _vA.z -= recoil * 0.045;
    this.rifle.position.copy(_vA);
    const lowPitch = 0.5 - 0.15 * run;
    const aimRifle = -this.aimPitch - torsoPitch;
    this.rifle.rotation.set(
      // (+ hitP: a flinch knocks the muzzle off target instead of being stabilised)
      THREE.MathUtils.lerp(lowPitch, aimRifle, aim) - recoil * 0.11 + hitP * 0.9 + Math.sin(t * 0.9) * 0.012 * sway +
        Math.sin(phase * 2) * 0.03 * move * (1 - aim),
      // Point down the line of sight; at low ready angle the muzzle slightly across the body.
      -torsoYaw + THREE.MathUtils.lerp(0.28, 0, aim) + hitY * 0.8 + Math.sin(t * 0.7 + 1.3) * 0.012 * sway,
      THREE.MathUtils.lerp(0.25, 0.04, aim) // canted at low ready
    );

    // Head: look at the player, cheek-weld when aiming, snap on headshots.
    this.head.rotation.set(
      -this.aimPitch * (0.6 - 0.25 * aim) + aim * 0.16 - torsoPitch * 0.6 + this.hitHead.value * 0.6,
      -torsoYaw * 0.92,
      aim * 0.1
    );

    // Reload: cant the rifle, bring it in, and move the support hand to the magazine.
    const rl = this.reloadProgress > 0 ? Math.sin(Math.min(1, this.reloadProgress) * Math.PI) : 0;
    if (rl > 0) {
      this.rifle.rotation.x += 0.35 * rl;
      this.rifle.rotation.z += 0.55 * rl;
      this.rifle.position.z -= 0.06 * rl;
      this.rifle.position.y -= 0.04 * rl;
    }
    // (own scratch vector: solveArm overwrites the shared ones)
    const supportWrist = rl > 0 ? _vSupport.lerpVectors(RIFLE_FORE_WRIST, RIFLE_MAG_WRIST, smooth(0.1, 0.6, rl)) : RIFLE_FORE_WRIST;

    // Arms: 2-bone IK onto the rifle, hands take the rifle's orientation.
    this.rifle.updateMatrix();
    this.solveArm(this.uArmR, this.fArmR, this.handR, -1, RIFLE_GRIP_WRIST, POLE_R);
    this.solveArm(this.uArmL, this.fArmL, this.handL, 1, supportWrist, POLE_L);
  }

  /**
   * Analytic two-bone IK in chest space. The upper arm's local -Y points to the
   * elbow and the forearm bends about local X toward +Z.
   */
  private solveArm(
    upper: THREE.Group,
    fore: THREE.Group,
    hand: THREE.Group,
    sx: number,
    wristOnRifle: THREE.Vector3,
    pole: THREE.Vector3
  ): void {
    const a = UPPER_ARM_LEN;
    const b = FOREARM_LEN;
    const S = _vA.set(sx * SHOULDER.x, SHOULDER.y, SHOULDER.z);
    const T = _vB.copy(wristOnRifle).applyMatrix4(this.rifle.matrix); // wrist target, chest space

    const d = _vC.subVectors(T, S);
    let dist = d.length();
    if (dist < 1e-5) return;
    d.divideScalar(dist);
    dist = THREE.MathUtils.clamp(dist, Math.abs(a - b) + 0.02, a + b - 0.002);
    T.copy(S).addScaledVector(d, dist); // reachable target

    const cosA = THREE.MathUtils.clamp((a * a + dist * dist - b * b) / (2 * a * dist), -1, 1);
    const sinA = Math.sqrt(1 - cosA * cosA);

    // Pole direction orthogonal to the shoulder→target line
    const p = _vD.copy(pole).addScaledVector(d, -pole.dot(d));
    if (p.lengthSq() < 1e-6) p.set(0, -1, 0).addScaledVector(d, d.y);
    p.normalize();

    // Elbow position, then the upper arm basis (Y = elbow→shoulder, Z toward the target)
    const E = _vE.copy(S).addScaledVector(d, cosA * a).addScaledVector(p, sinA * a);
    const yAxis = _vD.subVectors(S, E).normalize(); // reuse _vD (pole no longer needed)
    const toT = _vC.subVectors(T, E); // reuse _vC
    const zAxis = toT.addScaledVector(yAxis, -toT.dot(yAxis));
    if (zAxis.lengthSq() < 1e-8) zAxis.set(0, 0, 1);
    zAxis.normalize();
    const xAxis = _vA.crossVectors(yAxis, zAxis); // reuse _vA (S no longer needed)
    _mA.makeBasis(xAxis, yAxis, zAxis);
    upper.quaternion.setFromRotationMatrix(_mA);

    // Forearm: rotate about X so local -Y points from the elbow at the target.
    _qA.copy(upper.quaternion).invert();
    const tl = _vC.copy(T).sub(_vE.set(sx * SHOULDER.x, SHOULDER.y, SHOULDER.z)).applyQuaternion(_qA);
    const vy = tl.y + a;
    const vz = tl.z;
    fore.rotation.set(Math.atan2(-vz, -vy), 0, 0);

    // Hand: match the rifle's orientation (chest space → hand-local).
    _qB.copy(upper.quaternion).multiply(fore.quaternion).invert();
    hand.quaternion.copy(_qB).multiply(this.rifle.quaternion);
  }

  // --------------------------------------------------------------------------
  // DEATH
  // --------------------------------------------------------------------------
  private static readonly DEATH_FALL = 0.95;
  private static readonly DEATH_LIE = 1.0;
  private static readonly DEATH_SINK = 0.45;

  private animateDeath(dt: number): void {
    this.deathTimer += dt;
    const t = this.deathTimer;
    const v = this.deathVariant;
    const side = this.deathSide;

    // Drop the rifle shortly after the hit: it leaves the hands and falls on its own.
    if (!this.rifleDetached && t > 0.12) {
      this.rifleDetached = true;
      this.group.updateMatrixWorld(true);
      this.scene.attach(this.rifle);
      this.rifleVel.set((Math.random() - 0.5) * 1.2, 0.6, (Math.random() - 0.5) * 1.2);
      this.rifleSpin.set((Math.random() - 0.5) * 6, (Math.random() - 0.5) * 4, (Math.random() - 0.5) * 8);
    }
    if (this.rifleDetached) {
      const groundY = this.deathGroundY + 0.04;
      if (this.rifle.position.y > groundY) {
        this.rifleVel.y -= 9.8 * dt;
        this.rifle.position.addScaledVector(this.rifleVel, dt);
        this.rifle.rotation.x += this.rifleSpin.x * dt;
        this.rifle.rotation.y += this.rifleSpin.y * dt;
        this.rifle.rotation.z += this.rifleSpin.z * dt;
        if (this.rifle.position.y <= groundY) {
          // Settle flat on its side
          this.rifle.position.y = groundY;
          this.rifle.rotation.set(0, this.rifle.rotation.y, Math.PI * 0.5);
        }
      }
    }

    const buckle = smooth(0, 0.32, t); // knees give way
    const fall = easeInQuad(clamp01((t - 0.14) / (Enemy.DEATH_FALL - 0.14)));
    const settle = smooth(Enemy.DEATH_FALL - 0.05, Enemy.DEATH_FALL + 0.25, t);

    // Limp arms (hands may brush the ground; they don't hold the body up)
    const limp = smooth(0.05, 0.4, t);
    // Limp arm targets (shoulder-local): flung wide on the back, reaching forward face-down.
    const armX = v === 'back' ? -0.9 : v === 'side' ? -0.55 : -0.25;
    const armZ = v === 'back' ? 1.4 : v === 'side' ? 1.1 : 0.45;
    this.uArmR.quaternion.slerp(_qA.setFromEuler(_eA.set(armX, 0, -armZ)), limp * 0.25);
    this.uArmL.quaternion.slerp(_qA.setFromEuler(_eA.set(armX, 0, armZ)), limp * 0.25);
    this.fArmR.rotation.x = damp(this.fArmR.rotation.x, -0.5, 6, dt);
    this.fArmL.rotation.x = damp(this.fArmL.rotation.x, -0.4, 6, dt);

    if (v === 'back') {
      // Knees buckle, torso arches, falls onto the back.
      this.thighL.rotation.x = -0.55 * buckle + 0.35 * fall;
      this.thighR.rotation.x = -0.35 * buckle + 0.45 * fall;
      this.shinL.rotation.x = 1.1 * buckle - 0.8 * fall;
      this.shinR.rotation.x = 0.8 * buckle - 0.55 * fall;
      this.spine.rotation.x = -0.25 * buckle - 0.1 * fall;
      this.chest.rotation.x = -0.2 * buckle;
      this.head.rotation.x = -0.35 * buckle + 0.2 * settle;
      this.hips.position.y = THREE.MathUtils.lerp(HIPS_REST_Y, 0.62, buckle);
      this.group.rotation.x = -fall * (Math.PI * 0.47);
      this.group.position.y = this.deathGroundY + fall * 0.12;
    } else if (v === 'forward') {
      // Drops to the knees, then tips over face-down; the legs straighten and
      // the torso uncurls as it goes so the body ends up lying flat.
      this.thighL.rotation.x = -1.25 * buckle + 1.25 * fall;
      this.thighR.rotation.x = -1.05 * buckle + 1.05 * fall;
      this.shinL.rotation.x = 1.75 * buckle - 1.62 * fall;
      this.shinR.rotation.x = 1.6 * buckle - 1.45 * fall;
      this.footL.rotation.x = 0.5 * fall;
      this.footR.rotation.x = 0.4 * fall;
      this.spine.rotation.x = 0.35 * buckle - 0.32 * fall;
      this.chest.rotation.x = 0.3 * buckle - 0.3 * fall;
      this.head.rotation.x = 0.4 * buckle - 0.75 * settle;
      this.head.rotation.y = 0.9 * settle * side; // face turned to one side
      this.hips.position.y = THREE.MathUtils.lerp(THREE.MathUtils.lerp(HIPS_REST_Y, 0.5, buckle), HIPS_REST_Y, fall);
      this.group.rotation.x = fall * 1.5;
      this.group.position.y = this.deathGroundY;
    } else {
      // Spins with the hit and collapses sideways.
      this.hips.rotation.y += side * 2.2 * dt * (1 - fall);
      this.thighL.rotation.x = -0.6 * buckle;
      this.thighR.rotation.x = -0.2 * buckle;
      this.shinL.rotation.x = 1.0 * buckle;
      this.shinR.rotation.x = 0.5 * buckle;
      this.spine.rotation.z = side * 0.3 * buckle;
      this.chest.rotation.z = side * 0.2 * buckle;
      this.head.rotation.z = side * 0.4 * buckle;
      this.hips.position.y = THREE.MathUtils.lerp(HIPS_REST_Y, 0.66, buckle);
      this.group.rotation.z = -side * fall * (Math.PI * 0.46);
      this.group.position.y = this.deathGroundY + fall * 0.1;
    }

    // Keep the body on top of the ground: lift it until the lowest joint rests at
    // limb thickness above the ground. (The fall pivots at the feet, so kneeling
    // or bent poses would otherwise rotate partly underground.)
    this.group.updateMatrixWorld(true);
    let minY = Infinity;
    for (const bone of this.deathContactBones) {
      bone.getWorldPosition(_vA);
      if (_vA.y < minY) minY = _vA.y;
    }
    const floor = this.deathGroundY + 0.09;
    if (minY < floor) this.group.position.y += floor - minY;

    // Lie still, then sink into the ground before removal.
    const sinkStart = Enemy.DEATH_FALL + Enemy.DEATH_LIE;
    if (t > sinkStart) {
      const k = clamp01((t - sinkStart) / Enemy.DEATH_SINK);
      this.group.position.y -= k * 0.7;
      if (this.rifleDetached) this.rifle.position.y = this.deathGroundY + 0.04 - k * 0.3;
    }
    if (t >= sinkStart + Enemy.DEATH_SINK) {
      this.state = 'DEAD';
    }
  }

  // --------------------------------------------------------------------------
  // AI HELPERS
  // --------------------------------------------------------------------------
  /** Deep water or a slope too steep to climb (bridges and decks count as flat). */
  private isImpassableAt(map: MossyHollowMap, x: number, z: number): boolean {
    const terrainY = map.getHeightAt(x, z);
    const supportY = map.getSupportHeightAt(x, z, this.group.position.y);
    const onStructure = supportY > terrainY + 0.12;
    const slope = onStructure ? 0 : map.getSlopeAt(x, z);
    return supportY < -1.15 || slope > 42;
  }

  /** Ray from the enemy's eye height (lower when crouched) to the player's eyes. */
  private hasLineOfSightTo(playerPos: THREE.Vector3, map: MossyHollowMap): boolean {
    const eye = THREE.MathUtils.lerp(1.45, 1.0, this.crouchAmt);
    _losOrigin.set(this.group.position.x, this.group.position.y + eye, this.group.position.z);
    return this.lineClear(_losOrigin, playerPos, map);
  }

  /**
   * True when nothing blocks the segment a→b: terrain (analytic heightfield
   * march), structures, rocks, crates, trees and bushes.
   */
  private lineClear(a: THREE.Vector3, b: THREE.Vector3, map: MossyHollowMap): boolean {
    _losDir.subVectors(b, a);
    const dist = _losDir.length();
    if (dist < 0.05) return true;
    _losDir.divideScalar(dist);
    const far = Math.max(0, dist - 0.3);

    // Hills and ridges
    const tTerrain = map.intersectTerrain(a, _losDir, far);
    if (tTerrain >= 0 && tTerrain < far) return false;

    _losRaycaster.set(a, _losDir);
    _losRaycaster.near = 0;
    _losRaycaster.far = far;
    _losBlockers.length = 0;
    for (let i = 0; i < map.shootables.length; i++) {
      const o = map.shootables[i];
      // Terrain is handled analytically above (130k+ triangles otherwise).
      if (o !== map.terrainMesh) _losBlockers.push(o);
    }
    _losHits.length = 0;
    _losRaycaster.intersectObjects(_losBlockers, true, _losHits);
    return _losHits.length === 0;
  }

  private resolveEnemyCollision(nearby: MapCollider[], axis: 'x' | 'z'): void {
    const feetY = this.group.position.y + 0.2;
    const headY = this.group.position.y + 1.8;

    for (let i = 0; i < nearby.length; i++) {
      const c = nearby[i];
      if (headY < c.minY || feetY > c.maxY - 0.1) continue;

      if (c.type === 'cylinder') {
        const dx = this.group.position.x - c.x;
        const dz = this.group.position.z - c.z;
        const dSq = dx * dx + dz * dz;
        const minR = this.radius + c.r;
        if (dSq < minR * minR && dSq > 0.0001) {
          const d = Math.sqrt(dSq);
          this.group.position.x += (dx / d) * (minR - d);
          this.group.position.z += (dz / d) * (minR - d);
        }
      } else if (!c.isRamp) {
        if (c.yaw) {
          const dx = this.group.position.x - c.cx;
          const dz = this.group.position.z - c.cz;
          const cosY = Math.cos(c.yaw);
          const sinY = Math.sin(c.yaw);
          const lx = dx * cosY - dz * sinY;
          const lz = dx * sinY + dz * cosY;
          const hw = c.w * 0.5;
          const hd = c.d * 0.5;
          const clampedX = THREE.MathUtils.clamp(lx, -hw, hw);
          const clampedZ = THREE.MathUtils.clamp(lz, -hd, hd);
          const diffX = lx - clampedX;
          const diffZ = lz - clampedZ;
          const distSq = diffX * diffX + diffZ * diffZ;
          if (distSq < this.radius * this.radius && distSq > 0.00001) {
            const dist = Math.sqrt(distSq);
            const overlap = this.radius - dist;
            const pushLx = (diffX / dist) * overlap;
            const pushLz = (diffZ / dist) * overlap;
            this.group.position.x += pushLx * cosY + pushLz * sinY;
            this.group.position.z += -pushLx * sinY + pushLz * cosY;
          }
        } else if (
          this.group.position.x + this.radius > c.minX &&
          this.group.position.x - this.radius < c.maxX &&
          this.group.position.z + this.radius > c.minZ &&
          this.group.position.z - this.radius < c.maxZ
        ) {
          if (axis === 'x') {
            this.group.position.x =
              this.group.position.x < c.cx ? c.minX - this.radius : c.maxX + this.radius;
          } else {
            this.group.position.z =
              this.group.position.z < c.cz ? c.minZ - this.radius : c.maxZ + this.radius;
          }
        }
      }
    }
  }

  public dispose(scene: THREE.Scene): void {
    this.releaseFireToken();
    scene.remove(this.group);
    if (this.rifleDetached) this.rifle.removeFromParent();
    // Geometry is shared across all enemies (blueprint): only per-enemy materials are freed.
    for (const kind of MAT_KINDS) this.materials[kind].dispose();
    this.muzzleFlashMesh.geometry.dispose();
    (this.muzzleFlashMesh.material as THREE.Material).dispose();
  }
}
