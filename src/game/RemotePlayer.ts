/**
 * RemotePlayer.ts — networked ally / rival 3rd-person tactical operator.
 *
 * Reuses the shared 17-bone articulated rig, blueprint geometry, 2-bone arm IK,
 * and procedural locomotion/death helpers from Enemy.ts, styled with a distinct
 * slate-navy BDU + cyan IFF tactical palette so teammates and rivals stand out
 * clearly from hostile AI.
 */
import * as THREE from 'three';
import {
  clamp01,
  createOperatorMaterialInstance,
  createOperatorRig,
  dampAngle,
  DeathVariant,
  HEAD_BONES,
  MAT_KINDS,
  MatKind,
  OperatorBones,
  OperatorDeathState,
  OperatorMaterialOriginal,
  OperatorMaterialPalette,
  OperatorPoseState,
  PLAYER_EYE_HEIGHT,
  resetOperatorRigAfterDeath,
  RIFLE_MUZZLE,
  setOperatorFlashColor,
  Spring,
  updateOperatorAlivePose,
  updateOperatorDeathPose,
} from './Enemy';

const damp = THREE.MathUtils.damp;

export interface RemotePlayerSnapshot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  vx: number;
  vz: number;
  isSprinting: boolean;
  adsBlend: number;
  isReloading: boolean;
  reloadProgress: number;
  hp: number;
  alive: boolean;
}

const REMOTE_PLAYER_PALETTE: OperatorMaterialPalette = {
  textures: {
    camoBase: '#28364a',
    camoPalette: ['#1c2738', '#34465e', '#151e2c', '#435875', '#222f42'],
    corduraRgb: [36, 42, 52],
    helmetRgb: [33, 40, 52],
  },
  clothColor: 0xc2d4eb,
  gearColor: 0x7a8799,
  hardColor: 0xd4dbe6,
  metalColor: 0xd6dee8,
  glowColor: 0x051c29,
  glowEmissive: 0x1cc8ff,
  glowIntensity: 1.4,
};

const _vA = new THREE.Vector3();

export class RemotePlayer {
  public readonly group = new THREE.Group();
  public hp = 100;
  public readonly maxHp = 100;
  public alive = true;
  public state: 'ALIVE' | 'DYING' | 'DEAD' = 'ALIVE';
  public readonly radius = 0.46;

  private readonly scene: THREE.Scene;
  private readonly bones: OperatorBones;
  private readonly muzzleFlashMesh: THREE.Mesh;
  private readonly deathContactBones: THREE.Object3D[];
  private readonly materials: Record<MatKind, THREE.MeshStandardMaterial>;
  private readonly matOriginals: OperatorMaterialOriginal[];

  // Snapshot interpolation targets
  private hasSnapshot = false;
  private readonly targetPos = new THREE.Vector3();
  private targetRigYaw = Math.PI;
  private targetPitch = 0;
  private targetVx = 0;
  private targetVz = 0;
  private targetIsSprinting = false;
  private targetAdsBlend = 0;
  private targetIsReloading = false;
  private targetReloadProgress = 0;

  // Timers & springs
  private hitFlashTimer = 0;
  private muzzleFlashTimer = 0;
  private shotAimTimer = 0;

  // Procedural pose state
  private time = 0;
  private rigYaw = Math.PI;
  private hipYaw = 0;
  private velX = 0;
  private velZ = 0;
  private gaitPhase = 0;
  private moveAmt = 0;
  private runAmt = 0;
  private crouchAmt = 0;
  private aimBlend = 0.35;
  private aimPitch = 0;
  private reloadProgress = 0;
  private readonly recoil = new Spring(220, 20);
  private readonly hitPitch = new Spring(140, 13);
  private readonly hitYaw = new Spring(140, 13);
  private readonly hitHead = new Spring(160, 12);

  // Death state
  private readonly death: OperatorDeathState = {
    deathTimer: 0,
    deathVariant: 'back',
    deathSide: 1,
    rifleDetached: false,
    rifleVel: new THREE.Vector3(),
    rifleSpin: new THREE.Vector3(),
    deathGroundY: 0,
  };

  /**
   * @param spawnPos Initial eye-level position (`player.position`); feet rest at `spawnPos.y - PLAYER_EYE_HEIGHT`.
   */
  constructor(
    scene: THREE.Scene,
    spawnPos: THREE.Vector3 = new THREE.Vector3(0, PLAYER_EYE_HEIGHT, 0),
    isSoftwareGl = false
  ) {
    this.scene = scene;

    this.group.position.set(spawnPos.x, spawnPos.y - PLAYER_EYE_HEIGHT, spawnPos.z);
    this.targetPos.copy(this.group.position);
    this.group.rotation.order = 'YXZ';
    this.group.rotation.y = this.rigYaw;

    const matInst = createOperatorMaterialInstance(REMOTE_PLAYER_PALETTE);
    this.materials = matInst.materials;
    this.matOriginals = matInst.matOriginals;

    const rig = createOperatorRig(this.group, this.materials, isSoftwareGl, (bone) => ({
      remotePlayer: this,
      isHead: HEAD_BONES.has(bone),
    }));
    this.bones = rig.bones;
    this.muzzleFlashMesh = rig.muzzleFlashMesh;
    this.deathContactBones = rig.deathContactBones;

    this.stepAlivePose(0);
    scene.add(this.group);
  }

