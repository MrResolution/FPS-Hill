/**
 * Dev-only enemy viewer (enemy-preview.html). Drives a single Enemy through its
 * animation states against a stub map so the model and animations can be
 * checked up close without playing a match.
 *
 * URL params: ?mode=idle|walk|run|strafe|fire|hit|death&cam=front|side|back|three&rot=0
 */
import * as THREE from 'three';
import { Enemy } from '../game/Enemy';
import type { MossyHollowMap } from '../game/MapGenerator';

type Mode = 'idle' | 'walk' | 'run' | 'strafe' | 'fire' | 'hit' | 'death';
const MODES: Mode[] = ['idle', 'walk', 'run', 'strafe', 'fire', 'hit', 'death'];
const CAMS = ['three', 'front', 'side', 'back', 'close'] as const;
type Cam = (typeof CAMS)[number];

const params = new URLSearchParams(location.search);
let mode: Mode = (MODES as string[]).includes(params.get('mode') ?? '') ? (params.get('mode') as Mode) : 'walk';
let cam: Cam = (CAMS as readonly string[]).includes(params.get('cam') ?? '') ? (params.get('cam') as Cam) : 'three';
let autoRotate = params.get('rot') !== '0';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fb3c2);
scene.fog = new THREE.Fog(0x9fb3c2, 25, 70);

scene.add(new THREE.HemisphereLight(0xdbe8f5, 0x4a5a3a, 1.1));
const sun = new THREE.DirectionalLight(0xfff1dc, 2.4);
sun.position.set(6, 10, 4);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -6;
sun.shadow.camera.right = 6;
sun.shadow.camera.top = 6;
sun.shadow.camera.bottom = -6;
scene.add(sun);
scene.add(sun.target);

const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(200, 200),
  new THREE.MeshStandardMaterial({ color: 0x5f7347, roughness: 1 })
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);
const grid = new THREE.GridHelper(200, 200, 0x3f4f30, 0x4f6139);
(grid.material as THREE.Material).opacity = 0.35;
(grid.material as THREE.Material).transparent = true;
grid.position.y = 0.002;
scene.add(grid);

const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.05, 200);

// Flat, obstacle-free stand-in for the real map.
const stubMap = {
  shootables: [] as THREE.Object3D[],
  terrainMesh: null,
  getHeightAt: () => 0,
  getSupportHeightAt: () => 0,
  getSlopeAt: () => 0,
  getNearbyColliders: () => [],
  intersectTerrain: () => -1,
  findNextWaypoint: (_x: number, _z: number, tx: number, tz: number) => ({ x: tx, z: tz }),
} as unknown as MossyHollowMap;

let enemy: Enemy;
const target = new THREE.Vector3();
let t = 0;
let modeTime = 0;

function spawn(): void {
  if (enemy) enemy.dispose(scene);
  enemy = new Enemy(scene, new THREE.Vector3(0, 0, 0), 4.6, false);
  (window as unknown as { __enemy: Enemy }).__enemy = enemy; // for console inspection
  modeTime = 0;
}

function setMode(m: Mode): void {
  mode = m;
  spawn();
  renderUi();
}

function renderUi(): void {
  const ui = document.getElementById('ui')!;
  ui.innerHTML = '';
  for (const m of MODES) {
    const b = document.createElement('button');
    b.textContent = m;
    b.className = m === mode ? 'on' : '';
    b.onclick = () => setMode(m);
    ui.appendChild(b);
  }
  for (const c of CAMS) {
    const b = document.createElement('button');
    b.textContent = `cam: ${c}`;
    b.className = c === cam ? 'on' : '';
    b.onclick = () => {
      cam = c;
      renderUi();
    };
    ui.appendChild(b);
  }
  const r = document.createElement('button');
  r.textContent = autoRotate ? 'rotate: on' : 'rotate: off';
  r.onclick = () => {
    autoRotate = !autoRotate;
    renderUi();
  };
  ui.appendChild(r);
}

const EYE = 1.7;
function updateTarget(dt: number): void {
  const p = enemy.group.position;
  switch (mode) {
    case 'idle':
      // Player out of range and stationary: enemy stands its ground facing them.
      target.set(p.x, EYE, p.z + 2.0);
      break;
    case 'fire':
    case 'hit':
      target.set(p.x, EYE, p.z + 2.0);
      break;
    case 'walk':
      target.set(p.x, EYE, p.z + 10);
      break;
    case 'run':
      target.set(p.x, EYE, p.z + 40);
      break;
    case 'strafe': {
      // Player circles the enemy at mid range: torso tracks while legs move.
      const a = t * 0.6;
      target.set(p.x + Math.sin(a) * 8, EYE, p.z + Math.cos(a) * 8);
      break;
    }
    case 'death':
      target.set(p.x, EYE, p.z + 2.0);
      break;
  }
  void dt;
}

function updateCamera(): void {
  const p = enemy.group.position;
  const yaw = enemy.group.rotation.y;
  const orbit = autoRotate ? t * 0.35 : 0;
  const base: Record<Cam, number> = { front: 0, side: Math.PI / 2, back: Math.PI, three: Math.PI / 4, close: 0.35 };
  const ang = yaw + base[cam] + orbit;
  const dist = cam === 'close' ? 1.6 : 4.2;
  const h = cam === 'close' ? 1.55 : 1.4;
  camera.position.set(p.x + Math.sin(ang) * dist, h, p.z + Math.cos(ang) * dist);
  camera.lookAt(p.x, cam === 'close' ? 1.45 : 0.95, p.z);
  sun.position.set(p.x + 6, 10, p.z + 4);
  sun.target.position.copy(p);
}

const clock = new THREE.Clock();
const info = document.getElementById('info')!;
function tick(): void {
  step(Math.min(0.05, clock.getDelta()));
  requestAnimationFrame(tick);
}

function step(dt: number): void {
  t += dt;
  modeTime += dt;

  updateTarget(dt);

  if (mode === 'hit' && modeTime > 0.9) {
    modeTime = 0;
    const from = new THREE.Vector3(Math.sin(t * 3) * 2, 1.4, 2);
    enemy.takeDamage(0.0001, from);
  }
  if (mode === 'death' && enemy.state === 'CHASING' && modeTime > 0.6) {
    enemy.takeDamage(1000, target);
  }
  if (mode === 'death' && enemy.state === 'DEAD' && modeTime > 3.2) {
    spawn();
  }
  // Keep the preview enemy alive in non-death modes.
  if (mode !== 'death') enemy.hp = enemy.maxHp;

  enemy.update(dt, target, stubMap, [enemy], () => {});

  updateCamera();
  renderer.render(scene, camera);
  let meshes = 0;
  let tris = 0;
  enemy.group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.visible) {
      meshes++;
      tris += (m.geometry.index ? m.geometry.index.count : m.geometry.getAttribute('position').count) / 3;
    }
  });
  info.textContent =
    `mode ${mode} · state ${enemy.state} · enemy: ${meshes} meshes, ${Math.round(tris)} tris · ` +
    `frame: ${renderer.info.render.calls} draw calls (incl. shadows)`;
}

// Console hooks: advance the simulation without relying on requestAnimationFrame
// (which pauses while the page is hidden), e.g. __step(30) then take a screenshot.
Object.assign(window, {
  __step: (frames = 1, dt = 1 / 60) => {
    for (let i = 0; i < frames; i++) step(dt);
  },
  __setMode: (m: Mode) => setMode(m),
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

spawn();
renderUi();
tick();