  /**
   * Applies a 20-30 Hz network state snapshot (`x, y, z` at eye height, `yaw` matching `Player.yaw`).
   */
  public applySnapshot(snap: RemotePlayerSnapshot): void {
    const prevHp = this.hp;
    this.hp = snap.hp;

    if (snap.alive !== this.alive) {
      this.setAlive(snap.alive, _vA.set(snap.x, snap.y, snap.z));
    }

    const feetY = snap.y - PLAYER_EYE_HEIGHT;
    this.targetPos.set(snap.x, feetY, snap.z);
    // Player yaw=0 faces -Z; the operator rig faces +Z locally.
    this.targetRigYaw = snap.yaw + Math.PI;
    this.targetPitch = THREE.MathUtils.clamp(snap.pitch, -1.2, 1.2);
    this.targetVx = snap.vx;
    this.targetVz = snap.vz;
    this.targetIsSprinting = snap.isSprinting;
    this.targetAdsBlend = clamp01(snap.adsBlend);
    this.targetIsReloading = snap.isReloading;
    this.targetReloadProgress = clamp01(snap.reloadProgress);

    if (!this.hasSnapshot) {
      this.hasSnapshot = true;
      this.group.position.copy(this.targetPos);
      this.rigYaw = this.targetRigYaw;
      this.group.rotation.y = this.rigYaw;
      this.aimPitch = this.targetPitch;
    } else if (this.alive && this.group.position.distanceToSquared(this.targetPos) > 64) {
      // Snap immediately on teleports / respawns rather than sliding across the map
      this.group.position.copy(this.targetPos);
      this.rigYaw = this.targetRigYaw;
      this.group.rotation.y = this.rigYaw;
      this.velX = 0;
      this.velZ = 0;
    }

    if (snap.alive && snap.hp < prevHp && this.hitFlashTimer <= 0) {
      this.hitFlashTimer = 0.1;
      setOperatorFlashColor(this.matOriginals, true);
    }
  }

  public update(dt: number): void {
    this.time += dt;

    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer -= dt;
      if (this.hitFlashTimer <= 0) {
        setOperatorFlashColor(this.matOriginals, false);
      }
    }
    if (this.muzzleFlashTimer > 0) {
      this.muzzleFlashTimer -= dt;
      this.muzzleFlashMesh.rotation.z += dt * 28;
      if (this.muzzleFlashTimer <= 0) this.muzzleFlashMesh.visible = false;
    }
    if (this.shotAimTimer > 0) {
      this.shotAimTimer = Math.max(0, this.shotAimTimer - dt);
    }

    this.recoil.step(dt);
    this.hitPitch.step(dt);
    this.hitYaw.step(dt);
    this.hitHead.step(dt);

    if (this.state === 'DYING') {
      const done = updateOperatorDeathPose(
        this.group,
        this.bones,
        this.deathContactBones,
        this.scene,
        this.death,
        dt
      );
      if (done) {
        this.state = 'DEAD';
        this.group.visible = false;
      }
      return;
    }
    if (this.state === 'DEAD') return;

    if (dt > 0) {
      this.group.position.x = damp(this.group.position.x, this.targetPos.x, 16, dt);
      this.group.position.y = damp(this.group.position.y, this.targetPos.y, 18, dt);
      this.group.position.z = damp(this.group.position.z, this.targetPos.z, 16, dt);
      this.rigYaw = dampAngle(this.rigYaw, this.targetRigYaw, 18, dt);
      this.group.rotation.y = this.rigYaw;

      const errX = this.targetPos.x - this.group.position.x;
      const errZ = this.targetPos.z - this.group.position.z;
      const catchup = Math.hypot(errX, errZ) > 0.08 ? 4 : 0;
      const desiredVx = this.targetVx + errX * catchup;
      const desiredVz = this.targetVz + errZ * catchup;
      this.velX = damp(this.velX, desiredVx, 14, dt);
      this.velZ = damp(this.velZ, desiredVz, 14, dt);

      if (this.targetIsReloading) {
        // Handle reload wrap-around cleanly
        if (this.targetReloadProgress < this.reloadProgress - 0.5) {
          this.reloadProgress = this.targetReloadProgress;
        } else {
          this.reloadProgress = damp(this.reloadProgress, this.targetReloadProgress, 16, dt);
        }
      } else {
        this.reloadProgress = damp(this.reloadProgress, 0, 14, dt);
      }
    }

    this.stepAlivePose(dt);
  }

  private stepAlivePose(dt: number): void {
    const baseAim = this.targetIsSprinting ? 0.15 : 0.35;
    const aimTarget = Math.max(
      THREE.MathUtils.lerp(baseAim, 1, clamp01(this.targetAdsBlend)),
      this.shotAimTimer > 0 ? 0.85 : 0
    );

    const pose: OperatorPoseState = {
      time: this.time,
      yaw: this.rigYaw,
      hipYaw: this.hipYaw,
      velX: this.velX,
      velZ: this.velZ,
      gaitPhase: this.gaitPhase,
      moveAmt: this.moveAmt,
      runAmt: this.runAmt,
      crouchAmt: this.crouchAmt,
      crouchTarget: 0,
      aimWanted: aimTarget > 0.6,
      aimBlend: this.aimBlend,
      aimPitch: this.aimPitch,
      reloadProgress: this.reloadProgress,
      recoil: this.recoil,
      hitPitch: this.hitPitch,
      hitYaw: this.hitYaw,
      hitHead: this.hitHead,
    };
    updateOperatorAlivePose(this.bones, pose, dt, this.targetPitch, this.targetIsSprinting, aimTarget);
    this.hipYaw = pose.hipYaw;
    this.gaitPhase = pose.gaitPhase;
    this.moveAmt = pose.moveAmt;
    this.runAmt = pose.runAmt;
    this.crouchAmt = pose.crouchAmt;
    this.aimBlend = pose.aimBlend;
    this.aimPitch = pose.aimPitch;
  }

  public triggerShot(): void {
    if (!this.alive || this.state !== 'ALIVE') return;
    this.recoil.kick(6.5);
    this.muzzleFlashTimer = 0.06;
    this.muzzleFlashMesh.visible = true;
    this.shotAimTimer = 0.35;
  }

  public flashHit(fromPos?: THREE.Vector3, isHead = false): void {
    this.hitFlashTimer = 0.12;
    setOperatorFlashColor(this.matOriginals, true);

    let localFwd = -1;
    let localSide = 0;
    if (fromPos) {
      _vA.subVectors(this.group.position, fromPos);
      _vA.y = 0;
      if (_vA.lengthSq() > 1e-6) {
        _vA.normalize();
        const s = Math.sin(this.rigYaw);
        const c = Math.cos(this.rigYaw);
        localFwd = _vA.x * s + _vA.z * c;
        localSide = _vA.x * c - _vA.z * s;
      }
    }

    this.hitPitch.kick(localFwd * (isHead ? 6.5 : 9));
    this.hitYaw.kick(-localSide * 9);
    if (isHead) this.hitHead.kick(localFwd * 14 + 3);
  }

  /**
   * Transitions between alive and dying/dead states.
   * When `alive === true` and `pos` is provided, `pos` is eye-level (`player.position`).
   */
  public setAlive(alive: boolean, pos?: THREE.Vector3): void {
    if (!alive) {
      if (!this.alive) return;
      this.alive = false;
      this.state = 'DYING';
      this.hp = 0;
      this.muzzleFlashMesh.visible = false;
      this.death.deathTimer = 0;
      this.death.deathGroundY = this.group.position.y;
      const variants: DeathVariant[] = ['back', 'forward', 'side'];
      this.death.deathVariant = variants[Math.floor(Math.random() * variants.length)];
      this.death.deathSide = Math.random() < 0.5 ? 1 : -1;
      return;
    }

    const wasDown = !this.alive || this.state !== 'ALIVE';
    this.alive = true;
    this.state = 'ALIVE';
    this.group.visible = true;
    this.hp = this.maxHp;

    if (wasDown) {
      resetOperatorRigAfterDeath(this.group, this.bones, this.death, this.rigYaw);
      this.recoil.reset();
      this.hitPitch.reset();
      this.hitYaw.reset();
      this.hitHead.reset();
      this.hitFlashTimer = 0;
      setOperatorFlashColor(this.matOriginals, false);
    }

    if (pos) {
      this.group.position.set(pos.x, pos.y - PLAYER_EYE_HEIGHT, pos.z);
      this.targetPos.copy(this.group.position);
      this.velX = 0;
      this.velZ = 0;
      this.targetVx = 0;
      this.targetVz = 0;
    }
    this.stepAlivePose(0);
  }

  /** Returns the remote player's eye-level world position (`feetY + PLAYER_EYE_HEIGHT`). */
  public getWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    return out.set(
      this.group.position.x,
      this.group.position.y + PLAYER_EYE_HEIGHT,
      this.group.position.z
    );
  }

  public getFeetPosition(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.group.position);
  }

  public getMuzzleWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    this.group.updateMatrixWorld(true);
    out.copy(RIFLE_MUZZLE);
    return this.bones.rifle.localToWorld(out);
  }

  public dispose(scene: THREE.Scene): void {
    scene.remove(this.group);
    if (this.death.rifleDetached) this.bones.rifle.removeFromParent();
    for (const kind of MAT_KINDS) this.materials[kind].dispose();
    this.muzzleFlashMesh.geometry.dispose();
    (this.muzzleFlashMesh.material as THREE.Material).dispose();
  }
}
