import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import {
  CONFIG,
  MAP_LANDMARKS,
  MossyHollowMap,
  QualityPreset,
  MapCollider,
} from './MapGenerator';
import {
  GamepadManager,
  GamepadLayout,
  GamepadTelemetry,
} from './GamepadManager';
import { Enemy, PLAYER_EYE_HEIGHT } from './Enemy';
import { RemotePlayer } from './RemotePlayer';
import { PeerSession } from '../net/PeerSession';
import type {
  GameMode,
  NetAppMessage,
  NetEnemyState,
  NetPickupItem,
  NetPlayerState,
  NetRole,
  NetStatus,
} from '../net/protocol';
import { PostFX, ResolutionScaler } from './PostFX';
import type { UiSoundType } from '../ui/uiAudio';

export { Enemy };
export type { GameMode, NetRole, NetStatus };

export type GameState = 'START' | 'PLAYING' | 'PAUSED' | 'GAMEOVER';

export interface FloatingDamage {
  id: number;
  amount: number;
  isHeadshot: boolean;
  x: number;
  y: number;
  opacity: number;
}

export interface RadarBlip {
  x: number;
  z: number;
  type: 'enemy' | 'health' | 'ammo' | 'ally';
}

export interface KillFeedEntry {
  id: number;
  headshot: boolean;
  points: number;
  /** Seconds since the kill */
  age: number;
  label?: string;
}

export interface HudSnapshot {
  state: GameState;
  gameMode: GameMode;
  netRole: NetRole;
  netStatus: NetStatus;
  netError: string | null;
  roomCode: string | null;
  pingMs: number | null;
  peerConnected: boolean;
  peerHp: number;
  peerAlive: boolean;
  peerKills: number;
  peerDeaths: number;
  peerScore: number;
  targetKills: number;
  matchWinner: 'host' | 'guest' | 'draw' | 'coop_defeat' | null;
  /** True until the map is generated AND the models/textures have loaded */
  isLoading: boolean;
  /** 0..1 overall loading progress */
  loadProgress: number;
  loadDetail: string;
  quality: QualityPreset;
  fps: number;
  playerX: number;
  playerY: number;
  playerZ: number;
  playerYaw: number;
  inWater: boolean;
  isSprinting: boolean;
  minimapSplatCanvas: HTMLCanvasElement | null;
  deaths: number;
  /** Seconds of spawn protection left (0 = none) */
  spawnProtection: number;
  killFeed: KillFeedEntry[];
  /** Role of the enemy that landed the last hit on the player */
  lastAttackerRole: string | null;
  hp: number;
  maxHp: number;
  magAmmo: number;
  maxMagAmmo: number;
  reserveAmmo: number;
  isReloading: boolean;
  reloadProgress: number;
  adsBlend: number;
  scopeZoom: number;
  reticleOffsetX: number;
  reticleOffsetY: number;
  wave: number;
  enemiesRemaining: number;
  waveBannerText: string | null;
  score: number;
  kills: number;
  headshots: number;
  crosshairSpread: number;
  hitMarkerTimer: number;
  hitMarkerHeadshot: boolean;
  damageFlash: number;
  damageAngle: number | null;
  isMuted: boolean;
  gamepadConnected: boolean;
  gamepadName: string | null;
  gamepadLayout: GamepadLayout | null;
  touchActive: boolean;
  floatingDamages: FloatingDamage[];
  radarBlips: RadarBlip[];
}

// Pre-allocated math helpers to avoid GC in the render loop
const _vec3A = new THREE.Vector3();
const _vec3B = new THREE.Vector3();
const _vec3C = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _wishDir = new THREE.Vector3();
const _slopeNormal = new THREE.Vector3();
const _rayOrigin = new THREE.Vector2(0, 0);
const _reticleRayOrigin = new THREE.Vector2(0, 0);
const _projVec = new THREE.Vector3();
const _instMatrix = new THREE.Matrix4();
const _sunDir = new THREE.Vector3();
const _sunRight = new THREE.Vector3();
const _sunUp = new THREE.Vector3();
const _worldUp = new THREE.Vector3(0, 1, 0);


// ============================================================================
// 1. REALISTIC ACOUSTIC AUDIO ENGINE (Real Uploaded Gunshot, Reload, Forest &
//    Flowing Water Samples + Valley Convolution Reverb & Biome Foley)
// ============================================================================
const SOUND_URLS = {
  shoot: '/assets/aistudio/dragon-studio-machine-gun-sfx-631486_353e9571.mp3',
  reload: '/assets/aistudio/dragon-studio-gun-reload-2-511308_c1acdf30.mp3',
  forest: '/assets/aistudio/soundreality-forest-sound-576537_ee33c47b.mp3',
  water: '/assets/aistudio/freesound_community-flowing-water-100525_504ef895.mp3',
} as const;

export class AudioManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private dryBus: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private convolver: ConvolverNode | null = null;
  private saturator: WaveShaperNode | null = null;

  // Decoded AudioBuffers from uploaded MP3 files
  private rawBuffers: Partial<Record<keyof typeof SOUND_URLS, ArrayBuffer>> = {};
  private shootBuffer: AudioBuffer | null = null;
  private reloadBuffer: AudioBuffer | null = null;
  private forestBuffer: AudioBuffer | null = null;
  private waterBuffer: AudioBuffer | null = null;

  // Looping ambience nodes (real Forest & Flowing Water recordings + fallback)
  private forestSource: AudioBufferSourceNode | null = null;
  private forestGain: GainNode | null = null;
  private waterSampleSource: AudioBufferSourceNode | null = null;
  private waterSampleGain: GainNode | null = null;
  private waterPanner: StereoPannerNode | null = null;

  // Procedural fallback wind/water nodes while MP3s decode
  private windGain: GainNode | null = null;
  private waterAmbGain: GainNode | null = null;

  // Reusable white-noise buffer for procedural impacts, deaths & UI micro-clicks
  private noiseBuffer: AudioBuffer | null = null;
  private lastUiHoverTime = 0;
  private lastUiSliderTime = 0;

  public isMuted = false;
  private masterLevel = 0.65;
  private ambienceLevel = 1;
  private resumeUnlockBound = false;

  private unlockOnGesture = (): void => {
    if (!this.ctx || this.ctx.state !== 'suspended') {
      this.removeUnlockListeners();
      return;
    }
    this.ctx
      .resume()
      .then(() => {
        if (this.ctx && this.ctx.state !== 'suspended') {
          this.removeUnlockListeners();
        }
      })
      .catch(() => {});
  };

  private addUnlockListeners(): void {
    if (this.resumeUnlockBound || typeof window === 'undefined') return;
    this.resumeUnlockBound = true;
    window.addEventListener('pointerdown', this.unlockOnGesture, true);
    window.addEventListener('keydown', this.unlockOnGesture, true);
  }

  private removeUnlockListeners(): void {
    if (!this.resumeUnlockBound || typeof window === 'undefined') return;
    this.resumeUnlockBound = false;
    window.removeEventListener('pointerdown', this.unlockOnGesture, true);
    window.removeEventListener('keydown', this.unlockOnGesture, true);
  }

  /** Settings: master volume (0..1) and ambience volume (0..1). */
  public setVolumes(master: number, ambience: number): void {
    this.masterLevel = 0.65 * Math.max(0, Math.min(1, master));
    this.ambienceLevel = Math.max(0, Math.min(1, ambience));
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(this.isMuted ? 0 : this.masterLevel, this.ctx.currentTime, 0.05);
    }
  }

  /** Stop the ambience loops and close the audio context (engine teardown / hot reload). */
  public dispose(): void {
    this.removeUnlockListeners();
    try {
      this.forestSource?.stop();
      this.waterSampleSource?.stop();
    } catch {
      // already stopped
    }
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }

  constructor() {
    this.preloadRawAssets();
  }

  private preloadRawAssets(): void {
    (Object.keys(SOUND_URLS) as (keyof typeof SOUND_URLS)[]).forEach((key) => {
      fetch(SOUND_URLS[key])
        .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject()))
        .then((buf) => {
          this.rawBuffers[key] = buf;
          if (this.ctx) {
            this.decodeSingleAsset(key, buf);
          }
        })
        .catch(() => {});
    });
  }

  private decodeSingleAsset(key: keyof typeof SOUND_URLS, raw: ArrayBuffer): void {
    if (!this.ctx) return;
    this.ctx
      .decodeAudioData(raw.slice(0))
      .then((audioBuf) => {
        if (key === 'shoot') {
          this.shootBuffer = audioBuf;
        } else if (key === 'reload') {
          this.reloadBuffer = audioBuf;
        } else if (key === 'forest') {
          this.forestBuffer = audioBuf;
          this.startForestSampleLoop();
        } else if (key === 'water') {
          this.waterBuffer = this.applySeamlessLoopCrossfade(audioBuf);
          this.startWaterSampleLoop();
        }
      })
      .catch(() => {});
  }

  private applySeamlessLoopCrossfade(buf: AudioBuffer): AudioBuffer {
    if (!this.ctx || buf.length < 4096) return buf;
    const fadeSamples = Math.min(Math.floor(buf.sampleRate * 0.08), Math.floor(buf.length * 0.1));
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < fadeSamples; i++) {
        const t = i / fadeSamples;
        const s = Math.sin(t * Math.PI * 0.5);
        const c = Math.cos(t * Math.PI * 0.5);
        const endIdx = data.length - fadeSamples + i;
        const blended = data[i] * s + data[endIdx] * c;
        data[i] = blended;
        data[endIdx] = blended;
      }
    }
    return buf;
  }

  public init(): void {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.isMuted ? 0 : this.masterLevel;
      this.masterGain.connect(this.ctx.destination);

      this.dryBus = this.ctx.createGain();
      this.dryBus.gain.value = 0.94;
      this.dryBus.connect(this.masterGain);

      // Soft-clipping analog saturation curve for punchy transients
      this.saturator = this.ctx.createWaveShaper();
      const curve = new Float32Array(1024);
      for (let i = 0; i < 1024; i++) {
        const x = (i * 2) / 1024 - 1;
        curve[i] = Math.tanh(x * 2.2);
      }
      this.saturator.curve = curve;
      this.saturator.oversample = '2x';
      this.saturator.connect(this.dryBus);

      // Outdoor Valley Stereo Convolution Reverb + Canyon Slapback Delay
      this.reverbSend = this.ctx.createGain();
      this.reverbSend.gain.value = 0.28;

      this.convolver = this.ctx.createConvolver();
      this.convolver.buffer = this.buildValleyImpulseResponse(1.55);

      const slapDelay = this.ctx.createDelay(0.5);
      slapDelay.delayTime.value = 0.165;
      const slapFeedback = this.ctx.createGain();
      slapFeedback.gain.value = 0.22;
      const slapFilter = this.ctx.createBiquadFilter();
      slapFilter.type = 'lowpass';
      slapFilter.frequency.value = 1450;

      this.reverbSend.connect(this.convolver);
      this.convolver.connect(this.masterGain);

      this.reverbSend.connect(slapDelay);
      slapDelay.connect(slapFilter);
      slapFilter.connect(this.masterGain);
      slapFilter.connect(slapFeedback);
      slapFeedback.connect(slapDelay);

      this.forestGain = this.ctx.createGain();
      this.forestGain.gain.value = 0.0;
      this.forestGain.connect(this.masterGain);

      this.waterSampleGain = this.ctx.createGain();
      this.waterSampleGain.gain.value = 0.0;
      if (this.ctx.createStereoPanner) {
        this.waterPanner = this.ctx.createStereoPanner();
        this.waterSampleGain.connect(this.waterPanner);
        this.waterPanner.connect(this.masterGain);
      } else {
        this.waterSampleGain.connect(this.masterGain);
      }

      this.initFallbackValleyAmbience();

      // Pre-allocate reusable 0.5s white noise buffer for transient SFX
      const nLen = Math.floor(this.ctx.sampleRate * 0.5);
      const nBuf = this.ctx.createBuffer(1, nLen, this.ctx.sampleRate);
      const nData = nBuf.getChannelData(0);
      for (let i = 0; i < nLen; i++) {
        nData[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = nBuf;

      // Decode any raw buffers that already finished fetching
      (Object.keys(SOUND_URLS) as (keyof typeof SOUND_URLS)[]).forEach((key) => {
        const raw = this.rawBuffers[key];
        if (raw) {
          this.decodeSingleAsset(key, raw);
        }
      });
    }
    if (this.ctx.state === 'suspended') {
      this.ctx
        .resume()
        .then(() => {
          if (this.ctx && this.ctx.state !== 'suspended') {
            this.removeUnlockListeners();
          }
        })
        .catch(() => {});
      this.addUnlockListeners();
    }
  }

  private startForestSampleLoop(): void {
    if (!this.ctx || !this.forestBuffer || !this.forestGain || this.forestSource) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.forestBuffer;
    src.loop = true;
    src.connect(this.forestGain);
    src.start(0);
    this.forestSource = src;
  }

  private startWaterSampleLoop(): void {
    if (!this.ctx || !this.waterBuffer || !this.waterSampleGain || this.waterSampleSource) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.waterBuffer;
    src.loop = true;
    src.connect(this.waterSampleGain);
    src.start(0);
    this.waterSampleSource = src;
  }

  private buildValleyImpulseResponse(durationSec: number): AudioBuffer {
    const rate = this.ctx!.sampleRate;
    const length = Math.floor(rate * durationSec);
    const impulse = this.ctx!.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const t = i / rate;
        const env =
          Math.exp(-t * 3.4) * 0.65 +
          Math.exp(-Math.pow((t - 0.09) * 35, 2)) * 0.35 +
          Math.exp(-Math.pow((t - 0.21) * 28, 2)) * 0.22;
        data[i] = (Math.random() * 2 - 1) * env;
      }
    }
    return impulse;
  }

  private initFallbackValleyAmbience(): void {
    if (!this.ctx || !this.masterGain) return;
    const rate = this.ctx.sampleRate;
    const len = rate * 4;
    const pinkBuf = this.ctx.createBuffer(1, len, rate);
    const out = pinkBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.04;
      b6 = white * 0.115926;
    }

    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = pinkBuf;
    windSrc.loop = true;
    const windFilter = this.ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 420;
    windFilter.Q.value = 1.8;

    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.0;
    windSrc.connect(windFilter);
    windFilter.connect(this.windGain);
    this.windGain.connect(this.masterGain);
    windSrc.start();

    const waterSrc = this.ctx.createBufferSource();
    waterSrc.buffer = pinkBuf;
    waterSrc.loop = true;
    const waterFilter = this.ctx.createBiquadFilter();
    waterFilter.type = 'bandpass';
    waterFilter.frequency.value = 980;
    waterFilter.Q.value = 1.1;

    this.waterAmbGain = this.ctx.createGain();
    this.waterAmbGain.gain.value = 0.0;
    waterSrc.connect(waterFilter);
    waterFilter.connect(this.waterAmbGain);
    this.waterAmbGain.connect(this.masterGain);
    waterSrc.start();
  }

  public updateAmbience(
    _dt: number,
    playerX: number,
    playerY: number,
    playerZ: number,
    playerYaw: number,
    map: MossyHollowMap | null,
    isActive: boolean
  ): void {
    if (this.isMuted || !this.ctx) return;
    const now = this.ctx.currentTime;

    if (!isActive) {
      this.forestGain?.gain.setTargetAtTime(0, now, 0.25);
      this.waterSampleGain?.gain.setTargetAtTime(0, now, 0.25);
      this.windGain?.gain.setTargetAtTime(0, now, 0.25);
      this.waterAmbGain?.gain.setTargetAtTime(0, now, 0.25);
      return;
    }

    // 1. Forest Ambience Loop (soundreality-forest-sound-576537_ee33c47b.mp3)
    if (this.forestSource && this.forestGain) {
      this.forestGain.gain.setTargetAtTime(0.45 * this.ambienceLevel, now, 0.3);
      this.windGain?.gain.setTargetAtTime(0.03, now, 0.3);
    } else if (this.windGain) {
      const altFactor = Math.max(0.08, Math.min(0.24, 0.09 + (playerY / 14) * 0.14));
      this.windGain.gain.setTargetAtTime(altFactor, now, 0.25);
    }

    // 2. Spatial Flowing Water Loop (freesound_community-flowing-water-100525_504ef895.mp3)
    let waterDist3D = Math.max(0, playerY) * 2.5;
    let panVal = 0;

    if (map) {
      const wInfo = map.getWaterFlowAndDist(playerX, playerZ);
      waterDist3D = Math.hypot(wInfo.dist, Math.max(0, playerY));

      // Stereo pan toward nearest river/lake point relative to camera look direction
      const rightX = Math.cos(playerYaw);
      const rightZ = -Math.sin(playerYaw);
      const dotRight = wInfo.dirX * rightX + wInfo.dirZ * rightZ;
      panVal = Math.max(-0.6, Math.min(0.6, dotRight * 0.65));
    }

    if (this.waterPanner) {
      this.waterPanner.pan.setTargetAtTime(panVal, now, 0.15);
    }

    // Smooth proximity attenuation (audible up to 80m, loud & immersive by the river/bridge/lake)
    const proximity = Math.pow(Math.max(0, 1 - waterDist3D / 80), 1.45);
    const targetWaterVol = Math.min(0.78, 0.1 + proximity * 0.68) * this.ambienceLevel;

    if (this.waterSampleSource && this.waterSampleGain) {
      this.waterSampleGain.gain.setTargetAtTime(targetWaterVol, now, 0.2);
      this.waterAmbGain?.gain.setTargetAtTime(0, now, 0.2);
    } else if (this.waterAmbGain) {
      this.waterAmbGain.gain.setTargetAtTime(targetWaterVol * 0.35, now, 0.25);
    }
  }

  public toggleMute(): boolean {
    this.isMuted = !this.isMuted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(this.isMuted ? 0 : this.masterLevel, this.ctx.currentTime);
    }
    return this.isMuted;
  }

  public playShoot(): void {
    if (this.isMuted || !this.ctx || !this.saturator || !this.reverbSend || !this.dryBus) return;
    const now = this.ctx.currentTime;

    // Play uploaded Machine Gun / Carbine SFX (dragon-studio-machine-gun-sfx-631486_353e9571.mp3)
    if (this.shootBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.shootBuffer;
      // Slight pitch jitter so rapid fire sounds organic and weighty
      src.playbackRate.value = 0.96 + Math.random() * 0.08;

      const shotGain = this.ctx.createGain();
      // Slice the crisp first shot transient + outdoor echo tail (0.0s .. 0.44s)
      shotGain.gain.setValueAtTime(0.95, now);
      shotGain.gain.setValueAtTime(0.92, now + 0.14);
      shotGain.gain.exponentialRampToValueAtTime(0.002, now + 0.44);

      const revSendGain = this.ctx.createGain();
      revSendGain.gain.value = 0.35;

      src.connect(shotGain);
      shotGain.connect(this.dryBus);
      shotGain.connect(revSendGain);
      revSendGain.connect(this.reverbSend);

      src.start(now, 0, 0.45);
    } else {
      // Procedural fallback if fired before MP3 finishes decoding
      const rate = this.ctx.sampleRate;
      const bufLen = Math.floor(rate * 0.18);
      const noiseBuffer = this.ctx.createBuffer(1, bufLen, rate);
      const output = noiseBuffer.getChannelData(0);
      for (let i = 0; i < bufLen; i++) {
        const t = i / bufLen;
        output[i] = (Math.random() * 2 - 1) * Math.exp(-t * 4.8);
      }
      const noise = this.ctx.createBufferSource();
      noise.buffer = noiseBuffer;
      const noiseGain = this.ctx.createGain();
      noiseGain.gain.setValueAtTime(0.95, now);
      noiseGain.gain.exponentialRampToValueAtTime(0.008, now + 0.17);
      noise.connect(noiseGain);
      noiseGain.connect(this.saturator);
      noise.start(now);
    }

    // Subtle Ejected Brass Shell Casing Ground Bounce Ping (+380ms & +490ms)
    [0.38, 0.49].forEach((delay, bIdx) => {
      if (!this.ctx || !this.dryBus) return;
      const t = now + delay + (Math.random() - 0.5) * 0.03;
      const pingOsc = this.ctx.createOscillator();
      const pingGain = this.ctx.createGain();
      pingOsc.type = 'sine';
      const f = (bIdx === 0 ? 6400 : 7100) + (Math.random() - 0.5) * 400;
      pingOsc.frequency.setValueAtTime(f, t);
      pingOsc.frequency.exponentialRampToValueAtTime(f * 0.88, t + 0.035);
      pingGain.gain.setValueAtTime(bIdx === 0 ? 0.055 : 0.03, t);
      pingGain.gain.exponentialRampToValueAtTime(0.001, t + 0.038);
      pingOsc.connect(pingGain);
      pingGain.connect(this.dryBus);
      pingOsc.start(t);
      pingOsc.stop(t + 0.04);
    });
  }

  public playFootstep(surface: 'wood' | 'stone' | 'grass' | 'dirt'): void {
    if (this.isMuted || !this.ctx || !this.dryBus) return;
    const now = this.ctx.currentTime;
    const rate = this.ctx.sampleRate;

    if (surface === 'wood') {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      const pitch = 115 + (Math.random() - 0.5) * 18;
      osc.frequency.setValueAtTime(pitch, now);
      osc.frequency.exponentialRampToValueAtTime(46, now + 0.085);
      gain.gain.setValueAtTime(0.32, now);
      gain.gain.exponentialRampToValueAtTime(0.004, now + 0.09);
      osc.connect(gain);
      gain.connect(this.dryBus);
      osc.start(now);
      osc.stop(now + 0.095);
      return;
    }

    const dur = surface === 'stone' ? 0.045 : 0.075;
    const len = Math.floor(rate * dur);
    const buf = this.ctx.createBuffer(1, len, rate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.sin((i / len) * Math.PI);
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value =
      surface === 'stone' ? 1650 : surface === 'dirt' ? 1150 : 760;
    filter.Q.value = surface === 'stone' ? 2.4 : 1.4;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(surface === 'stone' ? 0.22 : 0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.005, now + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.dryBus);
    src.start(now);
  }

  public playSurfaceImpact(isWater: boolean, isHardSurface: boolean): void {
    if (this.isMuted || !this.ctx || !this.dryBus || !this.reverbSend) return;
    if (isWater) {
      this.playWaterSplash();
      return;
    }
    const now = this.ctx.currentTime;
    if (isHardSurface && Math.random() < 0.45) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      const startF = 1900 + Math.random() * 700;
      osc.frequency.setValueAtTime(startF, now);
      osc.frequency.exponentialRampToValueAtTime(520, now + 0.14);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.002, now + 0.15);
      osc.connect(gain);
      gain.connect(this.reverbSend);
      osc.start(now);
      osc.stop(now + 0.155);
    }
  }

  private enemyShotVoices = 0;

  /** Enemy gunshot: quieter and duller with distance, panned toward the shooter. */
  public playEnemyShot(distance: number, pan: number): void {
    if (this.isMuted || !this.ctx || !this.dryBus || !this.reverbSend || !this.shootBuffer) return;
    if (this.enemyShotVoices > 10) return; // cap overlapping voices in big firefights
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.shootBuffer;
    src.playbackRate.value = 1.04 + Math.random() * 0.1;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = THREE.MathUtils.lerp(9000, 1200, THREE.MathUtils.clamp(distance / 70, 0, 1));

    const gain = ctx.createGain();
    const level = 0.55 / (1 + distance * 0.07);
    gain.gain.setValueAtTime(level, now);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.4);

    const panner = ctx.createStereoPanner();
    panner.pan.value = pan * 0.8;

    const send = ctx.createGain();
    send.gain.value = 0.2 + THREE.MathUtils.clamp(distance / 60, 0, 1) * 0.4;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(panner);
    panner.connect(this.dryBus);
    gain.connect(send);
    send.connect(this.reverbSend);

    this.enemyShotVoices++;
    src.onended = () => {
      this.enemyShotVoices--;
    };
    src.start(now, 0, 0.42);
  }

  public playEmptyClick(): void {
    if (this.isMuted || !this.ctx || !this.dryBus) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1050, now);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.03);
    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.005, now + 0.035);
    osc.connect(gain);
    gain.connect(this.dryBus);
    osc.start(now);
    osc.stop(now + 0.04);
  }

  public playReload(): void {
    if (this.isMuted || !this.ctx || !this.dryBus) return;
    const now = this.ctx.currentTime;

    // Play uploaded Gun Reload SFX (dragon-studio-gun-reload-2-511308_c1acdf30.mp3)
    if (this.reloadBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.reloadBuffer;
      const gain = this.ctx.createGain();
      gain.gain.value = 0.92;
      src.connect(gain);
      gain.connect(this.dryBus);
      if (this.reverbSend) {
        const revSend = this.ctx.createGain();
        revSend.gain.value = 0.16;
        gain.connect(revSend);
        revSend.connect(this.reverbSend);
      }
      src.start(now);
      return;
    }

    // Procedural fallback if reload is triggered before MP3 finishes decoding
    const events = [
      { t: 0.04, f1: 680, f2: 310, dur: 0.06, type: 'triangle' as OscillatorType, vol: 0.25 },
      { t: 0.18, f1: 290, f2: 180, dur: 0.08, type: 'sine' as OscillatorType, vol: 0.2 },
      { t: 0.98, f1: 190, f2: 480, dur: 0.07, type: 'sawtooth' as OscillatorType, vol: 0.28 },
      { t: 1.56, f1: 540, f2: 1120, dur: 0.065, type: 'sawtooth' as OscillatorType, vol: 0.26 },
    ];
    for (const ev of events) {
      const t = now + ev.t;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = ev.type;
      osc.frequency.setValueAtTime(ev.f1, t);
      osc.frequency.exponentialRampToValueAtTime(ev.f2, t + ev.dur);
      gain.gain.setValueAtTime(ev.vol, t);
      gain.gain.exponentialRampToValueAtTime(0.004, t + ev.dur + 0.01);
      osc.connect(gain);
      gain.connect(this.dryBus);
      osc.start(t);
      osc.stop(t + ev.dur + 0.015);
    }
  }

  public playHit(isHeadshot: boolean): void {
    if (this.isMuted || !this.ctx || !this.dryBus) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = isHeadshot ? 'sine' : 'triangle';
    const baseFreq = isHeadshot ? 1720 : 940;
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.38, now + 0.065);
    gain.gain.setValueAtTime(isHeadshot ? 0.58 : 0.38, now);
    gain.gain.exponentialRampToValueAtTime(0.005, now + 0.075);
    osc.connect(gain);
    gain.connect(this.dryBus);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  public playHurt(): void {
    if (this.isMuted || !this.ctx || !this.saturator) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(44, now + 0.19);
    gain.gain.setValueAtTime(0.75, now);
    gain.gain.exponentialRampToValueAtTime(0.005, now + 0.21);
    osc.connect(gain);
    gain.connect(this.saturator);
    osc.start(now);
    osc.stop(now + 0.22);
  }

  public playWaterSplash(): void {
    if (this.isMuted || !this.ctx || !this.dryBus || !this.reverbSend) return;
    const now = this.ctx.currentTime;
    const len = Math.floor(this.ctx.sampleRate * 0.18);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.sin((i / len) * Math.PI) * 0.65;
    }
    const noise = this.ctx.createBufferSource();
    noise.buffer = buf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(480, now);
    filter.frequency.exponentialRampToValueAtTime(1180, now + 0.16);
    filter.Q.value = 1.8;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.34, now);
    gain.gain.exponentialRampToValueAtTime(0.008, now + 0.18);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.dryBus);
    gain.connect(this.reverbSend);
    noise.start(now);
  }

  public playLandingThud(): void {
    if (this.isMuted || !this.ctx || !this.saturator) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(120, now);
    osc.frequency.exponentialRampToValueAtTime(26, now + 0.21);
    gain.gain.setValueAtTime(0.82, now);
    gain.gain.exponentialRampToValueAtTime(0.005, now + 0.22);
    osc.connect(gain);
    gain.connect(this.saturator);
    osc.start(now);
    osc.stop(now + 0.23);
  }

  public playPickup(isHealth: boolean): void {
    if (this.isMuted || !this.ctx || !this.dryBus) return;
    const now = this.ctx.currentTime;
    const notes = isHealth ? [523.25, 659.25, 783.99] : [440, 587.33];
    notes.forEach((freq, i) => {
      if (!this.ctx || !this.dryBus) return;
      const t = now + i * 0.065;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.32, t);
      gain.gain.exponentialRampToValueAtTime(0.005, t + 0.12);
      osc.connect(gain);
      gain.connect(this.dryBus);
      osc.start(t);
      osc.stop(t + 0.13);
    });
  }

  private spawnNoiseBurst(
    startTime: number,
    duration: number,
    filterType: BiquadFilterType,
    freqStart: number,
    freqEnd: number,
    q: number,
    gainPeak: number,
    destination: AudioNode,
    pan = 0,
    reverbAmt = 0
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = 0.92 + Math.random() * 0.16;

    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freqStart, startTime);
    if (freqEnd !== freqStart) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), startTime + duration);
    }
    filter.Q.value = q;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(gainPeak, startTime + Math.min(0.012, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);

    if (pan !== 0 && this.ctx.createStereoPanner) {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = THREE.MathUtils.clamp(pan, -0.95, 0.95);
      gain.connect(panner);
      panner.connect(destination);
    } else {
      gain.connect(destination);
    }

    if (reverbAmt > 0 && this.reverbSend) {
      const rev = this.ctx.createGain();
      rev.gain.value = reverbAmt;
      gain.connect(rev);
      rev.connect(this.reverbSend);
    }

    const offset = Math.random() * Math.max(0.01, this.noiseBuffer.duration - duration - 0.02);
    src.start(startTime, offset, duration + 0.02);
  }

  /** Wave / hostile spawn cue: tactical comms double-chirp + valley brass swell + sub drop. */
  public playWaveStart(): void {
    if (this.isMuted || !this.ctx || !this.reverbSend || !this.dryBus || !this.saturator) return;
    const now = this.ctx.currentTime;

    // 1. Encrypted tactical radar double-ping + radio squelch tail
    this.spawnNoiseBurst(now, 0.06, 'bandpass', 2400, 1800, 2.5, 0.075, this.dryBus, 0, 0.25);
    const pings = [
      { t: 0.0, f1: 1174.66, f2: 1318.51, dur: 0.055, vol: 0.11 },
      { t: 0.085, f1: 1479.98, f2: 1760.0, dur: 0.08, vol: 0.13 },
    ];
    for (const p of pings) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(p.f1, now + p.t);
      osc.frequency.exponentialRampToValueAtTime(p.f2, now + p.t + p.dur);
      g.gain.setValueAtTime(0.001, now + p.t);
      g.gain.linearRampToValueAtTime(p.vol, now + p.t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.001, now + p.t + p.dur);
      osc.connect(g);
      g.connect(this.dryBus);
      const rev = this.ctx.createGain();
      rev.gain.value = 0.4;
      g.connect(rev);
      rev.connect(this.reverbSend);
      osc.start(now + p.t);
      osc.stop(now + p.t + p.dur + 0.01);
    }

    // 2. Filtered valley horn chord (D2 + A2 power fifth) sweeping warm lowpass
    const hornFilter = this.ctx.createBiquadFilter();
    hornFilter.type = 'lowpass';
    hornFilter.Q.value = 1.6;
    hornFilter.frequency.setValueAtTime(160, now + 0.06);
    hornFilter.frequency.exponentialRampToValueAtTime(980, now + 0.28);
    hornFilter.frequency.exponentialRampToValueAtTime(165, now + 1.15);

    const hornGain = this.ctx.createGain();
    hornGain.gain.setValueAtTime(0.001, now + 0.06);
    hornGain.gain.linearRampToValueAtTime(0.24, now + 0.18);
    hornGain.gain.exponentialRampToValueAtTime(0.001, now + 1.18);

    const hornRev = this.ctx.createGain();
    hornRev.gain.value = 0.55;
    hornFilter.connect(hornGain);
    hornGain.connect(this.dryBus);
    hornGain.connect(hornRev);
    hornRev.connect(this.reverbSend);

    for (const freq of [73.42, 73.85, 110.0]) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now + 0.06);
      osc.connect(hornFilter);
      osc.start(now + 0.06);
      osc.stop(now + 1.2);
    }

    // 3. Low sub-impact drop + air swell
    const subOsc = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(112, now + 0.12);
    subOsc.frequency.exponentialRampToValueAtTime(36, now + 0.44);
    subGain.gain.setValueAtTime(0.001, now + 0.12);
    subGain.gain.linearRampToValueAtTime(0.36, now + 0.14);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
    subOsc.connect(subGain);
    subGain.connect(this.saturator);
    subOsc.start(now + 0.12);
    subOsc.stop(now + 0.48);
  }

  /** Player deploy / respawn cue: boots & rig thud, bolt latch, and optional spawn-protection shimmer. */
  public playPlayerSpawn(isRespawn = false): void {
    if (this.isMuted || !this.ctx || !this.dryBus || !this.saturator || !this.reverbSend) return;
    const now = this.ctx.currentTime;

    // 1. Boots touchdown + tactical gear settle
    const thud = this.ctx.createOscillator();
    const thudGain = this.ctx.createGain();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(102, now);
    thud.frequency.exponentialRampToValueAtTime(38, now + 0.16);
    thudGain.gain.setValueAtTime(0.34, now);
    thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
    thud.connect(thudGain);
    thudGain.connect(this.saturator);
    thud.start(now);
    thud.stop(now + 0.18);

    this.spawnNoiseBurst(now, 0.09, 'bandpass', 780, 520, 1.3, 0.15, this.dryBus);

    // 2. Crisp mechanical rifle bolt / optic ready click-clack
    const snaps = [
      { t: 0.07, f1: 2450, f2: 980, dur: 0.025, vol: 0.12 },
      { t: 0.15, f1: 1280, f2: 1760, dur: 0.045, vol: 0.09 },
    ];
    for (const s of snaps) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = s.t < 0.1 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(s.f1, now + s.t);
      osc.frequency.exponentialRampToValueAtTime(s.f2, now + s.t + s.dur);
      g.gain.setValueAtTime(s.vol, now + s.t);
      g.gain.exponentialRampToValueAtTime(0.001, now + s.t + s.dur);
      osc.connect(g);
      g.connect(this.dryBus);
      osc.start(now + s.t);
      osc.stop(now + s.t + s.dur + 0.01);
    }

    // 3. Spawn protection / field re-entry harmonic shimmer
    if (isRespawn) {
      const notes = [587.33, 880.0, 1174.66];
      notes.forEach((freq, idx) => {
        if (!this.ctx || !this.dryBus || !this.reverbSend) return;
        const t = now + 0.04 + idx * 0.048;
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t);
        g.gain.setValueAtTime(0.001, t);
        g.gain.linearRampToValueAtTime(0.11, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
        osc.connect(g);
        g.connect(this.dryBus);
        const rev = this.ctx.createGain();
        rev.gain.value = 0.5;
        g.connect(rev);
        rev.connect(this.reverbSend);
        osc.start(t);
        osc.stop(t + 0.25);
      });
    }
  }

  /** Enemy kill confirm + spatialized body collapse & weapon clatter. */
  public playEnemyDeath(isHeadshot: boolean, distance: number, pan: number): void {
    if (this.isMuted || !this.ctx || !this.dryBus || !this.saturator || !this.reverbSend) return;
    const now = this.ctx.currentTime;
    const distAtten = 1 / (1 + Math.max(0, distance) * 0.055);
    const clampedPan = THREE.MathUtils.clamp(pan * 0.85, -0.95, 0.95);

    // 1. Tactical kill-confirm punch & crisp chime (always clear regardless of range)
    const confirmOsc = this.ctx.createOscillator();
    const confirmGain = this.ctx.createGain();
    confirmOsc.type = 'triangle';
    confirmOsc.frequency.setValueAtTime(isHeadshot ? 1567.98 : 1046.5, now + 0.015);
    confirmOsc.frequency.exponentialRampToValueAtTime(isHeadshot ? 2093.0 : 1318.51, now + 0.085);
    confirmGain.gain.setValueAtTime(0.001, now + 0.015);
    confirmGain.gain.linearRampToValueAtTime(isHeadshot ? 0.18 : 0.14, now + 0.022);
    confirmGain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    confirmOsc.connect(confirmGain);
    confirmGain.connect(this.dryBus);
    confirmOsc.start(now + 0.015);
    confirmOsc.stop(now + 0.12);

    // 2. Lethal impact crunch / headshot helmet crack (spatialized)
    if (isHeadshot) {
      this.spawnNoiseBurst(
        now,
        0.065,
        'bandpass',
        3600,
        1400,
        1.5,
        0.26 * Math.max(0.3, distAtten),
        this.dryBus,
        clampedPan,
        0.35
      );
    }
    const impactOsc = this.ctx.createOscillator();
    const impactGain = this.ctx.createGain();
    impactOsc.type = 'sine';
    impactOsc.frequency.setValueAtTime(165, now);
    impactOsc.frequency.exponentialRampToValueAtTime(42, now + 0.12);
    impactGain.gain.setValueAtTime(0.32 * Math.max(0.25, distAtten), now);
    impactGain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    impactOsc.connect(impactGain);
    impactGain.connect(this.saturator);
    impactOsc.start(now);
    impactOsc.stop(now + 0.14);

    // 3. Delayed body collapse thud & rifle drop clatter (synced to ~0.44s into death fall)
    if (distance < 65) {
      const fallT = now + 0.42 + Math.random() * 0.08;
      const fallLevel = Math.max(0.05, 0.34 * distAtten);

      this.spawnNoiseBurst(fallT, 0.13, 'lowpass', 360, 120, 0.9, fallLevel, this.dryBus, clampedPan, 0.3);

      const bodyThud = this.ctx.createOscillator();
      const bodyGain = this.ctx.createGain();
      bodyThud.type = 'sine';
      bodyThud.frequency.setValueAtTime(84, fallT);
      bodyThud.frequency.exponentialRampToValueAtTime(28, fallT + 0.15);
      bodyGain.gain.setValueAtTime(fallLevel * 0.9, fallT);
      bodyGain.gain.exponentialRampToValueAtTime(0.001, fallT + 0.16);
      if (this.ctx.createStereoPanner) {
        const pNode = this.ctx.createStereoPanner();
        pNode.pan.value = clampedPan;
        bodyThud.connect(bodyGain);
        bodyGain.connect(pNode);
        pNode.connect(this.dryBus);
      } else {
        bodyThud.connect(bodyGain);
        bodyGain.connect(this.dryBus);
      }
      bodyThud.start(fallT);
      bodyThud.stop(fallT + 0.17);

      // Rifle clatter on impact
      const clatterT = fallT + 0.05;
      const clatterOsc = this.ctx.createOscillator();
      const clatterGain = this.ctx.createGain();
      clatterOsc.type = 'triangle';
      clatterOsc.frequency.setValueAtTime(1950 + Math.random() * 350, clatterT);
      clatterOsc.frequency.exponentialRampToValueAtTime(720, clatterT + 0.045);
      clatterGain.gain.setValueAtTime(0.09 * distAtten, clatterT);
      clatterGain.gain.exponentialRampToValueAtTime(0.001, clatterT + 0.05);
      clatterOsc.connect(clatterGain);
      clatterGain.connect(this.dryBus);
      clatterOsc.start(clatterT);
      clatterOsc.stop(clatterT + 0.055);
    }
  }

  /** Cinematic K.I.A. / player death sequence: fatal crunch, blackout drone, ear ring, heartbeat & radio loss. */
  public playPlayerDeath(): void {
    if (this.isMuted || !this.ctx || !this.dryBus || !this.saturator || !this.reverbSend) return;
    const now = this.ctx.currentTime;

    // 1. Fatal impact punch + lowpass crunch
    const punch = this.ctx.createOscillator();
    const punchGain = this.ctx.createGain();
    punch.type = 'sine';
    punch.frequency.setValueAtTime(138, now);
    punch.frequency.exponentialRampToValueAtTime(26, now + 0.36);
    punchGain.gain.setValueAtTime(0.75, now);
    punchGain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
    punch.connect(punchGain);
    punchGain.connect(this.saturator);
    punch.start(now);
    punch.stop(now + 0.4);

    this.spawnNoiseBurst(now, 0.24, 'lowpass', 1100, 190, 1.2, 0.45, this.saturator, 0, 0.35);

    // 2. Descending blackout drone
    const drone = this.ctx.createOscillator();
    const droneFilter = this.ctx.createBiquadFilter();
    const droneGain = this.ctx.createGain();
    drone.type = 'sawtooth';
    drone.frequency.setValueAtTime(116, now + 0.04);
    drone.frequency.exponentialRampToValueAtTime(41, now + 1.35);
    droneFilter.type = 'lowpass';
    droneFilter.frequency.setValueAtTime(340, now + 0.04);
    droneFilter.frequency.exponentialRampToValueAtTime(90, now + 1.35);
    droneGain.gain.setValueAtTime(0.001, now + 0.04);
    droneGain.gain.linearRampToValueAtTime(0.28, now + 0.1);
    droneGain.gain.exponentialRampToValueAtTime(0.001, now + 1.4);
    drone.connect(droneFilter);
    droneFilter.connect(droneGain);
    droneGain.connect(this.dryBus);
    const droneRev = this.ctx.createGain();
    droneRev.gain.value = 0.45;
    droneGain.connect(droneRev);
    droneRev.connect(this.reverbSend);
    drone.start(now + 0.04);
    drone.stop(now + 1.42);

    // 3. Soft concussion ear-ringing fade
    const ring = this.ctx.createOscillator();
    const ringGain = this.ctx.createGain();
    ring.type = 'sine';
    ring.frequency.setValueAtTime(2380, now + 0.06);
    ringGain.gain.setValueAtTime(0.001, now + 0.06);
    ringGain.gain.linearRampToValueAtTime(0.048, now + 0.16);
    ringGain.gain.exponentialRampToValueAtTime(0.001, now + 1.65);
    ring.connect(ringGain);
    ringGain.connect(this.dryBus);
    ring.start(now + 0.06);
    ring.stop(now + 1.68);

    // 4. Two slowing heartbeat thumps + radio static squelch tail
    for (const beatT of [0.28, 0.78]) {
      const hb = this.ctx.createOscillator();
      const hbGain = this.ctx.createGain();
      hb.type = 'sine';
      hb.frequency.setValueAtTime(64, now + beatT);
      hb.frequency.exponentialRampToValueAtTime(32, now + beatT + 0.13);
      hbGain.gain.setValueAtTime(beatT < 0.5 ? 0.34 : 0.2, now + beatT);
      hbGain.gain.exponentialRampToValueAtTime(0.001, now + beatT + 0.14);
      hb.connect(hbGain);
      hbGain.connect(this.saturator);
      hb.start(now + beatT);
      hb.stop(now + beatT + 0.15);
    }

    this.spawnNoiseBurst(now + 0.92, 0.22, 'bandpass', 1900, 1200, 2.2, 0.08, this.dryBus, 0, 0.3);
  }

  /** Tactile military-UI clicks, hovers, toggles, tabs, and slider detents. */
  public playUiSound(type: UiSoundType): void {
    if (this.isMuted) return;

    // Hover must never try to auto-start AudioContext before a user click/key gesture
    if (type === 'hover') {
      if (!this.ctx || this.ctx.state !== 'running') return;
    } else {
      this.init();
    }

    if (!this.ctx || !this.dryBus || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    if (type === 'hover') {
      if (now - this.lastUiHoverTime < 0.032) return;
      this.lastUiHoverTime = now;
      this.spawnNoiseBurst(now, 0.012, 'bandpass', 2100, 1600, 2.4, 0.045, this.dryBus);
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1480, now);
      osc.frequency.exponentialRampToValueAtTime(1120, now + 0.016);
      g.gain.setValueAtTime(0.045, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.018);
      osc.connect(g);
      g.connect(this.dryBus);
      osc.start(now);
      osc.stop(now + 0.02);
      return;
    }

    if (type === 'slider') {
      if (now - this.lastUiSliderTime < 0.038) return;
      this.lastUiSliderTime = now;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1540, now);
      osc.frequency.exponentialRampToValueAtTime(1180, now + 0.014);
      g.gain.setValueAtTime(0.085, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.016);
      osc.connect(g);
      g.connect(this.dryBus);
      osc.start(now);
      osc.stop(now + 0.018);
      return;
    }

    if (type === 'click') {
      this.spawnNoiseBurst(now, 0.014, 'bandpass', 2500, 1700, 2.0, 0.14, this.dryBus);
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(980, now);
      osc.frequency.exponentialRampToValueAtTime(540, now + 0.028);
      g.gain.setValueAtTime(0.18, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
      osc.connect(g);
      g.connect(this.dryBus);
      osc.start(now);
      osc.stop(now + 0.035);
      return;
    }

    if (type === 'confirm') {
      this.spawnNoiseBurst(now, 0.015, 'bandpass', 2800, 2000, 2.2, 0.15, this.dryBus);
      const notes = [
        { t: 0.0, f: 587.33, dur: 0.06, vol: 0.15 },
        { t: 0.038, f: 880.0, dur: 0.1, vol: 0.17 },
      ];
      for (const n of notes) {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(n.f, now + n.t);
        g.gain.setValueAtTime(n.vol, now + n.t);
        g.gain.exponentialRampToValueAtTime(0.001, now + n.t + n.dur);
        osc.connect(g);
        g.connect(this.dryBus);
        if (this.reverbSend) {
          const rev = this.ctx.createGain();
          rev.gain.value = 0.12;
          g.connect(rev);
          rev.connect(this.reverbSend);
        }
        osc.start(now + n.t);
        osc.stop(now + n.t + n.dur + 0.01);
      }
      return;
    }

    if (type === 'back') {
      this.spawnNoiseBurst(now, 0.014, 'bandpass', 1500, 900, 1.8, 0.1, this.dryBus);
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(680, now);
      osc.frequency.exponentialRampToValueAtTime(380, now + 0.055);
      g.gain.setValueAtTime(0.15, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
      osc.connect(g);
      g.connect(this.dryBus);
      osc.start(now);
      osc.stop(now + 0.065);
      return;
    }

    if (type === 'toggleOn' || type === 'toggleOff') {
      const on = type === 'toggleOn';
      this.spawnNoiseBurst(now, 0.012, 'bandpass', on ? 2600 : 1700, on ? 3000 : 1200, 2.2, 0.11, this.dryBus);
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(on ? 640 : 840, now);
      osc.frequency.exponentialRampToValueAtTime(on ? 1120 : 450, now + 0.045);
      g.gain.setValueAtTime(0.16, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      osc.connect(g);
      g.connect(this.dryBus);
      osc.start(now);
      osc.stop(now + 0.055);
      return;
    }

    if (type === 'tab') {
      this.spawnNoiseBurst(now, 0.014, 'bandpass', 2200, 2800, 2.4, 0.11, this.dryBus);
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1080, now);
      osc.frequency.exponentialRampToValueAtTime(1440, now + 0.036);
      g.gain.setValueAtTime(0.13, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
      osc.connect(g);
      g.connect(this.dryBus);
      osc.start(now);
      osc.stop(now + 0.045);
    }
  }
}

// ============================================================================
// 2. PLAYER CLASS (Terrain Snap, Slopes, Shallow/Deep Water, Spatial Colliders)
// ============================================================================
export class Player {
  public position = new THREE.Vector3(0, 3.0, 95);
  public velocity = new THREE.Vector3();
  public yaw = 0; // Facing North (-Z) along the winding road
  public pitch = 0;
  public readonly eyeHeight = PLAYER_EYE_HEIGHT;
  public readonly radius = 0.46;
  public hp = 100;
  public readonly maxHp = 100;
  public isGrounded = true;
  public isSprinting = false;
  public isMoving = false;
  public inShallowWater = false;
  public currentSlope = 0;
  public recoilPitch = 0;

  private peakAirFeetY = 0;
  private splashTimer = 0;
  private footstepTimer = 0;
  private euler = new THREE.Euler(0, 0, 0, 'YXZ');

  public reset(map: MossyHollowMap): void {
    const sx = CONFIG.PLAYER_SPAWN.x;
    const sz = CONFIG.PLAYER_SPAWN.z;
    const groundY = map.getSupportHeightAt(sx, sz, 5);
    this.position.set(sx, groundY + this.eyeHeight, sz);
    this.velocity.set(0, 0, 0);
    this.yaw = 0; // Facing North (-Z)
    this.pitch = 0;
    this.recoilPitch = 0;
    this.hp = this.maxHp;
    this.isGrounded = true;
    this.isSprinting = false;
    this.isMoving = false;
    this.inShallowWater = false;
    this.peakAirFeetY = groundY;
  }

  /** Settings: look sensitivity, extra multiplier while aiming, inverted Y, 1x FOV */
  public sensitivityMul = 1;
  public adsSensitivityMul = 1;
  public touchSensitivityMul = 1;
  public touchAdsSensitivityMul = 0.85;
  public invertY = false;
  public baseFov = 75;

  public onMouseMove(movementX: number, movementY: number, adsBlend = 0, worldFov = 75): void {
    const fovRatio =
      Math.tan(THREE.MathUtils.degToRad(worldFov * 0.5)) /
      Math.tan(THREE.MathUtils.degToRad(this.baseFov * 0.5));
    const scopedMult = THREE.MathUtils.lerp(1.0, Math.max(0.24, fovRatio * 1.08), adsBlend);
    const userMult = this.sensitivityMul * THREE.MathUtils.lerp(1, this.adsSensitivityMul, adsBlend);
    const sensitivity = 0.0021 * scopedMult * userMult;
    this.yaw -= movementX * sensitivity;
    this.pitch -= movementY * sensitivity * (this.invertY ? -1 : 1);
    const maxPitch = Math.PI / 2 - 0.08;
    this.pitch = THREE.MathUtils.clamp(this.pitch, -maxPitch, maxPitch);
  }

  public onTouchLook(deltaX: number, deltaY: number, adsBlend = 0, worldFov = 75): void {
    const fovRatio =
      Math.tan(THREE.MathUtils.degToRad(worldFov * 0.5)) /
      Math.tan(THREE.MathUtils.degToRad(this.baseFov * 0.5));
    const scopedMult = THREE.MathUtils.lerp(1.0, Math.max(0.24, fovRatio * 1.08), adsBlend);
    const userMult =
      this.touchSensitivityMul * THREE.MathUtils.lerp(1, this.touchAdsSensitivityMul, adsBlend);
    const sensitivity = 0.0021 * 1.65 * scopedMult * userMult;
    this.yaw -= deltaX * sensitivity;
    this.pitch -= deltaY * sensitivity * 0.88 * (this.invertY ? -1 : 1);
    const maxPitch = Math.PI / 2 - 0.08;
    this.pitch = THREE.MathUtils.clamp(this.pitch, -maxPitch, maxPitch);
  }

  public addRecoil(amount: number): void {
    this.recoilPitch = Math.min(this.recoilPitch + amount, 0.14);
    this.yaw += (Math.random() - 0.5) * amount * 0.45;
  }

  public update(
    dt: number,
    keys: Record<string, boolean>,
    map: MossyHollowMap,
    camera: THREE.PerspectiveCamera,
    audio: AudioManager,
    onWaterStepRipple?: (x: number, z: number) => void,
    adsBlend = 0,
    gamepadMove?: { x: number; z: number; sprint: boolean; jump: boolean },
    onHardLanding?: () => void
  ): void {
    const fovRatio =
      Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) /
      Math.tan(THREE.MathUtils.degToRad(this.baseFov * 0.5));
    const lookSpeed = 1.85 * THREE.MathUtils.lerp(1.0, Math.max(0.25, fovRatio * 1.1), adsBlend);
    if (keys['ArrowLeft']) this.yaw += lookSpeed * dt;
    if (keys['ArrowRight']) this.yaw -= lookSpeed * dt;
    if (keys['ArrowUp'])
      this.pitch = Math.min(Math.PI / 2 - 0.08, this.pitch + lookSpeed * 0.7 * dt);
    if (keys['ArrowDown'])
      this.pitch = Math.max(-Math.PI / 2 + 0.08, this.pitch - lookSpeed * 0.7 * dt);

    this.recoilPitch = THREE.MathUtils.damp(this.recoilPitch, 0, 12, dt);

    _forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)).normalize();
    _right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw)).normalize();

    _wishDir.set(0, 0, 0);
    if (keys['KeyW']) _wishDir.add(_forward);
    if (keys['KeyS']) _wishDir.sub(_forward);
    if (keys['KeyD']) _wishDir.add(_right);
    if (keys['KeyA']) _wishDir.sub(_right);

    if (gamepadMove && (Math.abs(gamepadMove.x) > 0.001 || Math.abs(gamepadMove.z) > 0.001)) {
      _wishDir.addScaledVector(_right, gamepadMove.x);
      _wishDir.addScaledVector(_forward, -gamepadMove.z);
    }

    const wishLen = _wishDir.length();
    this.isMoving = wishLen > 0.03;
    const analogThrottle = this.isMoving ? Math.min(1.0, wishLen) : 0;
    if (this.isMoving) _wishDir.divideScalar(wishLen);

    const sprintInput = Boolean(
      keys['ShiftLeft'] || keys['ShiftRight'] || (gamepadMove && gamepadMove.sprint)
    );
    this.isSprinting = this.isMoving && analogThrottle > 0.55 && sprintInput && adsBlend < 0.25;
    let moveSpeed =
      (this.isSprinting ? 11.4 : 7.5 * analogThrottle) *
      THREE.MathUtils.lerp(1.0, 0.72, adsBlend);

    // Sample terrain slope & water depth (ignore underlying bank slope while standing on a bridge/deck)
    const feetY = this.position.y - this.eyeHeight;
    const terrainY = map.getHeightAt(this.position.x, this.position.z);
    const supportY = map.getSupportHeightAt(this.position.x, this.position.z, feetY);
    const onElevatedStructure = supportY > terrainY + 0.12;
    this.currentSlope = onElevatedStructure ? 0 : map.getSlopeAt(this.position.x, this.position.z);

    // Section 9: Slopes between 30° and 45° reduce speed; > 45° slides player back
    if (this.currentSlope > 30 && this.currentSlope <= 45) {
      const slowFactor = 1.0 - ((this.currentSlope - 30) / 15) * 0.48;
      moveSpeed *= slowFactor;
    }

    // Section 6: Shallow water (depth < 1.2) slows speed x0.6 with splash sounds & water ripples
    const waterDepth = CONFIG.WATER_LEVEL - supportY;
    this.inShallowWater = waterDepth > 0.05 && waterDepth <= 1.25;
    if (this.inShallowWater) {
      moveSpeed *= 0.6;
      // Physical downstream water current drift when wading in the river
      const flowInfo = map.getWaterFlowAndDist(this.position.x, this.position.z);
      if (flowInfo.isRiver && waterDepth > 0.18) {
        this.velocity.x += flowInfo.flowX * flowInfo.speed * 4.5 * dt;
        this.velocity.z += flowInfo.flowZ * flowInfo.speed * 4.5 * dt;
      }
      if (this.isMoving && this.isGrounded) {
        this.splashTimer -= dt;
        if (this.splashTimer <= 0) {
          this.splashTimer = this.isSprinting ? 0.34 : 0.48;
          audio.playWaterSplash();
          if (onWaterStepRipple) {
            onWaterStepRipple(this.position.x, this.position.z);
          }
        }
      }
    } else if (this.isMoving && this.isGrounded) {
      // Biome-aware dry footsteps (Wooden Bridge/Dock, Stone, Dirt Road, or Grass)
      this.footstepTimer -= dt;
      if (this.footstepTimer <= 0) {
        this.footstepTimer = this.isSprinting ? 0.29 : 0.44;
        const onStructure = supportY > terrainY + 0.18;
        const bioId = map.getBiomeAt(this.position.x, this.position.z).id;
        const surface: 'wood' | 'stone' | 'grass' | 'dirt' = onStructure
          ? 'wood'
          : bioId === 4 || bioId === 5
          ? 'stone'
          : bioId === 1 || bioId === 6
          ? 'dirt'
          : 'grass';
        audio.playFootstep(surface);
      }
    }

    const targetVx = _wishDir.x * moveSpeed;
    const targetVz = _wishDir.z * moveSpeed;
    const accel = this.isGrounded ? 15 : 6;
    this.velocity.x = THREE.MathUtils.damp(this.velocity.x, targetVx, accel, dt);
    this.velocity.z = THREE.MathUtils.damp(this.velocity.z, targetVz, accel, dt);

    // Steep slope (> 45°) slide-back force
    if (this.isGrounded && this.currentSlope > 45) {
      map.getNormalAt(this.position.x, this.position.z, _slopeNormal);
      this.velocity.x += _slopeNormal.x * 18.0 * dt;
      this.velocity.z += _slopeNormal.z * 18.0 * dt;
    }

    // Jump & Gravity
    const jumpPressed = Boolean(keys['Space'] || (gamepadMove && gamepadMove.jump));
    if (jumpPressed && this.isGrounded && this.currentSlope <= 45) {
      this.velocity.y = 9.2;
      this.isGrounded = false;
      this.peakAirFeetY = feetY;
    }

    this.velocity.y -= 24.0 * dt;

    // Save previous XZ in case deep water or steep cliff pushes back
    const prevX = this.position.x;
    const prevZ = this.position.z;

    // Move X & resolve spatial grid colliders
    this.position.x += this.velocity.x * dt;
    this.resolveSpatialCollisions(map, 'x');

    // Move Z & resolve spatial grid colliders
    this.position.z += this.velocity.z * dt;
    this.resolveSpatialCollisions(map, 'z');

    // Check new support height for deep water (depth > 1.2) or extreme cliff block
    const nextSupportY = map.getSupportHeightAt(this.position.x, this.position.z, feetY);
    const nextDepth = CONFIG.WATER_LEVEL - nextSupportY;
    if (nextDepth > 1.22) {
      // Deep water pushback
      this.position.x = prevX;
      this.position.z = prevZ;
      this.velocity.x *= -0.25;
      this.velocity.z *= -0.25;
    }

    // Vertical movement & smooth terrain snap
    this.position.y += this.velocity.y * dt;
    const currentFeet = this.position.y - this.eyeHeight;
    if (!this.isGrounded && currentFeet > this.peakAirFeetY) {
      this.peakAirFeetY = currentFeet;
    }

    const finalSupportY = map.getSupportHeightAt(this.position.x, this.position.z, currentFeet);
    const targetEyeY = finalSupportY + this.eyeHeight;

    if (this.position.y <= targetEyeY + (this.isGrounded && this.velocity.y <= 0 ? 0.32 : 0.02)) {
      if (!this.isGrounded) {
        const fallHeight = this.peakAirFeetY - finalSupportY;
        if (fallHeight > 3.0) {
          audio.playLandingThud();
          if (onHardLanding) onHardLanding();
        }
      }
      // Smooth interpolation on slopes while grounded
      if (this.isGrounded) {
        this.position.y = THREE.MathUtils.damp(this.position.y, targetEyeY, 24, dt);
      } else {
        this.position.y = targetEyeY;
      }
      this.velocity.y = 0;
      this.isGrounded = true;
      this.peakAirFeetY = finalSupportY;
    } else {
      this.isGrounded = false;
    }

    // Soft map boundary clamp (-115 to +115 inside mountain rim)
    const limit = CONFIG.HALF_SIZE - 5.0;
    this.position.x = THREE.MathUtils.clamp(this.position.x, -limit, limit);
    this.position.z = THREE.MathUtils.clamp(this.position.z, -limit, limit);

    // Sync camera
    camera.position.copy(this.position);
    this.euler.set(
      THREE.MathUtils.clamp(
        this.pitch + this.recoilPitch,
        -Math.PI / 2 + 0.05,
        Math.PI / 2 - 0.05
      ),
      this.yaw,
      0,
      'YXZ'
    );
    camera.quaternion.setFromEuler(this.euler);
  }

  private resolveSpatialCollisions(map: MossyHollowMap, axis: 'x' | 'z'): void {
    const feetY = this.position.y - this.eyeHeight + 0.25;
    const headY = this.position.y + 0.1;
    const nearby = map.getNearbyColliders(this.position.x, this.position.z);

    for (let i = 0; i < nearby.length; i++) {
      const c = nearby[i];
      if (headY < c.minY || feetY > c.maxY - 0.15) continue;

      if (c.type === 'cylinder') {
        const dx = this.position.x - c.x;
        const dz = this.position.z - c.z;
        const distSq = dx * dx + dz * dz;
        const minR = this.radius + c.r;
        if (distSq < minR * minR && distSq > 0.00001) {
          const dist = Math.sqrt(distSq);
          const overlap = minR - dist;
          this.position.x += (dx / dist) * overlap;
          this.position.z += (dz / dist) * overlap;
        }
      } else {
        if (c.isRamp) continue; // Ramps are walked onto smoothly via getSupportHeightAt
        if (c.yaw) {
          const dx = this.position.x - c.cx;
          const dz = this.position.z - c.cz;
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
          if (distSq < this.radius * this.radius) {
            let pushLx = 0;
            let pushLz = 0;
            if (distSq > 0.00001) {
              const dist = Math.sqrt(distSq);
              const overlap = this.radius - dist;
              pushLx = (diffX / dist) * overlap;
              pushLz = (diffZ / dist) * overlap;
            } else {
              const penX = hw - Math.abs(lx);
              const penZ = hd - Math.abs(lz);
              if (penX < penZ) {
                pushLx = (lx >= 0 ? 1 : -1) * (penX + this.radius);
              } else {
                pushLz = (lz >= 0 ? 1 : -1) * (penZ + this.radius);
              }
            }
            this.position.x += pushLx * cosY + pushLz * sinY;
            this.position.z += -pushLx * sinY + pushLz * cosY;
          }
        } else if (
          this.position.x + this.radius > c.minX &&
          this.position.x - this.radius < c.maxX &&
          this.position.z + this.radius > c.minZ &&
          this.position.z - this.radius < c.maxZ
        ) {
          if (axis === 'x') {
            this.position.x =
              this.position.x < c.cx ? c.minX - this.radius : c.maxX + this.radius;
            this.velocity.x = 0;
          } else {
            this.position.z =
              this.position.z < c.cz ? c.minZ - this.radius : c.maxZ + this.radius;
            this.velocity.z = 0;
          }
        }
      }
    }
  }
}

// ============================================================================
// 3. WEAPON CLASS (Uploaded Arm3.fbx First-Person Arms & Suppressed ACR Rifle,
//    20-Texture PBR Material Pipeline, 8-Clip Skeletal Animation State Machine,
//    Adaptive Shoot/OneShot Firing, F-Key Inspect & Right-Click EOTech ADS)
// ============================================================================
type WeaponAnimState = 'DRAW' | 'IDLE' | 'WALK' | 'RUN' | 'SHOOT' | 'RELOAD' | 'INSPECT';
type ClipKey = 'Idle' | 'Walk' | 'Run' | 'Shoot' | 'OneShot' | 'Reload' | 'Draw' | 'Inspect';

const NEUTRAL_NORMAL_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

export class Weapon {
  public readonly group = new THREE.Group();
  public magAmmo = 30;
  public readonly maxMagAmmo = 30;
  public reserveAmmo = 90;
  public isReloading = false;
  public reloadTimer = 0;
  // Matches Armature|Arms_FPS_Anim_Reload_Fast exact duration (1.652s)
  public readonly reloadDuration = 1.65;

  public static readonly SCOPE_ZOOM_LEVELS = [2.0, 3.0, 4.0] as const;

  public isAds = false;
  public adsBlend = 0;
  private scopeZoomIndex = 0;

  private fireCooldown = 0;
  private readonly fireInterval = 0.115; // ~8.7 RPS ACR cyclic rate
  private timeSinceLastShot = 1.0;

  private recoilZ = 0;
  private recoilRotX = 0;
  private gunShakeX = 0;
  private gunShakeY = 0;
  private gunShakeRoll = 0;
  private adsBobTime = 0;
  private swayX = 0;
  private swayY = 0;
  private muzzleFlashTimer = 0;

  private muzzleLight: THREE.PointLight;
  private muzzleSprite: THREE.Sprite;
  private muzzleSideFlash: THREE.Mesh;

  // Skeletal FBX Rig & AnimationMixer State Machine
  private fbxModel: THREE.Group | null = null;
  private customReticleMesh: THREE.Mesh | null = null;
  private customReticleMat: THREE.MeshBasicMaterial | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private actions: Partial<Record<ClipKey, THREE.AnimationAction>> = {};
  private activeAction: THREE.AnimationAction | null = null;
  private currentAnimState: WeaponAnimState = 'IDLE';
  private scopeGlassMatRef: THREE.MeshStandardMaterial | null = null;

  private drawTimer = 0;
  private shootAnimTimer = 0;
  private inspectTimer = 0;

  // Hip-fire viewmodel pose (pulled back cleanly for the 54° viewmodel pass so open shoulder cuffs stay off-screen)
  private readonly hipPos = new THREE.Vector3(-0.008, -0.208, 0.065);
  private readonly hipRot = new THREE.Euler(0.0, 0.0, 0.0);

  // Exact ADS pose aligning our custom EOTech holographic reticle & barrel dead-center on camera (0, 0, -Z)
  private readonly adsPos = new THREE.Vector3(-0.05655, -0.23246, 0.07429);
  private readonly adsRot = new THREE.Euler(0.00984, 0.00963, -0.02796);

  // Muzzle flash coordinates at the ACR suppressor tip in group local space
  private readonly hipMuzzlePos = new THREE.Vector3(0.0554, 0.1303, -1.10);
  private readonly adsMuzzlePos = new THREE.Vector3(0.0554, 0.1303, -1.10);

  public get scopeZoom(): number {
    return Weapon.SCOPE_ZOOM_LEVELS[this.scopeZoomIndex];
  }

  public cycleScopeZoom(): void {
    this.scopeZoomIndex = (this.scopeZoomIndex + 1) % Weapon.SCOPE_ZOOM_LEVELS.length;
  }

  public stepScopeZoom(direction: 1 | -1): void {
    this.scopeZoomIndex = THREE.MathUtils.clamp(
      this.scopeZoomIndex + direction,
      0,
      Weapon.SCOPE_ZOOM_LEVELS.length - 1
    );
  }

  constructor(camera: THREE.Camera) {
    // Dedicated soft local weapon fill lights so the PBR arms & ACR receiver gleam in shadowed valleys
    const weaponTopFill = new THREE.PointLight(0xfff7ed, 0.85, 2.2);
    weaponTopFill.position.set(-0.12, 0.28, -0.22);
    this.group.add(weaponTopFill);

    const weaponRimFill = new THREE.PointLight(0xbae6fd, 0.45, 1.8);
    weaponRimFill.position.set(0.24, -0.05, -0.45);
    this.group.add(weaponRimFill);

    // Multi-Lobe Starburst Muzzle Flash (Sprite + 3D Side Suppressor Gas Jet)
    const flashCanvas = document.createElement('canvas');
    flashCanvas.width = 128;
    flashCanvas.height = 128;
    const fCtx = flashCanvas.getContext('2d')!;
    const grad = fCtx.createRadialGradient(64, 64, 3, 64, 64, 60);
    grad.addColorStop(0, 'rgba(255, 255, 245, 1)');
    grad.addColorStop(0.3, 'rgba(253, 224, 71, 0.95)');
    grad.addColorStop(0.65, 'rgba(249, 115, 22, 0.55)');
    grad.addColorStop(1, 'rgba(249, 115, 22, 0)');
    fCtx.fillStyle = grad;
    fCtx.fillRect(0, 0, 128, 128);
    fCtx.fillStyle = 'rgba(255, 251, 235, 0.85)';
    for (let a = 0; a < 6; a++) {
      fCtx.save();
      fCtx.translate(64, 64);
      fCtx.rotate((a * Math.PI) / 3);
      fCtx.beginPath();
      fCtx.moveTo(-6, 0);
      fCtx.lineTo(0, -62);
      fCtx.lineTo(6, 0);
      fCtx.lineTo(0, 62);
      fCtx.closePath();
      fCtx.fill();
      fCtx.restore();
    }

    const flashTex = new THREE.CanvasTexture(flashCanvas);
    flashTex.colorSpace = THREE.SRGBColorSpace;
    const spriteMat = new THREE.SpriteMaterial({
      map: flashTex,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
    });
    this.muzzleSprite = new THREE.Sprite(spriteMat);
    this.muzzleSprite.scale.set(0.34, 0.34, 1);
    this.muzzleSprite.position.copy(this.hipMuzzlePos);
    this.muzzleSprite.visible = false;
    this.group.add(this.muzzleSprite);

    const sideJetGeo = new THREE.PlaneGeometry(0.32, 0.12);
    sideJetGeo.rotateX(Math.PI / 2);
    const sideJetMat = new THREE.MeshBasicMaterial({
      map: flashTex,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      side: THREE.DoubleSide,
    });
    this.muzzleSideFlash = new THREE.Mesh(sideJetGeo, sideJetMat);
    this.muzzleSideFlash.position.copy(this.hipMuzzlePos);
    this.muzzleSideFlash.visible = false;
    this.group.add(this.muzzleSideFlash);

    this.muzzleLight = new THREE.PointLight(0xffb703, 0, 6.5, 2);
    this.muzzleLight.position.copy(this.hipMuzzlePos);
    this.group.add(this.muzzleLight);

    this.group.position.copy(this.hipPos);
    this.group.rotation.copy(this.hipRot);
    camera.add(this.group);

    this.loadFbxArmsAndRifle();
  }

  private loadFbxArmsAndRifle(): void {
    const texLoader = new THREE.TextureLoader();
    // The arm/rifle maps ship at up to 4096² (≈90 MB of GPU memory each with
    // mipmaps). The viewmodel never covers enough screen to need that, so they
    // are downscaled to 2048² before their first GPU upload: 4x less VRAM and
    // much faster uploads, with no visible difference in play.
    const MAX_VIEWMODEL_TEX = 2048;
    const loadTex = (url: string, isSRGB: boolean): THREE.Texture => {
      const t = texLoader.load(url, (tex) => {
        const img = tex.image as HTMLImageElement | undefined;
        if (!img || !img.width || Math.max(img.width, img.height) <= MAX_VIEWMODEL_TEX) return;
        const scale = MAX_VIEWMODEL_TEX / Math.max(img.width, img.height);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        tex.image = canvas;
        tex.needsUpdate = true;
      });
      t.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = 8;
      return t;
    };

    // 1. Load PBR Texture Set from /textures/*
    const armMat = new THREE.MeshStandardMaterial({
      name: 'arms',
      map: loadTex('/textures/armColor.webp', true),
      normalMap: loadTex('/textures/armNormal.webp', false),
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: loadTex('/textures/armRoughness.webp', false),
      roughness: 0.82,
      metalness: 0.04,
      aoMap: loadTex('/textures/armAO.webp', false),
      aoMapIntensity: 0.7,
      emissive: new THREE.Color(0x22140e),
      emissiveIntensity: 0.07,
      side: THREE.DoubleSide,
    });

    const rifleMat = new THREE.MeshStandardMaterial({
      name: 'Rifle',
      map: loadTex('/textures/Rifle_albedo.webp', true),
      normalMap: loadTex('/textures/Rifle_normal.webp', false),
      roughnessMap: loadTex('/textures/Rifle_roughness.webp', false),
      roughness: 0.85,
      metalnessMap: loadTex('/textures/Rifle_metallic.webp', false),
      metalness: 0.85,
      aoMap: loadTex('/textures/Rifle_AO.webp', false),
      aoMapIntensity: 0.8,
      emissive: new THREE.Color(0x0f172a),
      emissiveIntensity: 0.08,
    });

    const silencerMat = new THREE.MeshStandardMaterial({
      name: 'Silencer',
      map: loadTex('/textures/Silencer_albedo.webp', true),
      normalMap: loadTex('/textures/Silencer_normal.webp', false),
      roughnessMap: loadTex('/textures/Silencer_roughness.webp', false),
      roughness: 0.85,
      metalnessMap: loadTex('/textures/Silencer_metallic.webp', false),
      metalness: 0.85,
      emissive: new THREE.Color(0x0f172a),
      emissiveIntensity: 0.08,
    });

    // Opaque EOTech Housing (clean PBR finish without lossy JPEG emissive block bleed)
    const scopeMat = new THREE.MeshStandardMaterial({
      name: 'Scope',
      map: loadTex('/textures/Scope_albedo.webp', true),
      normalMap: loadTex('/textures/ACRSketchfab_Scope_Normal.tga.webp', false),
      roughnessMap: loadTex('/textures/Scope_roughness.webp', false),
      roughness: 0.82,
      metalnessMap: loadTex('/textures/Scope_metallic.webp', false),
      metalness: 0.85,
      emissive: new THREE.Color(0x0f172a),
      emissiveIntensity: 0.08,
      transparent: false,
      depthWrite: true,
    });

    // Crystal-Clear Anti-Reflective EOTech Optical Glass Lens (materialIndex 5)
    const scopeGlassMat = new THREE.MeshStandardMaterial({
      name: 'ScopeGlass',
      color: new THREE.Color(0x7dd3fc),
      roughness: 0.08,
      metalness: 0.1,
      transparent: true,
      opacity: 0.085,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.scopeGlassMatRef = scopeGlassMat;

    const pmagMat = new THREE.MeshStandardMaterial({
      name: 'Pmag',
      map: loadTex('/textures/Pmag_albedo.webp', true),
      normalMap: loadTex('/textures/Pmag_normal.webp', false),
      roughnessMap: loadTex('/textures/Pmag_roughness.webp', false),
      roughness: 0.85,
      metalnessMap: loadTex('/textures/Pmag_metallic.webp', false),
      metalness: 0.85,
      emissive: new THREE.Color(0x0f172a),
      emissiveIntensity: 0.08,
    });

    // 2. Intercept legacy embedded FBX paths (e.g. foregrip_normal.tga) so FBXLoader is warning-free
    const fbxManager = new THREE.LoadingManager();
    fbxManager.setURLModifier((url) => {
      if (url.endsWith('.fbx')) return url;
      return NEUTRAL_NORMAL_DATA_URI;
    });

    const loader = new FBXLoader(fbxManager);
    const clipsPromise: Promise<THREE.AnimationClip[] | null> = fetch('/source/Arm3_clips.json')
      .then((res) => (res.ok ? res.json() : null))
      .then((rawClips) =>
        Array.isArray(rawClips) ? rawClips.map((c) => THREE.AnimationClip.parse(c)) : null
      )
      .catch(() => null);

    loader.load(
      '/source/Arm3.fbx',
      (fbx) => {
        // Convert cm -> meters (0.01) and rotate 180° around Y so +Z rifle barrel faces -Z camera forward
        fbx.scale.setScalar(0.01);
        fbx.rotation.set(0, Math.PI, 0);

        let rifleBone: THREE.Object3D | null = null;
        fbx.traverse((child) => {
          if ((child as THREE.Bone).isBone && child.name === 'ACRRifle') {
            rifleBone = child;
          }
          const mesh = child as THREE.SkinnedMesh;
          if (!mesh.isMesh) return;

          // Prevent skinned meshes from disappearing when skeletal bones animate outside bind-pose bounds
          mesh.frustumCulled = false;
          mesh.castShadow = false;
          mesh.receiveShadow = false;

          const geom = mesh.geometry as THREE.BufferGeometry;
          if (geom && geom.attributes.uv && !geom.attributes.uv2) {
            geom.setAttribute('uv2', geom.attributes.uv);
          }

          if (mesh.name === 'arms') {
            mesh.material = armMat;
            // Rename SkinnedMesh so THREE.PropertyBinding never confuses a mesh with a skeletal Bone
            mesh.name = 'arms_Mesh';
          } else if (mesh.name === 'ACRRifle') {
            // Strip the pre-existing FBX reticle ring completely and keep only solid housing (2) + optical glass (5)
            this.partitionScopeGlassGeometry(geom);
            mesh.material = [
              rifleMat,     // 0: Rifle
              silencerMat,  // 1: Silencer
              scopeMat,     // 2: Scope Opaque Housing
              pmagMat,      // 3: Foregrip
              pmagMat,      // 4: Pmag
              scopeGlassMat // 5: Scope Optical Glass Panes (6 triangles)
            ];
            // CRITICAL: Rename the SkinnedMesh from 'ACRRifle' to 'ACRRifle_Mesh' before creating
            // THREE.AnimationMixer(fbx) so PropertyBinding.findNode(fbx, 'ACRRifle') binds
            // 'ACRRifle.position' and 'ACRRifle.quaternion' to the skeletal Bone 'ACRRifle' inside Armature!
            mesh.name = 'ACRRifle_Mesh';
          }
        });

        // Mount our crisp custom holographic crosshair inside the EOTech glass on the ACRRifle skeletal bone
        // so it moves, shakes, breathes, sways, and recoils 1:1 with the rifle on every animation frame
        if (rifleBone) {
          this.customReticleMesh = this.createCustomReticleMesh();
          (rifleBone as THREE.Object3D).add(this.customReticleMesh);
        }

        this.fbxModel = fbx;
        this.group.add(fbx);

        // 3. Initialize Skeletal AnimationMixer & Bind All 8 Synchronized Clips
        this.mixer = new THREE.AnimationMixer(fbx);
        const clipMap: Record<ClipKey, string> = {
          Idle: 'Arms_FPS_Anim_Idle',
          Walk: 'Arms_FPS_Anim_Walk',
          Run: 'Arms_FPS_Anim_Run',
          Shoot: 'Arms_FPS_Anim_Shoot',
          OneShot: 'Arms_FPS_Anim_OneShot',
          Reload: 'Arms_FPS_Anim_Reload_Fast',
          Draw: 'Arms_FPS_Anim_Draw',
          Inspect: 'Arms_FPS_Anim_rifle_inspect',
        };

        clipsPromise.then((syncedClips) => {
          const sourceClips = syncedClips && syncedClips.length > 0 ? syncedClips : fbx.animations;
          (Object.keys(clipMap) as ClipKey[]).forEach((key) => {
            const targetSuffix = clipMap[key];
            const clip = sourceClips.find((a) => a.name.includes(targetSuffix));
            if (clip && this.mixer) {
              const action = this.mixer.clipAction(clip);
              if (key === 'Idle' || key === 'Walk' || key === 'Run') {
                action.setLoop(THREE.LoopRepeat, Infinity);
              } else {
                action.setLoop(THREE.LoopOnce, 1);
                action.clampWhenFinished = true;
              }
              this.actions[key] = action;
            }
          });

          // Start with Draw animation automatically on spawn
          this.playDraw();
        });
      },
      undefined,
      (err) => {
        console.error('Failed to load Arm3.fbx:', err);
      }
    );
  }

  /**
   * Builds a high-resolution custom holographic reticle mesh aligned to the EOTech glass plane
   * inside the ACRRifle bone so it shakes, breathes, sways, and recoils directly with the rifle.
   */
  private createCustomReticleMesh(): THREE.Mesh {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const cx = size / 2;
    const cy = size / 2;

    ctx.clearRect(0, 0, size, size);

    // Subtle soft crimson-amber holographic glow behind crisp foreground reticle lines
    ctx.lineCap = 'round';
    ctx.shadowColor = 'rgba(255, 52, 24, 0.92)';
    ctx.shadowBlur = 12;

    // 1. Segmented 65-MOA outer tactical ring (4 crisp arcs)
    const ringRadius = 126;
    ctx.strokeStyle = 'rgba(255, 62, 30, 0.95)';
    ctx.lineWidth = 7;
    const arcGap = 0.24;
    for (let q = 0; q < 4; q++) {
      const startAngle = q * (Math.PI / 2) + arcGap;
      const endAngle = (q + 1) * (Math.PI / 2) - arcGap;
      ctx.beginPath();
      ctx.arc(cx, cy, ringRadius, startAngle, endAngle);
      ctx.stroke();
    }

    // 2. Crisp cardinal stadia ticks pointing toward center dot
    ctx.lineWidth = 6.5;
    const outerTick = 166;
    const innerTick = 78;
    const cardinals: [number, number][] = [
      [1, 0],
      [-1, 0],
      [0, -1],
      [0, 1],
    ];
    for (const [dx, dy] of cardinals) {
      ctx.beginPath();
      ctx.moveTo(cx + dx * outerTick, cy + dy * outerTick);
      ctx.lineTo(cx + dx * innerTick, cy + dy * innerTick);
      ctx.stroke();
    }

    // 3. Fine BDC elevation drop ticks along lower vertical stadia
    ctx.lineWidth = 4.5;
    for (const dropY of [42, 62]) {
      const halfW = dropY === 42 ? 12 : 8;
      ctx.beginPath();
      ctx.moveTo(cx - halfW, cy + dropY);
      ctx.lineTo(cx + halfW, cy + dropY);
      ctx.stroke();
    }

    // 4. Precision 1-MOA center aiming dot with hot core
    ctx.fillStyle = '#ff3b1f';
    ctx.beginPath();
    ctx.arc(cx, cy, 8.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.shadowBlur = 4;
    ctx.fillStyle = '#fff5f2';
    ctx.beginPath();
    ctx.arc(cx, cy, 3.8, 0, Math.PI * 2);
    ctx.fill();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.minFilter = THREE.LinearMipmapLinearFilter;

    const mat = new THREE.MeshBasicMaterial({
      name: 'CustomScopeReticle',
      map: tex,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.customReticleMat = mat;

    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.023, 0.023), mat);
    mesh.name = 'CustomScopeReticle';
    mesh.renderOrder = 4;
    mesh.frustumCulled = false;
    // Exact local transform inside ACRRifle bone placing the custom reticle inside the EOTech glass
    mesh.position.set(-0.00096, 0.32247, 0.00652);
    mesh.quaternion.set(0.00108, -0.9766, 0.215, -0.00469);
    return mesh;
  }

  /**
   * Completely removes the pre-existing 192-triangle FBX reticle ring from rendered groups and
   * cleanly separates only the 6 flat EOTech optical glass pane triangles (materialIndex 5)
   * from the opaque EOTech housing (materialIndex 2).
   */
  private partitionScopeGlassGeometry(geom: THREE.BufferGeometry): void {
    const scopeGroupIdx = geom.groups.findIndex((g) => g.materialIndex === 2);
    if (scopeGroupIdx === -1) return;

    const scopeGrp = geom.groups[scopeGroupIdx];
    const uvAttr = geom.attributes.uv;
    const posAttr = geom.attributes.position;
    if (!uvAttr || !posAttr) return;

    const startVert = scopeGrp.start;
    const countVert = scopeGrp.count;
    const numTris = Math.floor(countVert / 3);

    const opaqueTris: number[] = [];
    const reticleTris: number[] = [];
    const glassTris: number[] = [];

    const p0 = new THREE.Vector3();
    const p1 = new THREE.Vector3();
    const p2 = new THREE.Vector3();
    const tri = new THREE.Triangle();

    for (let t = 0; t < numTris; t++) {
      const base = startVert + t * 3;
      const uxc = (uvAttr.getX(base) + uvAttr.getX(base + 1) + uvAttr.getX(base + 2)) / 3;
      const uyc = (uvAttr.getY(base) + uvAttr.getY(base + 1) + uvAttr.getY(base + 2)) / 3;

      p0.fromBufferAttribute(posAttr, base);
      p1.fromBufferAttribute(posAttr, base + 1);
      p2.fromBufferAttribute(posAttr, base + 2);
      const area = tri.set(p0, p1, p2).getArea();

      const inGlassUV =
        (uxc > 0.44 && uxc < 0.56 && uyc > 0.34 && uyc < 0.42) ||
        (uxc > 0.90 && uyc > 0.53 && uyc < 0.62);

      if (inGlassUV && area > 1.0) {
        glassTris.push(t);
      } else if (uxc > 0.86 && uyc > 0.24 && uyc < 0.40) {
        reticleTris.push(t);
      } else {
        opaqueTris.push(t);
      }
    }

    if (glassTris.length === 0 && reticleTris.length === 0) return;

    // Pack opaque housing + optical glass first; omit pre-existing reticleTris from drawn groups
    const orderedTris = [...opaqueTris, ...glassTris, ...reticleTris];
    const attrNames = Object.keys(geom.attributes);

    for (const name of attrNames) {
      const attr = geom.attributes[name] as THREE.BufferAttribute;
      const itemSize = attr.itemSize;
      const arr = attr.array as Float32Array | Uint16Array | Int32Array;
      const sliceCopy = arr.slice(startVert * itemSize, (startVert + countVert) * itemSize);

      for (let dstTri = 0; dstTri < numTris; dstTri++) {
        const srcTri = orderedTris[dstTri];
        const srcOffset = srcTri * 3 * itemSize;
        const dstOffset = (startVert + dstTri * 3) * itemSize;
        for (let k = 0; k < 3 * itemSize; k++) {
          arr[dstOffset + k] = sliceCopy[srcOffset + k];
        }
      }
      attr.needsUpdate = true;
    }

    const opaqueCount = opaqueTris.length * 3;
    const glassCount = glassTris.length * 3;

    const newGroups: { start: number; count: number; materialIndex: number }[] = [
      { start: startVert, count: opaqueCount, materialIndex: 2 },
    ];
    if (glassCount > 0) {
      newGroups.push({
        start: startVert + opaqueCount,
        count: glassCount,
        materialIndex: 5,
      });
    }

    geom.groups.splice(scopeGroupIdx, 1, ...newGroups);
  }

  public getReticleWorldPosition(out: THREE.Vector3): boolean {
    if (!this.customReticleMesh) return false;
    this.group.updateMatrixWorld(true);
    this.customReticleMesh.getWorldPosition(out);
    return true;
  }

  private crossfadeTo(
    nextState: WeaponAnimState,
    clipKey: ClipKey,
    fadeDuration: number,
    timeScale = 1.0,
    forceRestart = false
  ): void {
    const nextAction = this.actions[clipKey];
    if (!nextAction) return;

    if (!forceRestart && this.currentAnimState === nextState && this.activeAction === nextAction) {
      nextAction.setEffectiveTimeScale(timeScale);
      return;
    }

    nextAction.enabled = true;
    nextAction.setEffectiveTimeScale(timeScale);
    nextAction.setEffectiveWeight(1.0);

    if (forceRestart || this.activeAction !== nextAction) {
      nextAction.reset();
    }

    if (this.activeAction && this.activeAction !== nextAction) {
      this.activeAction.crossFadeTo(nextAction, fadeDuration, false);
    }

    nextAction.play();
    this.activeAction = nextAction;
    this.currentAnimState = nextState;
  }

  public playDraw(): void {
    this.drawTimer = 0.567;
    this.shootAnimTimer = 0;
    this.inspectTimer = 0;
    this.crossfadeTo('DRAW', 'Draw', 0.06, 1.0, true);
  }

  public startInspect(): boolean {
    if (
      this.isReloading ||
      this.drawTimer > 0 ||
      this.shootAnimTimer > 0 ||
      this.isAds ||
      this.adsBlend > 0.2
    ) {
      return false;
    }
    this.inspectTimer = 2.65;
    this.crossfadeTo('INSPECT', 'Inspect', 0.16, 1.0, true);
    return true;
  }

  public setAds(active: boolean): void {
    this.isAds = active;
    if (active && this.inspectTimer > 0) {
      // Immediately cancel weapon inspect when entering ADS
      this.inspectTimer = 0;
    }
  }

  public onMouseMove(movementX: number, movementY: number): void {
    const swayScale = THREE.MathUtils.lerp(0.00018, 0.000055, this.adsBlend);
    this.swayX = THREE.MathUtils.clamp(this.swayX - movementX * swayScale, -0.018, 0.018);
    this.swayY = THREE.MathUtils.clamp(this.swayY + movementY * swayScale, -0.018, 0.018);
  }

  public reset(): void {
    this.magAmmo = this.maxMagAmmo;
    this.reserveAmmo = 90;
    this.isReloading = false;
    this.reloadTimer = 0;
    this.fireCooldown = 0;
    this.timeSinceLastShot = 1.0;
    this.recoilZ = 0;
    this.recoilRotX = 0;
    this.gunShakeX = 0;
    this.gunShakeY = 0;
    this.gunShakeRoll = 0;
    this.adsBobTime = 0;
    this.swayX = 0;
    this.swayY = 0;
    this.isAds = false;
    this.adsBlend = 0;
    this.scopeZoomIndex = 0;
    this.muzzleFlashTimer = 0;
    this.muzzleSprite.visible = false;
    this.muzzleSideFlash.visible = false;
    this.muzzleLight.intensity = 0;
    this.playDraw();
  }

  public startReload(audio: AudioManager): boolean {
    if (this.isReloading || this.magAmmo >= this.maxMagAmmo || this.reserveAmmo <= 0) {
      return false;
    }
    this.isReloading = true;
    this.reloadTimer = 0;
    this.inspectTimer = 0;
    this.shootAnimTimer = 0;
    this.drawTimer = 0;
    this.crossfadeTo('RELOAD', 'Reload', 0.14, 1.0, true);
    audio.playReload();
    return true;
  }

  public tryFire(audio: AudioManager): boolean {
    if (this.isReloading || this.drawTimer > 0.12) return false;
    if (this.fireCooldown > 0) return false;

    if (this.magAmmo <= 0) {
      this.fireCooldown = 0.25;
      audio.playEmptyClick();
      this.startReload(audio);
      return false;
    }

    this.magAmmo--;
    this.fireCooldown += this.fireInterval;

    // Cancel inspect or draw tail immediately on shot
    this.inspectTimer = 0;
    this.drawTimer = 0;

    // Adaptive Firing Animation:
    // Single tap / first shot of a burst uses OneShot (0.234s); sustained full-auto uses Shoot (0.150s)
    const isRapidAuto = this.timeSinceLastShot < 0.22;
    this.timeSinceLastShot = 0;

    if (isRapidAuto && this.actions.Shoot) {
      this.shootAnimTimer = 0.145;
      this.crossfadeTo('SHOOT', 'Shoot', 0.03, 1.15, true);
    } else if (this.actions.OneShot) {
      this.shootAnimTimer = 0.21;
      this.crossfadeTo('SHOOT', 'OneShot', 0.04, 1.08, true);
    }

    // Physical recoil & directional gun shake impulse mapped directly to custom scope reticle
    const adsRecoilZFactor = THREE.MathUtils.lerp(1.0, 0.45, this.adsBlend);
    const adsRecoilPitchFactor = THREE.MathUtils.lerp(1.0, 0.24, this.adsBlend);
    this.recoilZ = 0.022 * adsRecoilZFactor;
    this.recoilRotX = 0.032 * adsRecoilPitchFactor;

    const shakeScale = THREE.MathUtils.lerp(1.0, 0.42, this.adsBlend);
    this.gunShakeX = THREE.MathUtils.clamp(
      this.gunShakeX + (Math.random() - 0.5) * 0.0028 * shakeScale,
      -0.0045,
      0.0045
    );
    this.gunShakeY = THREE.MathUtils.clamp(
      this.gunShakeY + (0.0009 + Math.random() * 0.0014) * shakeScale,
      -0.004,
      0.0045
    );
    this.gunShakeRoll = THREE.MathUtils.clamp(
      this.gunShakeRoll + (Math.random() - 0.5) * 0.024 * shakeScale,
      -0.035,
      0.035
    );

    // Muzzle flash aligned with the ACR suppressor tip
    this.muzzleFlashTimer = 0.042;
    this.muzzleSprite.visible = true;
    this.muzzleSideFlash.visible = true;
    this.muzzleSprite.material.rotation = Math.random() * Math.PI * 2;
    this.muzzleSideFlash.rotation.z = (Math.random() - 0.5) * 0.4;
    const scale = (0.28 + Math.random() * 0.12) * THREE.MathUtils.lerp(1.0, 0.65, this.adsBlend);
    this.muzzleSprite.scale.set(scale, scale, 1);
    this.muzzleLight.intensity = 4.8;

    audio.playShoot();

    if (this.magAmmo === 0 && this.reserveAmmo > 0) {
      setTimeout(() => {
        if (this.magAmmo === 0 && !this.isReloading) {
          this.startReload(audio);
        }
      }, 150);
    }

    return true;
  }

  public update(dt: number, isMoving: boolean, isSprinting: boolean, isGrounded: boolean): void {
    this.timeSinceLastShot += dt;

    // Let the cooldown go up to one frame negative so the leftover time carries
    // into the next shot. Without this, every shot waits for a whole frame
    // boundary and the fire rate drops on low frame rates (8.6 rps at 60 fps
    // but only 6.7 at 20 fps).
    this.fireCooldown = Math.max(-dt, this.fireCooldown - dt);

    if (this.drawTimer > 0) {
      this.drawTimer = Math.max(0, this.drawTimer - dt);
    }

    if (this.shootAnimTimer > 0) {
      this.shootAnimTimer = Math.max(0, this.shootAnimTimer - dt);
    }

    if (this.inspectTimer > 0) {
      if (isSprinting || this.isAds) {
        this.inspectTimer = 0;
      } else {
        this.inspectTimer = Math.max(0, this.inspectTimer - dt);
      }
    }

    if (this.muzzleFlashTimer > 0) {
      this.muzzleFlashTimer -= dt;
      if (this.muzzleFlashTimer <= 0) {
        this.muzzleSprite.visible = false;
        this.muzzleSideFlash.visible = false;
        this.muzzleLight.intensity = 0;
      }
    }

    // Handle Reload Progression (1.65s fast reload)
    if (this.isReloading) {
      this.reloadTimer += dt;
      if (this.reloadTimer >= this.reloadDuration) {
        const needed = this.maxMagAmmo - this.magAmmo;
        const transfer = Math.min(needed, this.reserveAmmo);
        this.magAmmo += transfer;
        this.reserveAmmo -= transfer;
        this.isReloading = false;
        this.reloadTimer = 0;
      }
    }

    // Smooth Scope ADS blend (disabled during reload, draw, or sprint)
    const canAds = this.isAds && !this.isReloading && this.drawTimer <= 0 && !isSprinting;
    this.adsBlend = THREE.MathUtils.damp(this.adsBlend, canAds ? 1.0 : 0.0, 14, dt);

    // Subtle sapphire glass clarity & luminous custom holographic reticle response when scoped
    if (this.scopeGlassMatRef) {
      this.scopeGlassMatRef.opacity = THREE.MathUtils.lerp(0.085, 0.04, this.adsBlend);
    }
    if (this.customReticleMat) {
      this.customReticleMat.opacity = THREE.MathUtils.lerp(0.84, 0.98, this.adsBlend);
    }

    // Update Muzzle Flash position between Hip-Fire and ADS suppressor tip
    this.muzzleSprite.position.lerpVectors(this.hipMuzzlePos, this.adsMuzzlePos, this.adsBlend);
    this.muzzleSideFlash.position.copy(this.muzzleSprite.position);
    this.muzzleLight.position.copy(this.muzzleSprite.position);

    // Select Skeletal Animation State when no high-priority one-shot clip is active
    if (
      this.drawTimer <= 0 &&
      !this.isReloading &&
      this.shootAnimTimer <= 0 &&
      this.inspectTimer <= 0
    ) {
      if (this.adsBlend > 0.45) {
        // Natural gentle breathing & movement sway while scoped so custom reticle rides the gun motion
        this.crossfadeTo('IDLE', 'Idle', 0.16, isMoving ? 0.65 : 0.38);
      } else if (isMoving && isGrounded) {
        if (isSprinting) {
          this.crossfadeTo('RUN', 'Run', 0.18, 1.0);
        } else {
          this.crossfadeTo('WALK', 'Walk', 0.18, 1.0);
        }
      } else {
        this.crossfadeTo('IDLE', 'Idle', 0.2, 1.0);
      }
    }

    if (this.mixer) {
      this.mixer.update(dt);
    }

    // Procedural ADS walk/idle micro-bob + damped recoil, gun shake & mouse look sway
    if (isMoving && isGrounded) {
      this.adsBobTime += dt * (isSprinting ? 11.5 : 8.2);
    } else {
      this.adsBobTime += dt * 1.9;
    }
    const bobAmp = (isMoving && isGrounded ? 0.0014 : 0.00035) * this.adsBlend;
    const bobX = Math.cos(this.adsBobTime * 0.5) * bobAmp;
    const bobY = Math.abs(Math.sin(this.adsBobTime)) * bobAmp * 0.75;

    this.recoilZ = THREE.MathUtils.damp(this.recoilZ, 0, 18, dt);
    this.recoilRotX = THREE.MathUtils.damp(this.recoilRotX, 0, 16, dt);
    this.gunShakeX = THREE.MathUtils.damp(this.gunShakeX, 0, 18, dt);
    this.gunShakeY = THREE.MathUtils.damp(this.gunShakeY, 0, 18, dt);
    this.gunShakeRoll = THREE.MathUtils.damp(this.gunShakeRoll, 0, 16, dt);
    this.swayX = THREE.MathUtils.damp(this.swayX, 0, 11, dt);
    this.swayY = THREE.MathUtils.damp(this.swayY, 0, 11, dt);

    // Interpolate base viewmodel transform between Hip-Fire and EOTech ADS
    const baseX = THREE.MathUtils.lerp(this.hipPos.x, this.adsPos.x, this.adsBlend);
    const baseY = THREE.MathUtils.lerp(this.hipPos.y, this.adsPos.y, this.adsBlend);
    const baseZ = THREE.MathUtils.lerp(this.hipPos.z, this.adsPos.z, this.adsBlend);

    const rotX = THREE.MathUtils.lerp(this.hipRot.x, this.adsRot.x, this.adsBlend);
    const rotY = THREE.MathUtils.lerp(this.hipRot.y, this.adsRot.y, this.adsBlend);
    const rotZ = THREE.MathUtils.lerp(this.hipRot.z, this.adsRot.z, this.adsBlend);

    this.group.position.set(
      baseX + this.swayX + this.gunShakeX + bobX,
      baseY + this.swayY + this.gunShakeY + bobY,
      baseZ + this.recoilZ
    );
    this.group.rotation.set(
      rotX + this.recoilRotX + this.swayY * 0.8 + this.gunShakeY * 2.2,
      rotY + this.swayX * 0.8 - this.gunShakeX * 2.4,
      rotZ - this.swayX * 1.1 + this.gunShakeRoll
    );
  }
}


// 4. ENEMY OPERATOR: see ./Enemy.ts (model, rig, animation and AI)

// ============================================================================
// 5. PICKUP MANAGER (8 Landmark Pads with 60s Respawn + Combat Drops)
// ============================================================================
export interface PickupItem {
  id: number;
  group: THREE.Group;
  type: 'health' | 'ammo';
  position: THREE.Vector3;
  baseY: number;
  phase: number;
  active: boolean;
  isFixedPad: boolean;
  respawnTimer: number;
}

export class PickupManager {
  public pickups: PickupItem[] = [];
  private scene: THREE.Scene;
  private nextPickupId = 1;
  private pendingClaims = new Map<number, number>();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
  }

  public reset(map: MossyHollowMap): void {
    for (const p of this.pickups) {
      this.scene.remove(p.group);
    }
    this.pickups = [];
    this.nextPickupId = 1;
    this.pendingClaims.clear();

    // 4 Fixed Health Packs (Outpost, Lake Dock, North Forest Hut, West Stone Hut)
    for (const pad of CONFIG.HEALTH_PADS) {
      const y = map.getSupportHeightAt(pad.x, pad.z, 15);
      this.createPickup('health', new THREE.Vector3(pad.x, y, pad.z), true);
    }

    // 4 Fixed Ammo Boxes (River Bridge, Road Midpoint, Watchtower Base, SW Meadow)
    for (const pad of CONFIG.AMMO_PADS) {
      const y = map.getSupportHeightAt(pad.x, pad.z, 15);
      this.createPickup('ammo', new THREE.Vector3(pad.x, y, pad.z), true);
    }
  }

  public createPickup(
    type: 'health' | 'ammo',
    groundPos: THREE.Vector3,
    isFixedPad = false,
    id?: number
  ): PickupItem {
    const itemId = id ?? this.nextPickupId++;
    if (itemId >= this.nextPickupId) {
      this.nextPickupId = itemId + 1;
    }

    const group = new THREE.Group();
    const baseY = groundPos.y + 0.48;
    group.position.set(groundPos.x, baseY, groundPos.z);

    if (type === 'health') {
      const boxMat = new THREE.MeshStandardMaterial({
        color: 0xf8fafc,
        roughness: 0.3,
        metalness: 0.2,
      });
      const crossMat = new THREE.MeshStandardMaterial({
        color: 0x10b981,
        emissive: 0x059669,
        emissiveIntensity: 0.6,
        roughness: 0.25,
      });
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.48, 0.48), boxMat);
      const crossH = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.12, 0.52), crossMat);
      const crossV = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.34, 0.52), crossMat);
      group.add(base, crossH, crossV);
    } else {
      const caseMat = new THREE.MeshStandardMaterial({
        color: 0xd97706,
        roughness: 0.45,
        metalness: 0.65,
      });
      const strapMat = new THREE.MeshStandardMaterial({
        color: 0xfef08a,
        emissive: 0xf59e0b,
        emissiveIntensity: 0.45,
        roughness: 0.3,
      });
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.44, 0.44), caseMat);
      const strap1 = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.48, 0.48), strapMat);
      strap1.position.x = -0.18;
      const strap2 = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.48, 0.48), strapMat);
      strap2.position.x = 0.18;
      group.add(base, strap1, strap2);
    }

    this.scene.add(group);
    const item: PickupItem = {
      id: itemId,
      group,
      type,
      position: new THREE.Vector3(groundPos.x, baseY, groundPos.z),
      baseY,
      phase: Math.random() * Math.PI * 2,
      active: true,
      isFixedPad,
      respawnTimer: 0,
    };
    this.pickups.push(item);
    return item;
  }

  public exportNetworkState(): NetPickupItem[] {
    return this.pickups.map((p) => ({
      id: p.id,
      type: p.type,
      x: p.position.x,
      y: p.baseY - 0.48,
      z: p.position.z,
      active: p.active,
    }));
  }

  public applyNetworkState(items: NetPickupItem[]): void {
    const incomingIds = new Set<number>();
    for (const item of items) {
      incomingIds.add(item.id);
    }

    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const p = this.pickups[i];
      if (!incomingIds.has(p.id)) {
        this.scene.remove(p.group);
        this.pickups.splice(i, 1);
      }
    }

    for (const item of items) {
      let existing = this.pickups.find((p) => p.id === item.id);
      if (!existing) {
        existing = this.createPickup(
          item.type,
          new THREE.Vector3(item.x, item.y, item.z),
          item.id <= 8,
          item.id
        );
      } else {
        existing.baseY = item.y + 0.48;
        existing.position.set(item.x, existing.baseY, item.z);
        existing.group.position.x = item.x;
        existing.group.position.z = item.z;
      }
      if (item.active) {
        this.pendingClaims.delete(item.id);
      }
      existing.active = item.active;
      existing.group.visible = item.active;
    }
  }

  public claimById(pickupId: number): 'health' | 'ammo' | null {
    const idx = this.pickups.findIndex((p) => p.id === pickupId && p.active);
    if (idx === -1) return null;
    const type = this.pickups[idx].type;
    this.consumePickup(idx);
    return type;
  }

  public update(
    dt: number,
    player: Player,
    weapon: Weapon,
    audio: AudioManager,
    options?: {
      canPickUp?: boolean;
      isGuest?: boolean;
      onGuestClaim?: (pickupId: number, type: 'health' | 'ammo') => void;
    }
  ): boolean {
    const canPickUp = options?.canPickUp ?? true;
    const isGuest = options?.isGuest ?? false;
    let changed = false;

    for (const [id, timer] of this.pendingClaims) {
      const next = timer - dt;
      if (next <= 0) this.pendingClaims.delete(id);
      else this.pendingClaims.set(id, next);
    }

    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const p = this.pickups[i];

      if (!p.active) {
        if (!isGuest && p.isFixedPad) {
          p.respawnTimer -= dt;
          if (p.respawnTimer <= 0) {
            p.active = true;
            p.group.visible = true;
            changed = true;
          }
        }
        continue;
      }

      p.phase += dt * 3.0;
      p.group.rotation.y += dt * 1.8;
      p.group.position.y = p.baseY + Math.sin(p.phase) * 0.12;

      if (!canPickUp) continue;

      const dx = player.position.x - p.position.x;
      const dy = player.position.y - p.baseY;
      const dz = player.position.z - p.position.z;
      const distSq = dx * dx + dy * dy * 0.3 + dz * dz;

      if (distSq < 2.6) {
        const needsHealth = p.type === 'health' && player.hp < player.maxHp;
        const needsAmmo = p.type === 'ammo' && weapon.reserveAmmo < 210;
        if (!needsHealth && !needsAmmo) continue;

        if (isGuest) {
          if (this.pendingClaims.has(p.id)) continue;
          this.pendingClaims.set(p.id, 0.75);
          if (needsHealth) {
            player.hp = Math.min(player.maxHp, player.hp + 30);
            audio.playPickup(true);
          } else {
            weapon.reserveAmmo = Math.min(210, weapon.reserveAmmo + 30);
            audio.playPickup(false);
          }
          p.active = false;
          p.group.visible = false;
          options?.onGuestClaim?.(p.id, p.type);
          continue;
        }

        if (needsHealth) {
          player.hp = Math.min(player.maxHp, player.hp + 30);
          audio.playPickup(true);
          this.consumePickup(i);
          changed = true;
        } else {
          weapon.reserveAmmo = Math.min(210, weapon.reserveAmmo + 30);
          audio.playPickup(false);
          this.consumePickup(i);
          changed = true;
        }
      }
    }
    return changed;
  }

  private consumePickup(index: number): void {
    const p = this.pickups[index];
    if (p.isFixedPad) {
      // Respawn after 60 seconds
      p.active = false;
      p.group.visible = false;
      p.respawnTimer = CONFIG.PICKUP_RESPAWN_TIME;
    } else {
      this.scene.remove(p.group);
      this.pickups.splice(index, 1);
    }
  }
}

// ============================================================================
// 6. OBJECT POOLS (Sparks, Decals, Shell Casings, Tracers, Smoke Plumes, Water Ripples)
// ============================================================================
interface SparkParticle {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  life: number;
  maxLife: number;
  active: boolean;
}

interface ImpactDecal {
  mesh: THREE.Mesh;
  life: number;
  active: boolean;
}

interface ShellCasing {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  angVel: THREE.Vector3;
  life: number;
  maxLife: number;
  bounced: boolean;
  active: boolean;
}

interface BulletTracer {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
  active: boolean;
}

interface SmokePuff {
  sprite: THREE.Sprite;
  velocity: THREE.Vector3;
  life: number;
  maxLife: number;
  startScale: number;
  endScale: number;
  active: boolean;
}

interface WaterRipple {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
  maxScale: number;
  active: boolean;
}

// ============================================================================
// 7. MAIN GAME ENGINE
// ============================================================================
export class FpsGameEngine {
  private container: HTMLElement;
  private onHudUpdate: (snapshot: HudSnapshot) => void;

  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private viewmodelScene: THREE.Scene;
  private viewmodelCamera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private dirLight!: THREE.DirectionalLight;
  private vmDirLight!: THREE.DirectionalLight;
  private isSoftwareGl: boolean;
  private clock = new THREE.Clock();

  public audio = new AudioManager();
  public player = new Player();
  public weapon: Weapon;
  public pickupManager: PickupManager;
  public map!: MossyHollowMap;
  public enemies: Enemy[] = [];

  public state: GameState = 'START';
  public isGenerating = true;
  public generationProgress = 0;
  public seed = CONFIG.SEED;
  public quality: QualityPreset = 'HIGH';
  public debugMode = false;

  public wave = 1;
  public score = 0;
  public kills = 0;
  public headshots = 0;

  private fps = 60;
  private frameCounter = 0;
  private fpsAccum = 0;

  private waveIntermissionTimer = 0;
  private waveBannerTimer = 0;
  private waveBannerText: string | null = null;

  private keys: Record<string, boolean> = {};
  private isMouseDown = false;

  private sparkPool: SparkParticle[] = [];
  private decalPool: ImpactDecal[] = [];
  private decalIndex = 0;
  private shellPool: ShellCasing[] = [];
  private shellIndex = 0;
  private tracerPool: BulletTracer[] = [];
  private tracerIndex = 0;
  private smokePool: SmokePuff[] = [];
  private smokeIndex = 0;
  private ripplePool: WaterRipple[] = [];
  private rippleIndex = 0;

  private floatingDamages: {
    id: number;
    worldPos: THREE.Vector3;
    amount: number;
    isHeadshot: boolean;
    age: number;
  }[] = [];
  private nextDamageId = 1;

  private hitMarkerTimer = 0;
  private hitMarkerHeadshot = false;
  private damageFlash = 0;
  private lastAttackerPos: THREE.Vector3 | null = null;
  private damageAngleTimer = 0;

  private raycaster = new THREE.Raycaster();
  private post!: PostFX;
  private readonly resScaler = new ResolutionScaler();
  private basePixelRatio = 1;
  private skyEnvTarget: THREE.WebGLRenderTarget | null = null;
  /** Once the player picks a preset, the engine never changes it on its own. */
  private userPickedQuality = false;
  private assetsLoaded = 0;
  private assetsTotal = 0;
  private loadStartTime = 0;
  private loadingDone = false;
  public deaths = 0;
  private spawnProtection = 0;
  private killFeed: { id: number; headshot: boolean; points: number; time: number; label?: string }[] = [];
  private nextKillId = 1;
  private lastAttackerRole: string | null = null;
  /** Field of view at 1x (no scope), from settings */
  private baseFov = 75;
  public aimAssist = true;
  private adsSnapTimer = 0;

  // Dual-mode 2-player multiplayer state
  public gameMode: GameMode = 'SOLO';
  public peerSession = new PeerSession();
  public remotePlayer: RemotePlayer | null = null;
  private targetKills = 10;
  private matchWinner: 'host' | 'guest' | 'draw' | 'coop_defeat' | null = null;
  private peerHp = 100;
  private peerAlive = false;
  private peerKills = 0;
  private peerDeaths = 0;
  private peerScore = 0;
  private peerSpawnProtection = 0;
  private prevPeerDeaths = 0;
  private lastPvpHitWasHeadshot = false;
  private playerStateSendAccum = 0;
  private enemyStateSendAccum = 0;
  private pendingPickupSync: NetPickupItem[] | null = null;
  private latestPeerState: NetPlayerState | null = null;
  private helloWaiter: {
    resolve: (msg: Extract<NetAppMessage, { kind: 'hello' }>) => void;
    reject: (err: Error) => void;
    timer: number;
  } | null = null;
  private mapReadyWaiters: Array<() => void> = [];
  private unsubPeerStatus: (() => void) | null = null;

  /** Loading screen stays until the map exists and assets loaded (25 s cap for slow networks). */
  private isLoadingScreen(): boolean {
    if (this.loadingDone) return false;
    const assetsReady = this.assetsTotal === 0 || this.assetsLoaded >= this.assetsTotal;
    const timedOut = performance.now() - this.loadStartTime > 25000;
    if (!this.isGenerating && this.map && (assetsReady || timedOut)) {
      this.loadingDone = true;
      return false;
    }
    return true;
  }

  /** Player-facing settings (sensitivity, FOV, audio, quality). */
  public applySettings(s: {
    sensitivity: number;
    adsSensitivity: number;
    invertY: boolean;
    aimAssist?: boolean;
    touchLookSensitivity?: number;
    touchAdsSensitivity?: number;
    fov: number;
    masterVolume: number;
    ambienceVolume: number;
    quality: QualityPreset | 'AUTO';
  }): void {
    this.player.sensitivityMul = s.sensitivity;
    this.player.adsSensitivityMul = s.adsSensitivity;
    if (typeof s.touchLookSensitivity === 'number') {
      this.player.touchSensitivityMul = THREE.MathUtils.clamp(s.touchLookSensitivity, 0.2, 4);
    }
    if (typeof s.touchAdsSensitivity === 'number') {
      this.player.touchAdsSensitivityMul = THREE.MathUtils.clamp(s.touchAdsSensitivity, 0.2, 2);
    }
    this.player.invertY = s.invertY;
    if (typeof s.aimAssist === 'boolean') {
      this.aimAssist = s.aimAssist;
      if (!s.aimAssist) this.adsSnapTimer = 0;
    }
    this.baseFov = THREE.MathUtils.clamp(s.fov, 60, 105);
    this.player.baseFov = this.baseFov;
    this.audio.setVolumes(s.masterVolume, s.ambienceVolume);
    if (s.quality === 'AUTO') {
      this.userPickedQuality = false;
    } else if (s.quality !== this.quality || !this.userPickedQuality) {
      this.setQuality(s.quality);
    }
    this.emitHud();
  }

  /** Back on your feet at the spawn point, same wave, 3 s of spawn protection. */
  public respawnPlayer(): void {
    if (this.state !== 'GAMEOVER' || this.matchWinner !== null) return;
    this.audio.init();
    this.placePlayerForRespawn();
    this.weapon.reset();
    this.isRmbDown = false;
    this.isScopeToggled = false;
    this.damageFlash = 0;
    this.lastAttackerPos = null;
    this.spawnProtection = 3;
    this.state = 'PLAYING';
    this.clock.getDelta();
    this.audio.playPlayerSpawn(true);
    if (this.gameMode !== 'SOLO' && this.peerSession.isConnected) {
      this.peerSession.sendEvent({
        kind: 'playerRespawn',
        x: this.player.position.x,
        y: this.player.position.y,
        z: this.player.position.z,
      });
      this.sendPlayerStateNow();
    }
    if (this.lastInputDevice === 'mouse' && !this.isModalActive) this.requestPointerLock();
    this.emitHud();
  }

  /** Abandon the match and return to the title screen. */
  public quitToMenu(): void {
    if (this.gameMode !== 'SOLO' || this.peerSession.role !== 'offline') {
      this.leaveOnlineGame();
      return;
    }
    for (const e of this.enemies) e.dispose(this.scene);
    this.enemies = [];
    Enemy.resetSquad();
    this.state = 'START';
    this.keys = {};
    this.isMouseDown = false;
    this.clearScopeInput();
    if (document.pointerLockElement) document.exitPointerLock();
    this.emitHud();
  }

  // ==========================================================================
  // ONLINE MULTIPLAYER LIFECYCLE (COOP_WAVES & PVP_1V1)
  // ==========================================================================

  private initPeerSessionHandlers(): void {
    this.unsubPeerStatus = this.peerSession.subscribeStatus(() => {
      if (!this.isDisposed) this.emitHud();
    });
    this.peerSession.setHandlers({
      onMessage: (msg) => {
        this.handleNetMessage(msg);
      },
      onConnected: (role) => {
        this.handlePeerConnected(role);
      },
      onDisconnected: (reason) => {
        this.handlePeerDisconnected(reason);
      },
      onPing: () => {
        if (!this.isDisposed && this.state !== 'START') this.emitHud();
      },
    });
  }

  private getRemoteInitialSpawn(): THREE.Vector3 {
    const spot =
      this.gameMode === 'PVP_1V1'
        ? this.peerSession.role === 'host'
          ? MAP_LANDMARKS[6]
          : CONFIG.PLAYER_SPAWN
        : { x: CONFIG.PLAYER_SPAWN.x + 2.5, z: CONFIG.PLAYER_SPAWN.z };
    const y = this.map ? this.map.getSupportHeightAt(spot.x, spot.z, 10) : 0;
    return new THREE.Vector3(spot.x, y + PLAYER_EYE_HEIGHT, spot.z);
  }

  private placePlayerAtLandmark(x: number, z: number, yaw: number): void {
    this.player.reset(this.map);
    const groundY = this.map.getSupportHeightAt(x, z, 15);
    this.player.position.set(x, groundY + this.player.eyeHeight, z);
    this.player.yaw = yaw;
    this.player.pitch = 0;
    this.player.recoilPitch = 0;
  }

  private placePlayerForInitialSpawn(): void {
    if (this.gameMode === 'PVP_1V1') {
      if (this.peerSession.role === 'guest') {
        const northHut = MAP_LANDMARKS[6];
        this.placePlayerAtLandmark(northHut.x, northHut.z, Math.atan2(northHut.x, northHut.z));
      } else {
        this.placePlayerAtLandmark(CONFIG.PLAYER_SPAWN.x, CONFIG.PLAYER_SPAWN.z, 0);
      }
      return;
    }
    if (this.gameMode === 'COOP_WAVES' && this.peerSession.role === 'guest') {
      this.placePlayerAtLandmark(CONFIG.PLAYER_SPAWN.x + 2.5, CONFIG.PLAYER_SPAWN.z, 0);
      return;
    }
    this.player.reset(this.map);
  }

  private placePlayerForRespawn(): void {
    if (this.gameMode === 'PVP_1V1' && this.remotePlayer) {
      const rx = this.remotePlayer.group.position.x;
      const rz = this.remotePlayer.group.position.z;
      let best = MAP_LANDMARKS[0];
      let bestDistSq = -1;
      for (const lm of MAP_LANDMARKS) {
        const dx = lm.x - rx;
        const dz = lm.z - rz;
        const dSq = dx * dx + dz * dz;
        if (dSq > bestDistSq) {
          bestDistSq = dSq;
          best = lm;
        }
      }
      const yaw = Math.atan2(best.x, best.z);
      this.placePlayerAtLandmark(best.x, best.z, yaw);
      return;
    }
    this.placePlayerForInitialSpawn();
  }

  private spawnRemotePlayerAvatar(): void {
    if (this.remotePlayer) {
      this.remotePlayer.dispose(this.scene);
      this.remotePlayer = null;
    }
    this.remotePlayer = new RemotePlayer(this.scene, this.getRemoteInitialSpawn(), this.isSoftwareGl);
    if (this.latestPeerState) {
      this.remotePlayer.applySnapshot(this.latestPeerState);
      this.latestPeerState = null;
    }
  }

  private resetPeerCounters(): void {
    this.peerHp = 100;
    this.peerAlive = false;
    this.peerKills = 0;
    this.peerDeaths = 0;
    this.peerScore = 0;
    this.peerSpawnProtection = 0;
    this.prevPeerDeaths = 0;
    this.lastPvpHitWasHeadshot = false;
    this.latestPeerState = null;
  }

  private rejectHelloWaiter(err: Error): void {
    if (!this.helloWaiter) return;
    clearTimeout(this.helloWaiter.timer);
    const { reject } = this.helloWaiter;
    this.helloWaiter = null;
    reject(err);
  }

  public async hostOnlineGame(mode: 'COOP_WAVES' | 'PVP_1V1', targetKills = 10): Promise<string> {
    this.audio.init();
    this.rejectHelloWaiter(new Error('Starting a new hosted match.'));
    if (this.remotePlayer) {
      this.remotePlayer.dispose(this.scene);
      this.remotePlayer = null;
    }
    this.pendingPickupSync = null;
    this.gameMode = mode;
    this.targetKills = Math.max(1, Math.floor(targetKills));
    this.matchWinner = null;
    this.resetPeerCounters();

    const nextSeed = Math.floor(1000 + Math.random() * 90000);
    await this.ensureMapSeed(nextSeed);

    const code = await this.peerSession.host();
    if (this.isDisposed) return code;

    this.state = 'PLAYING';
    this.resetMatch();
    this.clock.getDelta();
    this.audio.playPlayerSpawn(false);
    if (this.lastInputDevice === 'mouse' && !this.isModalActive) {
      this.requestPointerLock();
    }
    this.emitHud();
    return code;
  }

  public async joinOnlineGame(roomCode: string): Promise<void> {
    this.audio.init();
    this.rejectHelloWaiter(new Error('Joining a new match.'));
    if (this.remotePlayer) {
      this.remotePlayer.dispose(this.scene);
      this.remotePlayer = null;
    }
    this.pendingPickupSync = null;
    this.matchWinner = null;
    this.resetPeerCounters();

    const helloPromise = new Promise<Extract<NetAppMessage, { kind: 'hello' }>>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        if (this.helloWaiter) {
          this.helloWaiter = null;
          reject(new Error('Timed out waiting for host match setup.'));
        }
      }, 15000);
      this.helloWaiter = { resolve, reject, timer };
    });

    try {
      await this.peerSession.join(roomCode);
      const hello = await helloPromise;
      if (this.isDisposed) return;

      this.gameMode = hello.mode;
      this.targetKills = hello.targetKills;
      this.matchWinner = null;

      await this.ensureMapSeed(hello.seed);
      if (this.isDisposed) return;

      this.state = 'PLAYING';
      this.resetMatch();
      this.wave = hello.wave;

      if (this.pendingPickupSync) {
        this.pickupManager.applyNetworkState(this.pendingPickupSync);
        this.pendingPickupSync = null;
      }

      this.spawnRemotePlayerAvatar();
      this.peerAlive = true;
      this.peerHp = 100;
      this.clock.getDelta();
      this.audio.playPlayerSpawn(false);
      this.sendPlayerStateNow();
      if (this.lastInputDevice === 'mouse' && !this.isModalActive) {
        this.requestPointerLock();
      }
      this.emitHud();
    } catch (err) {
      this.rejectHelloWaiter(err instanceof Error ? err : new Error(String(err)));
      this.peerSession.dispose();
      this.gameMode = 'SOLO';
      this.emitHud();
      throw err;
    }
  }

  public leaveOnlineGame(): void {
    this.rejectHelloWaiter(new Error('Left online game.'));
    this.peerSession.dispose();
    if (this.remotePlayer) {
      this.remotePlayer.dispose(this.scene);
      this.remotePlayer = null;
    }
    for (const e of this.enemies) e.dispose(this.scene);
    this.enemies = [];
    Enemy.resetSquad();
    this.pendingPickupSync = null;
    this.gameMode = 'SOLO';
    this.targetKills = 10;
    this.matchWinner = null;
    this.resetPeerCounters();
    this.state = 'START';
    this.keys = {};
    this.isMouseDown = false;
    this.clearScopeInput();
    if (document.pointerLockElement) document.exitPointerLock();
    this.emitHud();
  }

  public rematchOnlineGame(): void {
    if (this.gameMode === 'SOLO') {
      this.restartGame();
      return;
    }
    if (!this.peerSession.isConnected) return;

    this.audio.init();
    this.matchWinner = null;
    this.resetPeerCounters();
    if (this.remotePlayer) {
      this.remotePlayer.dispose(this.scene);
      this.remotePlayer = null;
    }

    this.state = 'PLAYING';
    this.resetMatch();
    this.spawnRemotePlayerAvatar();
    this.peerAlive = true;
    this.peerHp = 100;
    this.clock.getDelta();
    this.audio.playPlayerSpawn(false);

    this.peerSession.sendEvent({
      kind: 'rematch',
      mode: this.gameMode,
      seed: this.seed,
      targetKills: this.targetKills,
    });
    if (this.peerSession.role === 'host') {
      this.sendPickupSyncNow();
      if (this.gameMode === 'COOP_WAVES') {
        this.sendEnemyStateNow();
      }
    }
    this.sendPlayerStateNow();
    if (this.lastInputDevice === 'mouse' && !this.isModalActive) {
      this.requestPointerLock();
    }
    this.emitHud();
  }

  private handlePeerConnected(role: NetRole): void {
    if (this.isDisposed || this.gameMode === 'SOLO') return;
    if (role === 'host') {
      this.resetPeerCounters();
      this.spawnRemotePlayerAvatar();
      this.peerAlive = true;
      this.peerHp = 100;
      this.peerSession.sendEvent({
        kind: 'hello',
        mode: this.gameMode,
        seed: this.seed,
        targetKills: this.targetKills,
        wave: this.wave,
      });
      this.sendPickupSyncNow();
      if (this.gameMode === 'COOP_WAVES') {
        this.sendEnemyStateNow();
        if (this.waveBannerText) {
          this.peerSession.sendEvent({
            kind: 'waveBanner',
            wave: this.wave,
            bannerText: this.waveBannerText,
          });
        }
      }
      this.sendPlayerStateNow();
      this.emitHud();
    }
  }

  private handlePeerDisconnected(reason: string): void {
    if (this.isDisposed) return;
    if (this.helloWaiter) {
      this.rejectHelloWaiter(new Error(reason || 'Disconnected from host.'));
    }
    if (this.remotePlayer) {
      this.remotePlayer.dispose(this.scene);
      this.remotePlayer = null;
    }
    this.peerAlive = false;
    if (this.gameMode !== 'SOLO' && this.state !== 'START') {
      this.waveBannerText = reason.toUpperCase();
      this.waveBannerTimer = 3.2;
    }
    this.emitHud();
  }

  private sendPlayerStateNow(): void {
    if (this.gameMode === 'SOLO' || !this.peerSession.isConnected) return;
    const alive = this.state !== 'GAMEOVER' && this.state !== 'START';
    this.peerSession.sendState({
      kind: 'pState',
      state: {
        x: this.player.position.x,
        y: this.player.position.y,
        z: this.player.position.z,
        yaw: this.player.yaw,
        pitch: this.player.pitch,
        vx: this.player.velocity.x,
        vz: this.player.velocity.z,
        isSprinting: this.player.isSprinting,
        isGrounded: this.player.isGrounded,
        adsBlend: this.weapon.adsBlend,
        isReloading: this.weapon.isReloading,
        reloadProgress: this.weapon.isReloading
          ? Math.min(1, this.weapon.reloadTimer / this.weapon.reloadDuration)
          : 0,
        hp: Math.ceil(this.player.hp),
        deaths: this.deaths,
        kills: this.kills,
        headshots: this.headshots,
        score: this.score,
        alive,
        spawnProtection: Math.max(0, this.spawnProtection),
      },
    });
  }

  private sendEnemyStateNow(): void {
    if (this.gameMode !== 'COOP_WAVES' || this.peerSession.role !== 'host' || !this.peerSession.isConnected) {
      return;
    }
    const enemies: NetEnemyState[] = [];
    let enemiesRemaining = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.state === 'CHASING') enemiesRemaining++;
      const snap = e.getNetworkSnapshot();
      enemies.push({ ...snap, aimWanted: snap.aimWanted ? 1 : 0 });
    }
    this.peerSession.sendState({
      kind: 'eState',
      wave: this.wave,
      enemiesRemaining,
      enemies,
    });
  }

  private sendPickupSyncNow(): void {
    if (this.gameMode === 'SOLO' || this.peerSession.role !== 'host' || !this.peerSession.isConnected) {
      return;
    }
    this.peerSession.sendEvent({
      kind: 'pickupSync',
      pickups: this.pickupManager.exportNetworkState(),
    });
  }

  private computeSpatialPan(fromX: number, fromZ: number): { dist: number; pan: number } {
    const dx = fromX - this.player.position.x;
    const dz = fromZ - this.player.position.z;
    const dist = Math.hypot(dx, dz);
    const rightX = Math.cos(this.player.yaw);
    const rightZ = -Math.sin(this.player.yaw);
    const pan = dist > 0.01 ? THREE.MathUtils.clamp((dx * rightX + dz * rightZ) / dist, -1, 1) : 0;
    return { dist, pan };
  }

  private checkPvpWinCondition(guestKillsOverride?: number): void {
    if (this.gameMode !== 'PVP_1V1' || this.peerSession.role !== 'host' || this.matchWinner !== null) {
      return;
    }
    const hostKills = this.kills;
    const guestKills = guestKillsOverride ?? this.peerKills;
    if (hostKills < this.targetKills && guestKills < this.targetKills) return;

    const winner: 'host' | 'guest' | 'draw' =
      hostKills >= this.targetKills && guestKills >= this.targetKills
        ? 'draw'
        : hostKills >= this.targetKills
        ? 'host'
        : 'guest';

    this.matchWinner = winner;
    this.isMouseDown = false;
    this.clearScopeInput();
    if (document.pointerLockElement) document.exitPointerLock();

    this.peerSession.sendEvent({
      kind: 'matchEnd',
      winner,
      hostKills,
      guestKills,
      hostDeaths: this.deaths,
      guestDeaths: this.peerDeaths,
      wave: this.wave,
    });
    this.emitHud();
  }

  private handleNetMessage(msg: NetAppMessage): void {
    if (this.isDisposed) return;

    switch (msg.kind) {
      case 'hello': {
        if (this.helloWaiter) {
          clearTimeout(this.helloWaiter.timer);
          const { resolve } = this.helloWaiter;
          this.helloWaiter = null;
          resolve(msg);
        }
        break;
      }

      case 'pState': {
        const s = msg.state;
        this.peerHp = s.hp;
        this.peerAlive = s.alive;
        this.peerKills = s.kills;
        this.peerDeaths = s.deaths;
        this.peerScore = s.score;
        this.peerSpawnProtection = s.spawnProtection;

        if (this.gameMode === 'PVP_1V1' && s.deaths > this.prevPeerDeaths) {
          this.prevPeerDeaths = s.deaths;
          const wasHeadshot = this.lastPvpHitWasHeadshot;
          this.lastPvpHitWasHeadshot = false;
          const points = wasHeadshot ? 150 : 100;
          this.kills++;
          if (wasHeadshot) this.headshots++;
          this.score += points;
          this.killFeed.push({
            id: this.nextKillId++,
            headshot: wasHeadshot,
            points,
            time: this.clock.elapsedTime,
            label: 'ELIMINATED',
          });
          if (this.killFeed.length > 6) this.killFeed.shift();
          const { dist, pan } = this.computeSpatialPan(s.x, s.z);
          this.audio.playEnemyDeath(wasHeadshot, dist, pan);
          this.sendPlayerStateNow();
          this.checkPvpWinCondition(s.kills);
        } else if (this.gameMode === 'PVP_1V1' && this.peerSession.role === 'host') {
          this.checkPvpWinCondition(s.kills);
        }

        if (this.remotePlayer) {
          this.remotePlayer.applySnapshot(s);
        } else {
          this.latestPeerState = s;
        }
        break;
      }

      case 'eState': {
        if (this.peerSession.role !== 'guest' || this.gameMode !== 'COOP_WAVES') return;
        if (!this.map || this.isGenerating || this.state === 'START') return;

        this.wave = msg.wave;
        const incomingIds = new Set<number>();
        const byId = new Map<number, Enemy>();
        for (const e of this.enemies) byId.set(e.id, e);

        for (const snap of msg.enemies) {
          incomingIds.add(snap.id);
          let enemy = byId.get(snap.id);
          if (!enemy && snap.state !== 'DEAD') {
            enemy = new Enemy(
              this.scene,
              new THREE.Vector3(snap.x, snap.y, snap.z),
              5.0,
              this.isSoftwareGl,
              snap.role,
              snap.skill,
              snap.id
            );
            this.enemies.push(enemy);
            byId.set(snap.id, enemy);
          }
          enemy?.applyNetworkSnapshot({ ...snap, aimWanted: Boolean(snap.aimWanted) });
        }

        for (let i = this.enemies.length - 1; i >= 0; i--) {
          const e = this.enemies[i];
          if (!incomingIds.has(e.id) && e.state !== 'DYING') {
            e.dispose(this.scene);
            this.enemies.splice(i, 1);
          }
        }
        break;
      }

      case 'shotFired': {
        if (this.state === 'START') return;
        _vec3A.set(msg.fromX, msg.fromY, msg.fromZ);
        _vec3B.set(msg.toX, msg.toY, msg.toZ);
        if (msg.source === 'player') {
          this.spawnTracer(_vec3A, _vec3B, 0x7dd3fc, 0.08);
          this.remotePlayer?.triggerShot();
        } else {
          this.spawnTracer(_vec3A, _vec3B, 0xffb35c, 0.09);
          if (msg.enemyId !== undefined) {
            const enemy = this.enemies.find((e) => e.id === msg.enemyId);
            enemy?.triggerRemoteShot();
          }
        }
        const { dist, pan } = this.computeSpatialPan(msg.fromX, msg.fromZ);
        this.audio.playEnemyShot(dist, pan);
        break;
      }

      case 'playerHit': {
        if (this.state !== 'PLAYING' || this.matchWinner !== null || this.spawnProtection > 0) return;
        this.lastAttackerRole =
          msg.killerRole ?? (this.peerSession.role === 'host' ? 'GUEST' : 'HOST');
        this.player.hp = Math.max(0, this.player.hp - msg.damage);
        this.damageFlash = Math.min(1, this.damageFlash + 0.45);
        if (!this.lastAttackerPos) this.lastAttackerPos = new THREE.Vector3();
        this.lastAttackerPos.set(msg.attackerX, msg.attackerY, msg.attackerZ);
        this.damageAngleTimer = 1.1;

        if (this.player.hp <= 0) {
          this.deaths++;
          this.audio.playPlayerDeath();
          this.triggerGamepadRumble(320, 1.0, 0.7);
          this.state = 'GAMEOVER';
          this.isMouseDown = false;
          this.clearScopeInput();
          if (document.pointerLockElement) document.exitPointerLock();
          if (this.gameMode === 'PVP_1V1') {
            this.killFeed.push({
              id: this.nextKillId++,
              headshot: msg.isHeadshot,
              points: 0,
              time: this.clock.elapsedTime,
              label: 'KIA',
            });
            if (this.killFeed.length > 6) this.killFeed.shift();
          }
          this.sendPlayerStateNow();
          this.emitHud();
          return;
        }

        const now = this.clock.elapsedTime;
        if (now > this.hurtSoundCooldown) {
          this.hurtSoundCooldown = now + 0.25;
          this.audio.playHurt();
        }
        this.triggerGamepadRumble(140, 0.8, 0.45);
        break;
      }

      case 'playerRespawn': {
        this.peerAlive = true;
        this.peerHp = 100;
        this.remotePlayer?.setAlive(true, _vec3A.set(msg.x, msg.y, msg.z));
        break;
      }

      case 'enemyHit': {
        if (this.peerSession.role !== 'host' || this.gameMode !== 'COOP_WAVES') return;
        const enemy = this.enemies.find((e) => e.id === msg.enemyId);
        if (!enemy || enemy.state !== 'CHASING') return;
        const killed = enemy.takeDamage(
          msg.damage,
          _vec3A.set(msg.fromX, msg.fromY, msg.fromZ),
          msg.isHeadshot
        );
        if (killed) {
          const { dist, pan } = this.computeSpatialPan(enemy.group.position.x, enemy.group.position.z);
          this.audio.playEnemyDeath(msg.isHeadshot, dist, pan);
          const points = msg.isHeadshot ? 150 : 100;
          this.killFeed.push({
            id: this.nextKillId++,
            headshot: msg.isHeadshot,
            points,
            time: this.clock.elapsedTime,
            label: 'ALLY',
          });
          if (this.killFeed.length > 6) this.killFeed.shift();
          this.peerSession.sendEvent({
            kind: 'enemyKilled',
            enemyId: enemy.id,
            isHeadshot: msg.isHeadshot,
            points,
            killerRole: 'guest',
          });
          if (Math.random() < 0.45) {
            const dropType =
              this.player.hp < 60 || this.peerHp < 60
                ? 'health'
                : Math.random() < 0.55
                ? 'ammo'
                : 'health';
            this.pickupManager.createPickup(dropType, enemy.group.position, false);
            this.sendPickupSyncNow();
          }
        }
        break;
      }

      case 'enemyKilled': {
        if (this.peerSession.role !== 'guest' || this.gameMode !== 'COOP_WAVES') return;
        const enemy = this.enemies.find((e) => e.id === msg.enemyId);
        if (enemy) {
          const { dist, pan } = this.computeSpatialPan(enemy.group.position.x, enemy.group.position.z);
          this.audio.playEnemyDeath(msg.isHeadshot, dist, pan);
          if (enemy.state === 'CHASING') {
            enemy.takeDamage(enemy.hp + 999, this.camera.position, msg.isHeadshot);
          }
        }
        if (msg.killerRole === 'guest') {
          this.kills++;
          if (msg.isHeadshot) this.headshots++;
          this.score += msg.points;
        }
        this.killFeed.push({
          id: this.nextKillId++,
          headshot: msg.isHeadshot,
          points: msg.points,
          time: this.clock.elapsedTime,
          label: msg.killerRole === 'guest' ? 'YOU' : 'ALLY',
        });
        if (this.killFeed.length > 6) this.killFeed.shift();
        break;
      }

      case 'waveBanner': {
        if (this.peerSession.role !== 'guest') return;
        this.wave = msg.wave;
        this.waveBannerText = msg.bannerText;
        this.waveBannerTimer = 2.8;
        if (msg.bannerText.includes('INBOUND')) {
          this.audio.playWaveStart();
        }
        break;
      }

      case 'pickupSync': {
        if (this.peerSession.role !== 'guest') return;
        if (!this.map || this.isGenerating || this.state === 'START') {
          this.pendingPickupSync = msg.pickups;
          return;
        }
        this.pickupManager.applyNetworkState(msg.pickups);
        break;
      }

      case 'pickupClaim': {
        if (this.peerSession.role !== 'host') return;
        this.pickupManager.claimById(msg.pickupId);
        this.sendPickupSyncNow();
        break;
      }

      case 'matchEnd': {
        this.matchWinner = msg.winner;
        this.isMouseDown = false;
        this.clearScopeInput();
        if (document.pointerLockElement) document.exitPointerLock();
        this.emitHud();
        break;
      }

      case 'rematch': {
        if (this.gameMode === 'SOLO') return;
        void this.applyRemoteRematch(msg);
        break;
      }
    }
  }

  private async applyRemoteRematch(msg: Extract<NetAppMessage, { kind: 'rematch' }>): Promise<void> {
    this.audio.init();
    this.gameMode = msg.mode;
    this.targetKills = msg.targetKills;
    this.matchWinner = null;
    this.resetPeerCounters();
    if (this.remotePlayer) {
      this.remotePlayer.dispose(this.scene);
      this.remotePlayer = null;
    }

    await this.ensureMapSeed(msg.seed);
    if (this.isDisposed) return;

    this.state = 'PLAYING';
    this.resetMatch();
    this.spawnRemotePlayerAvatar();
    this.peerAlive = true;
    this.peerHp = 100;
    this.clock.getDelta();
    this.audio.playPlayerSpawn(false);

    if (this.peerSession.role === 'host') {
      this.sendPickupSyncNow();
      if (this.gameMode === 'COOP_WAVES') this.sendEnemyStateNow();
    }
    this.sendPlayerStateNow();
    if (this.lastInputDevice === 'mouse' && !this.isModalActive) {
      this.requestPointerLock();
    }
    this.emitHud();
  }
  private slowFrameTime = 0;
  private shadowFrame = 0;
  private frameId = 0;
  private isDisposed = false;
  private titleOrbitAngle = 0;

  constructor(container: HTMLElement, onHudUpdate: (snapshot: HudSnapshot) => void) {
    this.container = container;
    this.onHudUpdate = onHudUpdate;
    this.initPeerSessionHandlers();

    // 1. Software WebGL detection (and GPU name for the default quality)
    let gpuName = '';
    this.isSoftwareGl = (() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param));
      gpuName = gpu;
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();
    // Integrated / mobile GPUs start on MEDIUM; LOW on software rendering.
    // (Players can still pick any preset; auto-downgrade handles the rest.)
    if (this.isSoftwareGl) {
      this.quality = 'LOW';
    } else if (/Intel|UHD|Iris|Mali|Adreno|PowerVR|Radeon\(TM\) Graphics|Vega \d+ Graphics/i.test(gpuName)) {
      this.quality = 'MEDIUM';
    }

    // Track model/texture loading for the loading screen (all three.js loaders
    // report to the default manager).
    const emitLoadingUpdate = (): void => {
      if (!this.loadingDone && !this.isDisposed && this.weapon && this.pickupManager) {
        this.emitHud();
      }
    };
    THREE.DefaultLoadingManager.onStart = (_url, loaded, total) => {
      this.assetsLoaded = loaded;
      this.assetsTotal = total;
      emitLoadingUpdate();
    };
    THREE.DefaultLoadingManager.onProgress = (_url, loaded, total) => {
      this.assetsLoaded = loaded;
      this.assetsTotal = total;
      emitLoadingUpdate();
    };
    THREE.DefaultLoadingManager.onLoad = () => {
      this.assetsLoaded = this.assetsTotal;
      emitLoadingUpdate();
    };
    THREE.DefaultLoadingManager.onError = (url) => {
      console.warn('Asset failed to load:', url);
      emitLoadingUpdate();
    };
    this.loadStartTime = performance.now();

    // 2. Renderer setup
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.basePixelRatio = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2);
    this.renderer.setPixelRatio(this.basePixelRatio);
    this.renderer.setSize(
      container.clientWidth || window.innerWidth,
      container.clientHeight || window.innerHeight
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.autoClear = false;
    container.appendChild(this.renderer.domElement);

    // 3. Scene & Warm Golden-Hour Valley Mist FogExp2
    this.scene = new THREE.Scene();
    const horizonColor = new THREE.Color(0xdcc2a8);
    this.scene.background = horizonColor;
    this.scene.fog = new THREE.FogExp2(0xdcc2a8, CONFIG.FOG_DENSITY);

    // Studio Environment Reflection (RoomEnvironment)
    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    pmremGenerator.dispose();

    // Dedicated depth-cleared Viewmodel Scene (null background avoids wiping world pass)
    this.viewmodelScene = new THREE.Scene();
    this.viewmodelScene.background = null;
    this.viewmodelScene.environment = this.scene.environment;

    // 4. First-Person Perspective Camera (world 75°) & Dedicated Viewmodel Camera (54° -> 42° ADS)
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    this.camera = new THREE.PerspectiveCamera(75, w / h, 0.08, 650);
    this.scene.add(this.camera);

    this.viewmodelCamera = new THREE.PerspectiveCamera(54, w / h, 0.02, 10);
    this.viewmodelScene.add(this.viewmodelCamera);

    this.setupLighting();
    this.initPools();

    this.post = new PostFX(
      this.renderer,
      this.scene,
      this.camera,
      this.viewmodelScene,
      this.viewmodelCamera,
      !this.isSoftwareGl
    );
    this.post.configure(this.quality, w, h, this.basePixelRatio);

    this.weapon = new Weapon(this.viewmodelCamera);
    this.pickupManager = new PickupManager(this.scene);

    // Build initial Mossy Hollow map with progress indicator
    this.generateMapWithLoadingBar(this.seed);

    this.bindEvents();
    this.startLoop();
  }

  private setupLighting(): void {
    // 1. Sky-to-Meadow Golden-Hour Hemisphere Fill (Cool twilight-azure zenith + warm mossy-amber earth bounce)
    // Reduced from 1.05: the sky-derived environment map now supplies most of
    // the ambient sky light, so this is only a soft directional sky/ground tint.
    const hemi = new THREE.HemisphereLight(0x8ec5ea, 0x5c4732, 0.5);
    hemi.position.set(0, 75, 0);
    this.scene.add(hemi);

    // 2. Primary Golden-Hour Directional Key Sun (aligned with physical sky shader sunDir: 0.60, 0.36, -0.71)
    this.dirLight = new THREE.DirectionalLight(0xffe0ad, 2.85);
    this.dirLight.position.set(60, 36, -71);
    this.dirLight.castShadow = !this.isSoftwareGl;
    const mapSize = CONFIG.QUALITY[this.quality].shadowMapSize;
    this.dirLight.shadow.mapSize.width = mapSize;
    this.dirLight.shadow.mapSize.height = mapSize;

    // 96x96 high-detail shadow frustum that follows the player
    const d = 48;
    this.dirLight.shadow.camera.left = -d;
    this.dirLight.shadow.camera.right = d;
    this.dirLight.shadow.camera.top = d;
    this.dirLight.shadow.camera.bottom = -d;
    this.dirLight.shadow.camera.near = 2;
    this.dirLight.shadow.camera.far = 165;
    this.dirLight.shadow.bias = -0.0002;
    this.dirLight.shadow.normalBias = 0.022;
    this.scene.add(this.dirLight);
    this.scene.add(this.dirLight.target);

    // 3. Secondary Atmospheric Rim / Sky-Bounce Fill Light (opposite sun azimuth for 3D silhouette separation)
    const rimFillLight = new THREE.DirectionalLight(0x93c5fd, 0.32);
    rimFillLight.position.set(-55, 28, 60);
    this.scene.add(rimFillLight);

    // Mirror primary world lighting in the dedicated Viewmodel Scene so arms & ACR match valley lighting
    const vmHemi = new THREE.HemisphereLight(0x8ec5ea, 0x5c4732, 0.5);
    vmHemi.position.set(0, 75, 0);
    this.viewmodelScene.add(vmHemi);

    this.vmDirLight = new THREE.DirectionalLight(0xffe0ad, 2.85);
    this.vmDirLight.position.set(60, 36, -71);
    this.viewmodelScene.add(this.vmDirLight);
    this.viewmodelScene.add(this.vmDirLight.target);

    const vmRimLight = new THREE.DirectionalLight(0x93c5fd, 0.32);
    vmRimLight.position.set(-55, 28, 60);
    this.viewmodelScene.add(vmRimLight);

    // 4. Warm Amber Lantern Point Lights at both River Bridges & The Knoll Outpost
    const bridgeLanternLight = new THREE.PointLight(0xfbbf24, 2.4, 24, 1.5);
    bridgeLanternLight.position.set(-30, 4.8, 30);
    this.scene.add(bridgeLanternLight);

    const eastBridgeLanternLight = new THREE.PointLight(0xfbbf24, 2.2, 24, 1.5);
    eastBridgeLanternLight.position.set(37.43, 4.4, 49.03);
    this.scene.add(eastBridgeLanternLight);

    const outpostLanternLight = new THREE.PointLight(0xf59e0b, 2.6, 26, 1.5);
    outpostLanternLight.position.set(2.5, 12.2, -2.5);
    this.scene.add(outpostLanternLight);
  }

  public setQuality(preset: QualityPreset, auto = false): void {
    if (!auto) this.userPickedQuality = true;
    this.quality = preset;
    this.camera.far = 650;
    this.camera.updateProjectionMatrix();

    // Shadow map resolution follows the preset (it used to stay at the startup size).
    const mapSize = CONFIG.QUALITY[preset].shadowMapSize;
    if (this.dirLight.shadow.mapSize.x !== mapSize) {
      this.dirLight.shadow.mapSize.set(mapSize, mapSize);
      this.dirLight.shadow.map?.dispose();
      this.dirLight.shadow.map = null as unknown as THREE.WebGLRenderTarget;
    }
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.post.configure(preset, w, h, this.renderer.getPixelRatio());
    if (this.map) {
      this.map.setQuality(preset);
    }
    this.emitHud();
  }

  /**
   * Image-based lighting from the actual sky: the golden-hour sky dome plus a
   * dark ground disc are baked into a PMREM environment map, replacing the
   * indoor RoomEnvironment so reflections and ambient light match the outdoors.
   */
  private buildSkyEnvironment(): void {
    const sky = this.map.getSkyDome();
    if (!sky) return;
    const envScene = new THREE.Scene();
    // Bake the sky WITHOUT the sun disc and its tight halo: the directional
    // light already is the sun. Keeping it in the environment double-counts it
    // and puts a second, HDR-hot sun reflection on every leaf (white sparkles).
    const envSkyMat = (sky.material as THREE.ShaderMaterial).clone();
    envSkyMat.fragmentShader = envSkyMat.fragmentShader
      .replace('skyCol += vec3(1.00, 0.88, 0.62) * aureole;', '')
      .replace('skyCol += vec3(1.25, 1.16, 0.96) * sunDisk;', '');
    const skyCopy = new THREE.Mesh(sky.geometry, envSkyMat);
    envScene.add(skyCopy);
    const groundGeo = new THREE.CircleGeometry(370, 32);
    const groundMat = new THREE.MeshBasicMaterial({ color: 0x3a4529 });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -4;
    envScene.add(ground);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const target = pmrem.fromScene(envScene, 0.02, 0.1, 1000);
    pmrem.dispose();
    groundGeo.dispose();
    groundMat.dispose();
    envSkyMat.dispose();

    const old = this.scene.environment;
    this.scene.environment = target.texture;
    this.viewmodelScene.environment = target.texture;
    old?.dispose();
    this.skyEnvTarget = target;
  }

  public toggleDebug(): void {
    this.debugMode = !this.debugMode;
    if (this.map) {
      this.map.colliderDebugGroup.visible = this.debugMode;
    }
    this.emitHud();
  }

  public regenerateNewSeed(customSeed?: number): void {
    const nextSeed =
      customSeed !== undefined ? customSeed : Math.floor(1000 + Math.random() * 90000);
    this.generateMapWithLoadingBar(nextSeed);
  }

  private async ensureMapSeed(targetSeed: number): Promise<void> {
    if (this.isGenerating) {
      await new Promise<void>((resolve) => {
        this.mapReadyWaiters.push(resolve);
      });
    }
    if (this.map && this.seed === targetSeed && !this.isGenerating) {
      return;
    }
    await new Promise<void>((resolve) => {
      this.mapReadyWaiters.push(resolve);
      this.generateMapWithLoadingBar(targetSeed, true);
    });
  }

  private generateMapWithLoadingBar(targetSeed: number, skipAutoReset = false): void {
    this.seed = targetSeed;
    CONFIG.SEED = targetSeed;
    this.isGenerating = true;
    this.generationProgress = 25;
    this.emitHud();

    window.setTimeout(() => {
      if (this.isDisposed) return;
      try {
        if (this.map) {
          this.map.dispose(this.scene);
        }
        this.generationProgress = 65;
        this.emitHud();

        this.map = new MossyHollowMap(this.scene, this.seed, this.quality, this.isSoftwareGl);
        this.map.colliderDebugGroup.visible = this.debugMode;
        if (!this.skyEnvTarget) this.buildSkyEnvironment();

        // A new map always means a new match: old enemies, waves and score
        // belong to the old terrain. Paused stays paused (on the fresh match).
        if (!skipAutoReset && (this.state === 'PLAYING' || this.state === 'PAUSED')) {
          this.resetMatch();
        } else {
          for (const e of this.enemies) {
            e.dispose(this.scene);
          }
          this.enemies = [];
          this.player.reset(this.map);
          this.pickupManager.reset(this.map);
        }

        if (!this.isSoftwareGl) {
          try {
            this.renderer.compile(this.scene, this.camera);
            this.renderer.compile(this.viewmodelScene, this.viewmodelCamera);
          } catch {
            // Ignore shader pre-warm failure if async textures are still uploading
          }
        }
      } catch (err) {
        console.error('Map generation error:', err);
      } finally {
        this.generationProgress = 100;
        this.isGenerating = false;
        const waiters = this.mapReadyWaiters.splice(0);
        for (const resolve of waiters) resolve();
        this.emitHud();
      }
    }, 40);
  }

  private initPools(): void {
    // 1. Ricochet & Blood/Armor Sparks
    const sparkGeo = new THREE.BoxGeometry(0.055, 0.055, 0.055);
    const sparkMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
    for (let i = 0; i < 60; i++) {
      const mesh = new THREE.Mesh(sparkGeo, sparkMat.clone());
      mesh.visible = false;
      this.scene.add(mesh);
      this.sparkPool.push({
        mesh,
        velocity: new THREE.Vector3(),
        life: 0,
        maxLife: 0.35,
        active: false,
      });
    }

    // 2. Bullet Impact Scorch Decals
    const decalGeo = new THREE.PlaneGeometry(0.16, 0.16);
    const decalMat = new THREE.MeshBasicMaterial({
      color: 0x1e293b,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    for (let i = 0; i < 32; i++) {
      const mesh = new THREE.Mesh(decalGeo, decalMat.clone());
      mesh.visible = false;
      this.scene.add(mesh);
      this.decalPool.push({
        mesh,
        life: 0,
        active: false,
      });
    }

    // 3. Ejected 3D Brass Shell Casings
    const shellGeo = new THREE.CylinderGeometry(0.012, 0.012, 0.048, 6);
    shellGeo.rotateZ(Math.PI / 2);
    const shellMat = new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      roughness: 0.25,
      metalness: 0.88,
    });
    for (let i = 0; i < 24; i++) {
      const mesh = new THREE.Mesh(shellGeo, shellMat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.shellPool.push({
        mesh,
        velocity: new THREE.Vector3(),
        angVel: new THREE.Vector3(),
        life: 0,
        maxLife: 1.4,
        bounced: false,
        active: false,
      });
    }

    // 4. High-Velocity Ballistic Bullet Tracers
    const tracerGeo = new THREE.BoxGeometry(0.018, 0.018, 1.0);
    tracerGeo.translate(0, 0, 0.5);
    const tracerMat = new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    for (let i = 0; i < 12; i++) {
      const mesh = new THREE.Mesh(tracerGeo, tracerMat.clone());
      mesh.visible = false;
      this.scene.add(mesh);
      this.tracerPool.push({
        mesh,
        life: 0,
        maxLife: 0.085,
        active: false,
      });
    }

    // 5. Volumetric Smoke / Dust / Water-Spray Plume Sprites
    const smokeCanvas = document.createElement('canvas');
    smokeCanvas.width = 64;
    smokeCanvas.height = 64;
    const sCtx = smokeCanvas.getContext('2d')!;
    const sGrad = sCtx.createRadialGradient(32, 32, 4, 32, 32, 30);
    sGrad.addColorStop(0, 'rgba(226, 232, 240, 0.65)');
    sGrad.addColorStop(0.5, 'rgba(148, 163, 184, 0.32)');
    sGrad.addColorStop(1, 'rgba(148, 163, 184, 0)');
    sCtx.fillStyle = sGrad;
    sCtx.fillRect(0, 0, 64, 64);
    const smokeTex = new THREE.CanvasTexture(smokeCanvas);

    for (let i = 0; i < 36; i++) {
      const mat = new THREE.SpriteMaterial({
        map: smokeTex,
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      this.scene.add(sprite);
      this.smokePool.push({
        sprite,
        velocity: new THREE.Vector3(),
        life: 0,
        maxLife: 0.65,
        startScale: 0.2,
        endScale: 0.9,
        active: false,
      });
    }

    // 6. Expanding Water Surface Ripple Rings (for bullet water hits & wading footsteps)
    const rippleCanvas = document.createElement('canvas');
    rippleCanvas.width = 64;
    rippleCanvas.height = 64;
    const rCtx = rippleCanvas.getContext('2d')!;
    rCtx.strokeStyle = 'rgba(224, 242, 254, 0.85)';
    rCtx.lineWidth = 4;
    rCtx.beginPath();
    rCtx.arc(32, 32, 24, 0, Math.PI * 2);
    rCtx.stroke();
    rCtx.strokeStyle = 'rgba(125, 211, 252, 0.45)';
    rCtx.lineWidth = 2;
    rCtx.beginPath();
    rCtx.arc(32, 32, 16, 0, Math.PI * 2);
    rCtx.stroke();
    const rippleTex = new THREE.CanvasTexture(rippleCanvas);
    const rippleGeo = new THREE.PlaneGeometry(1, 1);
    rippleGeo.rotateX(-Math.PI / 2);

    for (let i = 0; i < 24; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: rippleTex,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(rippleGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.ripplePool.push({
        mesh,
        life: 0,
        maxLife: 0.85,
        maxScale: 2.2,
        active: false,
      });
    }
  }

  private spawnSmokePuff(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    colorHex: number,
    startScale: number,
    endScale: number,
    maxLife: number
  ): void {
    const s = this.smokePool[this.smokeIndex];
    this.smokeIndex = (this.smokeIndex + 1) % this.smokePool.length;
    s.active = true;
    s.life = 0;
    s.maxLife = maxLife;
    s.startScale = startScale;
    s.endScale = endScale;
    s.sprite.position.copy(pos);
    s.velocity.copy(vel);
    s.sprite.material.color.setHex(colorHex);
    s.sprite.material.opacity = 0.55;
    s.sprite.scale.setScalar(startScale);
    s.sprite.visible = true;
  }

  private spawnWaterRipple(x: number, z: number, maxScale = 2.4): void {
    const r = this.ripplePool[this.rippleIndex];
    this.rippleIndex = (this.rippleIndex + 1) % this.ripplePool.length;
    r.active = true;
    r.life = 0;
    r.maxLife = 0.85;
    r.maxScale = maxScale;
    r.mesh.position.set(x, CONFIG.WATER_LEVEL + 0.04, z);
    r.mesh.scale.setScalar(0.25);
    (r.mesh.material as THREE.MeshBasicMaterial).opacity = 0.85;
    r.mesh.visible = true;
  }

  private spawnShotBallistics(targetPoint: THREE.Vector3, outMuzzle?: THREE.Vector3): void {
    // Compute world-space ACR suppressor tip & ejection port positions from camera (blended for ADS)
    _forward.set(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    _right.set(1, 0, 0).applyQuaternion(this.camera.quaternion).normalize();
    const up = _vec3A.set(0, 1, 0).applyQuaternion(this.camera.quaternion).normalize();

    const ads = this.weapon.adsBlend;
    const muzzleRight = THREE.MathUtils.lerp(0.062, 0.0, ads);
    const muzzleUp = THREE.MathUtils.lerp(-0.15, -0.095, ads);
    const muzzleFwd = THREE.MathUtils.lerp(1.0, 0.96, ads);

    const muzzlePos = _vec3B
      .copy(this.camera.position)
      .addScaledVector(_right, muzzleRight)
      .addScaledVector(up, muzzleUp)
      .addScaledVector(_forward, muzzleFwd);
    if (outMuzzle) outMuzzle.copy(muzzlePos);

    // 1. Spawn Ballistic Tracer Beam from ACR suppressor tip to targetPoint
    const dist = muzzlePos.distanceTo(targetPoint);
    if (dist > 1.2) {
      const tr = this.tracerPool[this.tracerIndex];
      this.tracerIndex = (this.tracerIndex + 1) % this.tracerPool.length;
      tr.active = true;
      tr.life = 0;
      tr.maxLife = 0.075;
      tr.mesh.position.copy(muzzlePos);
      tr.mesh.lookAt(targetPoint);
      tr.mesh.scale.set(1, 1, Math.min(dist, 95));
      (tr.mesh.material as THREE.MeshBasicMaterial).color.setHex(0xfef08a);
      (tr.mesh.material as THREE.MeshBasicMaterial).opacity = 0.85;
      tr.mesh.visible = true;
    }

    // 2. Spawn Suppressor Gun-Smoke Wisp
    this.spawnSmokePuff(
      muzzlePos,
      new THREE.Vector3((Math.random() - 0.5) * 0.4, 0.55 + Math.random() * 0.3, (Math.random() - 0.5) * 0.4),
      0xe2e8f0,
      0.14,
      0.52,
      0.36
    );

    // 3. Eject Spinning 3D Brass Shell Casing from ACR right-side ejection port
    const sh = this.shellPool[this.shellIndex];
    this.shellIndex = (this.shellIndex + 1) % this.shellPool.length;
    sh.active = true;
    sh.life = 0;
    sh.maxLife = 1.35;
    sh.bounced = false;
    sh.mesh.position
      .copy(this.camera.position)
      .addScaledVector(_right, THREE.MathUtils.lerp(0.12, 0.05, ads))
      .addScaledVector(up, THREE.MathUtils.lerp(-0.12, -0.08, ads))
      .addScaledVector(_forward, 0.36);
    sh.velocity
      .copy(_right)
      .multiplyScalar(2.2 + Math.random() * 1.1)
      .addScaledVector(up, 1.8 + Math.random() * 0.8)
      .addScaledVector(_forward, -0.6 + (Math.random() - 0.5) * 0.6);
    sh.angVel.set(
      (Math.random() - 0.5) * 28,
      (Math.random() - 0.5) * 28,
      (Math.random() - 0.5) * 28
    );
    sh.mesh.visible = true;
  }

  private spawnImpactEffects(
    point: THREE.Vector3,
    normal: THREE.Vector3,
    isEnemyHit: boolean
  ): void {
    const isWaterHit = !isEnemyHit && point.y <= CONFIG.WATER_LEVEL + 0.14;
    if (isWaterHit) {
      // Water bullet plunge: expanding surface ripple + white spray plumes + splash audio
      this.spawnWaterRipple(point.x, point.z, 2.8);
      this.audio.playSurfaceImpact(true, false);
      for (let i = 0; i < 3; i++) {
        this.spawnSmokePuff(
          new THREE.Vector3(point.x, CONFIG.WATER_LEVEL + 0.12, point.z),
          new THREE.Vector3((Math.random() - 0.5) * 1.4, 1.8 + Math.random() * 1.6, (Math.random() - 0.5) * 1.4),
          0xf0f9ff,
          0.25,
          1.05,
          0.52
        );
      }
      return;
    }

    let spawned = 0;
    for (let i = 0; i < this.sparkPool.length && spawned < 8; i++) {
      const s = this.sparkPool[i];
      if (!s.active) {
        s.active = true;
        s.life = 0;
        s.maxLife = 0.24 + Math.random() * 0.2;
        s.mesh.position.copy(point);
        (s.mesh.material as THREE.MeshBasicMaterial).color.setHex(
          isEnemyHit ? 0xef4444 : 0xfbbf24
        );
        s.velocity
          .copy(normal)
          .multiplyScalar(2.8 + Math.random() * 3.4)
          .add(
            _vec3C.set(
              (Math.random() - 0.5) * 4.8,
              Math.random() * 3.8,
              (Math.random() - 0.5) * 4.8
            )
          );
        s.mesh.visible = true;
        spawned++;
      }
    }

    if (!isEnemyHit) {
      // Impact dust/debris smoke puff + ricochet sound
      const slope = this.map ? this.map.getSlopeAt(point.x, point.z) : 0;
      const isHard = slope > 28 || point.y > 8.5;
      this.audio.playSurfaceImpact(false, isHard);

      this.spawnSmokePuff(
        point.clone().addScaledVector(normal, 0.08),
        normal.clone().multiplyScalar(0.85).add(new THREE.Vector3(0, 0.75, 0)),
        isHard ? 0xcbd5e1 : 0xd6c7b2,
        0.22,
        0.95,
        0.55
      );

      const decal = this.decalPool[this.decalIndex];
      this.decalIndex = (this.decalIndex + 1) % this.decalPool.length;
      decal.active = true;
      decal.life = 8.0;
      decal.mesh.position.copy(point).addScaledVector(normal, 0.015);
      _vec3C.copy(point).add(normal);
      decal.mesh.lookAt(_vec3C);
      (decal.mesh.material as THREE.MeshBasicMaterial).opacity = 0.85;
      decal.mesh.visible = true;
    }
  }

  private updatePools(dt: number): void {
    // 1. Sparks
    for (let i = 0; i < this.sparkPool.length; i++) {
      const s = this.sparkPool[i];
      if (!s.active) continue;
      s.life += dt;
      if (s.life >= s.maxLife) {
        s.active = false;
        s.mesh.visible = false;
      } else {
        s.velocity.y -= 14.0 * dt;
        s.mesh.position.addScaledVector(s.velocity, dt);
        const scale = 1 - s.life / s.maxLife;
        s.mesh.scale.setScalar(Math.max(0.1, scale));
      }
    }

    // 2. Scorch Decals
    for (let i = 0; i < this.decalPool.length; i++) {
      const d = this.decalPool[i];
      if (!d.active) continue;
      d.life -= dt;
      if (d.life <= 0) {
        d.active = false;
        d.mesh.visible = false;
      } else if (d.life < 1.5) {
        (d.mesh.material as THREE.MeshBasicMaterial).opacity = (d.life / 1.5) * 0.85;
      }
    }

    // 3. Ejected 3D Brass Shell Casings
    for (let i = 0; i < this.shellPool.length; i++) {
      const sh = this.shellPool[i];
      if (!sh.active) continue;
      sh.life += dt;
      if (sh.life >= sh.maxLife) {
        sh.active = false;
        sh.mesh.visible = false;
      } else {
        sh.velocity.y -= 16.0 * dt;
        sh.mesh.position.addScaledVector(sh.velocity, dt);
        sh.mesh.rotation.x += sh.angVel.x * dt;
        sh.mesh.rotation.y += sh.angVel.y * dt;
        sh.mesh.rotation.z += sh.angVel.z * dt;

        if (!sh.bounced && this.map) {
          const groundY = this.map.getSupportHeightAt(
            sh.mesh.position.x,
            sh.mesh.position.z,
            sh.mesh.position.y + 0.5
          );
          if (sh.mesh.position.y <= groundY + 0.03) {
            sh.mesh.position.y = groundY + 0.03;
            sh.velocity.y = Math.abs(sh.velocity.y) * 0.42;
            sh.velocity.x *= 0.6;
            sh.velocity.z *= 0.6;
            sh.bounced = true;
          }
        }
      }
    }

    // 4. Ballistic Bullet Tracers
    for (let i = 0; i < this.tracerPool.length; i++) {
      const tr = this.tracerPool[i];
      if (!tr.active) continue;
      tr.life += dt;
      if (tr.life >= tr.maxLife) {
        tr.active = false;
        tr.mesh.visible = false;
      } else {
        (tr.mesh.material as THREE.MeshBasicMaterial).opacity =
          (1 - tr.life / tr.maxLife) * 0.85;
      }
    }

    // 5. Volumetric Smoke & Water Plume Sprites
    for (let i = 0; i < this.smokePool.length; i++) {
      const sm = this.smokePool[i];
      if (!sm.active) continue;
      sm.life += dt;
      if (sm.life >= sm.maxLife) {
        sm.active = false;
        sm.sprite.visible = false;
      } else {
        const t = sm.life / sm.maxLife;
        sm.sprite.position.addScaledVector(sm.velocity, dt);
        sm.sprite.scale.setScalar(THREE.MathUtils.lerp(sm.startScale, sm.endScale, t));
        sm.sprite.material.opacity = (1 - t) * 0.48;
      }
    }

    // 6. Water Surface Ripple Rings
    for (let i = 0; i < this.ripplePool.length; i++) {
      const rp = this.ripplePool[i];
      if (!rp.active) continue;
      rp.life += dt;
      if (rp.life >= rp.maxLife) {
        rp.active = false;
        rp.mesh.visible = false;
      } else {
        const t = rp.life / rp.maxLife;
        rp.mesh.scale.setScalar(THREE.MathUtils.lerp(0.25, rp.maxScale, t));
        (rp.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.8;
      }
    }

    // 7. Floating 3D Damage Numbers
    for (let i = this.floatingDamages.length - 1; i >= 0; i--) {
      const fd = this.floatingDamages[i];
      fd.age += dt;
      fd.worldPos.y += dt * 1.15;
      if (fd.age >= 0.75) {
        this.floatingDamages.splice(i, 1);
      }
    }
  }

  // Section 8: Spawn enemies at the 8 edge points, >= 60u from players & outside player view
  private spawnWave(waveNum: number): void {
    if (this.gameMode === 'PVP_1V1') return;
    if (this.gameMode === 'COOP_WAVES' && this.peerSession.role === 'guest') return;

    this.wave = waveNum;
    const count = 3 + (waveNum - 1) * 2;
    const speed = Math.min(8.2, 4.6 + (waveNum - 1) * 0.4);

    const observers: { x: number; z: number; fx: number; fz: number }[] = [];
    if (this.state !== 'GAMEOVER') {
      observers.push({
        x: this.player.position.x,
        z: this.player.position.z,
        fx: -Math.sin(this.player.yaw),
        fz: -Math.cos(this.player.yaw),
      });
    }
    if (this.gameMode === 'COOP_WAVES' && this.remotePlayer && this.remotePlayer.alive) {
      const rpPos = this.remotePlayer.getWorldPosition(this.remoteEyePos);
      const ry = this.remotePlayer.group.rotation.y - Math.PI;
      observers.push({
        x: rpPos.x,
        z: rpPos.z,
        fx: -Math.sin(ry),
        fz: -Math.cos(ry),
      });
    }

    // Filter eligible spawn points: >= 60u from all alive players and outside FOV cones (dot < 0.45)
    const eligible =
      observers.length === 0
        ? CONFIG.ENEMY_SPAWNS
        : CONFIG.ENEMY_SPAWNS.filter((sp) => {
            for (const obs of observers) {
              const dx = sp.x - obs.x;
              const dz = sp.z - obs.z;
              const dist = Math.hypot(dx, dz);
              if (dist < 60) return false;
              const dot = (dx / dist) * obs.fx + (dz / dist) * obs.fz;
              if (dot >= 0.45) return false;
            }
            return true;
          });

    const pool = eligible.length > 0 ? eligible : CONFIG.ENEMY_SPAWNS;

    for (let i = 0; i < count; i++) {
      const baseSpot = pool[i % pool.length];
      const jitterX = (Math.random() - 0.5) * 6.0;
      const jitterZ = (Math.random() - 0.5) * 6.0;
      const sx = THREE.MathUtils.clamp(baseSpot.x + jitterX, -110, 110);
      const sz = THREE.MathUtils.clamp(baseSpot.z + jitterZ, -110, 110);
      const sy = this.map.getSupportHeightAt(sx, sz, 10);

      // Squad mix: mostly riflemen, plus assaulters who push and flankers who swing wide.
      const role = i % 3 === 1 ? 'assault' : i % 3 === 2 ? 'flanker' : 'rifleman';
      const skill = Math.min(1, 0.32 + (waveNum - 1) * 0.07 + Math.random() * 0.1);
      const enemy = new Enemy(this.scene, new THREE.Vector3(sx, sy, sz), speed, this.isSoftwareGl, role, skill);
      this.enemies.push(enemy);
    }
    // More enemies may shoot at once in later waves (2 → 4).
    Enemy.maxConcurrentShooters = Math.min(4, 2 + Math.floor((waveNum - 1) / 3));

    this.waveBannerText = `WAVE ${waveNum} — ${count} HOSTILES INBOUND`;
    this.waveBannerTimer = 2.6;
    this.audio.playWaveStart();

    if (this.gameMode === 'COOP_WAVES' && this.peerSession.role === 'host' && this.peerSession.isConnected) {
      this.peerSession.sendEvent({
        kind: 'waveBanner',
        wave: this.wave,
        bannerText: this.waveBannerText,
      });
      this.sendEnemyStateNow();
    }
  }

  private handleShooting(): void {
    if (this.matchWinner !== null) return;
    if (!this.weapon.tryFire(this.audio)) return;

    this.triggerGamepadRumble(45, 0.42, 0.68);

    const scopedRecoilScale = 0.45 / (this.weapon.scopeZoom * 0.5);
    const recoilAmount = 0.022 * THREE.MathUtils.lerp(1.0, scopedRecoilScale, this.weapon.adsBlend);
    this.player.addRecoil(recoilAmount);

    if (this.weapon.adsBlend > 0.35 && this.weapon.getReticleWorldPosition(_projVec)) {
      _projVec.project(this.viewmodelCamera);
      _reticleRayOrigin.set(
        THREE.MathUtils.clamp(_projVec.x, -0.35, 0.35),
        THREE.MathUtils.clamp(_projVec.y, -0.35, 0.35)
      );
      this.raycaster.setFromCamera(_reticleRayOrigin, this.camera);
    } else {
      this.raycaster.setFromCamera(_rayOrigin, this.camera);
    }

    // Terrain and water are hit analytically (heightfield ray-march + water
    // plane) instead of testing their ~165k + 32k triangles one by one on
    // every shot. Everything else is only ray-tested up to that ground hit.
    const groundHit = this.intersectGround(this.raycaster.ray, 400);

    const targets = this.shotTargets;
    targets.length = 0;
    for (let i = 0; i < this.map.shootables.length; i++) {
      const o = this.map.shootables[i];
      if (o !== this.map.terrainMesh) targets.push(o);
    }
    if (this.gameMode !== 'PVP_1V1') {
      for (let i = 0; i < this.enemies.length; i++) {
        // Skip enemies hidden by distance culling: they can't be seen, so they
        // shouldn't be hittable through the fog either.
        if (this.enemies[i].state === 'CHASING' && this.enemies[i].group.visible) {
          targets.push(this.enemies[i].group);
        }
      }
    } else if (this.remotePlayer && this.remotePlayer.alive && this.remotePlayer.group.visible) {
      // PVP_1V1: RemotePlayer is shootable (friendly fire is OFF in COOP_WAVES).
      targets.push(this.remotePlayer.group);
    }

    this.raycaster.far = groundHit ? groundHit.distance : 400;
    this.shotHits.length = 0;
    this.raycaster.intersectObjects(targets, true, this.shotHits);
    this.raycaster.far = Infinity;
    const objectHit = this.shotHits.length > 0 ? this.shotHits[0] : null;

    {
      const endPoint = objectHit ? objectHit.point : groundHit ? groundHit.point : null;
      const hitEnemy = objectHit ? ((objectHit.object.userData as { enemy?: Enemy }).enemy ?? null) : null;
      _vec3C.copy(this.raycaster.ray.origin).addScaledVector(this.raycaster.ray.direction, 90);
      this.notifyNearMisses(this.raycaster.ray.origin, endPoint ?? _vec3C, hitEnemy);
    }

    if (objectHit || groundHit) {
      const hit = (objectHit ?? groundHit)!;
      this.shotEnd.copy(hit.point);
      this.spawnShotBallistics(hit.point, this.shotMuzzle);

      let normal: THREE.Vector3;
      if (objectHit && objectHit.face) {
        normal = objectHit.face.normal.clone();
        // Instanced rocks/trees: apply the per-instance rotation too.
        const inst = objectHit.object as THREE.InstancedMesh;
        if (objectHit.instanceId !== undefined && inst.isInstancedMesh) {
          inst.getMatrixAt(objectHit.instanceId, _instMatrix);
          normal.transformDirection(_instMatrix);
        }
        normal.transformDirection(objectHit.object.matrixWorld);
      } else if (groundHit) {
        normal = groundHit.normal.clone();
      } else {
        normal = new THREE.Vector3(0, 1, 0);
      }

      const userData = hit.object.userData as {
        enemy?: Enemy;
        remotePlayer?: RemotePlayer;
        isHead?: boolean;
      };
      if (userData && userData.enemy) {
        const enemy = userData.enemy;
        const isHeadshot = Boolean(userData.isHead);
        const damage = isHeadshot ? 70 : 35;

        this.spawnImpactEffects(hit.point, normal, true);
        this.audio.playHit(isHeadshot);
        if (isHeadshot) {
          this.triggerGamepadRumble(75, 0.65, 0.9);
        }

        this.hitMarkerTimer = 0.16;
        this.hitMarkerHeadshot = isHeadshot;

        this.floatingDamages.push({
          id: this.nextDamageId++,
          worldPos: hit.point.clone().add(new THREE.Vector3(0, 0.25, 0)),
          amount: damage,
          isHeadshot,
          age: 0,
        });

        if (this.gameMode === 'COOP_WAVES' && this.peerSession.role === 'guest') {
          enemy.flashHit(this.camera.position, isHeadshot);
          this.peerSession.sendEvent({
            kind: 'enemyHit',
            enemyId: enemy.id,
            damage,
            isHeadshot,
            fromX: this.camera.position.x,
            fromY: this.camera.position.y,
            fromZ: this.camera.position.z,
          });
        } else {
          const killed = enemy.takeDamage(damage, this.camera.position, isHeadshot);
          if (killed) {
            const { dist: eDist, pan: ePan } = this.computeSpatialPan(
              enemy.group.position.x,
              enemy.group.position.z
            );
            this.audio.playEnemyDeath(isHeadshot, eDist, ePan);

            this.kills++;
            if (isHeadshot) this.headshots++;
            const points = isHeadshot ? 150 : 100;
            this.score += points;
            this.killFeed.push({
              id: this.nextKillId++,
              headshot: isHeadshot,
              points,
              time: this.clock.elapsedTime,
              label: this.gameMode === 'COOP_WAVES' ? 'YOU' : undefined,
            });
            if (this.killFeed.length > 6) this.killFeed.shift();

            if (this.gameMode === 'COOP_WAVES' && this.peerSession.role === 'host' && this.peerSession.isConnected) {
              this.peerSession.sendEvent({
                kind: 'enemyKilled',
                enemyId: enemy.id,
                isHeadshot,
                points,
                killerRole: 'host',
              });
            }

            if (Math.random() < 0.45) {
              const dropType =
                this.player.hp < 60 ? 'health' : Math.random() < 0.55 ? 'ammo' : 'health';
              this.pickupManager.createPickup(dropType, enemy.group.position, false);
              if (this.gameMode === 'COOP_WAVES' && this.peerSession.role === 'host') {
                this.sendPickupSyncNow();
              }
            }
          }
        }
      } else if (userData && userData.remotePlayer && this.gameMode === 'PVP_1V1') {
        const isHeadshot = Boolean(userData.isHead);
        const damage = isHeadshot ? 70 : 35;

        this.spawnImpactEffects(hit.point, normal, true);
        if (this.peerSpawnProtection <= 0) {
          this.audio.playHit(isHeadshot);
          if (isHeadshot) {
            this.triggerGamepadRumble(75, 0.65, 0.9);
          }
          this.hitMarkerTimer = 0.16;
          this.hitMarkerHeadshot = isHeadshot;
          this.lastPvpHitWasHeadshot = isHeadshot;
          this.floatingDamages.push({
            id: this.nextDamageId++,
            worldPos: hit.point.clone().add(new THREE.Vector3(0, 0.25, 0)),
            amount: damage,
            isHeadshot,
            age: 0,
          });
          userData.remotePlayer.flashHit(this.camera.position, isHeadshot);
          this.peerSession.sendEvent({
            kind: 'playerHit',
            damage,
            isHeadshot,
            attackerX: this.player.position.x,
            attackerY: this.player.position.y,
            attackerZ: this.player.position.z,
          });
        }
      } else {
        this.spawnImpactEffects(hit.point, normal, false);
      }
    } else {
      // Sky shot tracer
      this.shotEnd
        .copy(this.camera.position)
        .addScaledVector(this.raycaster.ray.direction, 90);
      this.spawnShotBallistics(this.shotEnd, this.shotMuzzle);
    }

    if (this.gameMode !== 'SOLO' && this.peerSession.isConnected) {
      this.peerSession.sendEvent({
        kind: 'shotFired',
        fromX: this.shotMuzzle.x,
        fromY: this.shotMuzzle.y,
        fromZ: this.shotMuzzle.z,
        toX: this.shotEnd.x,
        toY: this.shotEnd.y,
        toZ: this.shotEnd.z,
        source: 'player',
      });
    }
  }

  private snapShadowCenter(center: THREE.Vector3, out: THREE.Vector3): void {
    const cam = this.dirLight.shadow.camera;
    const texel = (cam.right - cam.left) / this.dirLight.shadow.mapSize.x;
    // Light basis (sun direction is fixed: 60, 36, -71)
    _sunDir.set(60, 36, -71).normalize();
    _sunRight.crossVectors(_worldUp, _sunDir).normalize();
    _sunUp.crossVectors(_sunDir, _sunRight).normalize();
    const r = Math.round(center.dot(_sunRight) / texel) * texel;
    const u = Math.round(center.dot(_sunUp) / texel) * texel;
    const f = center.dot(_sunDir);
    out.copy(_sunRight).multiplyScalar(r).addScaledVector(_sunUp, u).addScaledVector(_sunDir, f);
  }

  private hurtSoundCooldown = 0;

  private onEnemyHitPlayer = (dmg: number, attackerPos: THREE.Vector3, role?: string): void => {
    if (this.state !== 'PLAYING' || this.matchWinner !== null) return;
    if (this.spawnProtection > 0) return;
    if (role) this.lastAttackerRole = role;
    this.player.hp = Math.max(0, this.player.hp - dmg);
    this.damageFlash = Math.min(1, this.damageFlash + 0.45);
    if (!this.lastAttackerPos) this.lastAttackerPos = new THREE.Vector3();
    this.lastAttackerPos.copy(attackerPos);
    this.damageAngleTimer = 1.1;
    // Bursts land several rounds quickly: one grunt per burst, not per bullet
    if (this.player.hp <= 0) {
      if (this.gameMode !== 'SOLO') this.deaths++;
      this.audio.playPlayerDeath();
      this.triggerGamepadRumble(320, 1.0, 0.7);
      this.state = 'GAMEOVER';
      this.isMouseDown = false;
      this.clearScopeInput();
      if (document.pointerLockElement) {
        document.exitPointerLock();
      }
      if (this.gameMode !== 'SOLO' && this.peerSession.isConnected) {
        this.sendPlayerStateNow();
      }
      this.emitHud();
      return;
    }

    const now = this.clock.elapsedTime;
    if (now > this.hurtSoundCooldown) {
      this.hurtSoundCooldown = now + 0.25;
      this.audio.playHurt();
    }
    this.triggerGamepadRumble(140, 0.8, 0.45);
  };

  /** Every enemy round: tracer from their muzzle plus a distance-attenuated gunshot. */
  private onEnemyShot = (from: THREE.Vector3, to: THREE.Vector3, _hit: boolean): void => {
    this.spawnTracer(from, to, 0xffb35c, 0.09);
    const dx = from.x - this.player.position.x;
    const dz = from.z - this.player.position.z;
    const dist = Math.hypot(dx, dz);
    // Pan by the shooter's bearing relative to where the player is looking
    const rightX = Math.cos(this.player.yaw);
    const rightZ = -Math.sin(this.player.yaw);
    const pan = dist > 0.01 ? THREE.MathUtils.clamp((dx * rightX + dz * rightZ) / dist, -1, 1) : 0;
    this.audio.playEnemyShot(dist, pan);
  };

  /** Generic pooled tracer between two world points. */
  private spawnTracer(from: THREE.Vector3, to: THREE.Vector3, color: number, life: number): void {
    const dist = from.distanceTo(to);
    if (dist < 1.2) return;
    const tr = this.tracerPool[this.tracerIndex];
    this.tracerIndex = (this.tracerIndex + 1) % this.tracerPool.length;
    tr.active = true;
    tr.life = 0;
    tr.maxLife = life;
    tr.mesh.position.copy(from);
    tr.mesh.lookAt(to);
    tr.mesh.scale.set(1, 1, Math.min(dist, 95));
    const mat = tr.mesh.material as THREE.MeshBasicMaterial;
    mat.color.setHex(color);
    mat.opacity = 0.85;
    tr.mesh.visible = true;
  }

  /** Player bullets passing within ~1.8 m of an enemy suppress them. */
  private notifyNearMisses(origin: THREE.Vector3, end: THREE.Vector3, hitEnemy: Enemy | null): void {
    _vec3A.subVectors(end, origin);
    const len = _vec3A.length();
    if (len < 0.01) return;
    _vec3A.divideScalar(len);
    for (const e of this.enemies) {
      if (e === hitEnemy || e.state !== 'CHASING') continue;
      _vec3B.set(e.group.position.x, e.group.position.y + 1.2, e.group.position.z).sub(origin);
      const t = THREE.MathUtils.clamp(_vec3B.dot(_vec3A), 0, len + 2);
      _vec3B.addScaledVector(_vec3A, -t); // perpendicular offset from the bullet path
      if (_vec3B.lengthSq() < 1.8 * 1.8) e.notifyNearMiss();
    }
  }

  private readonly shotTargets: THREE.Object3D[] = [];
  private readonly shotHits: THREE.Intersection[] = [];
  private readonly remoteEyePos = new THREE.Vector3();
  private readonly shotMuzzle = new THREE.Vector3();
  private readonly shotEnd = new THREE.Vector3();
  private readonly coopTargets: THREE.Vector3[] = [];
  private readonly groundHitResult = {
    distance: 0,
    point: new THREE.Vector3(),
    normal: new THREE.Vector3(),
    object: null as unknown as THREE.Object3D,
  };

  /**
   * First hit of a ray with the terrain heightfield or the water surface,
   * computed analytically (no triangle tests). Returns a shared object.
   */
  private intersectGround(ray: THREE.Ray, maxDist: number): typeof this.groundHitResult | null {
    const map = this.map;
    const tTerrain = map.intersectTerrain(ray.origin, ray.direction, maxDist);

    // Water plane: only counts where the terrain is below the water line.
    let tWater = -1;
    if (ray.direction.y < -1e-4) {
      const t = (CONFIG.WATER_LEVEL - ray.origin.y) / ray.direction.y;
      if (t > 0 && t < maxDist && (tTerrain < 0 || t < tTerrain)) {
        const wx = ray.origin.x + ray.direction.x * t;
        const wz = ray.origin.z + ray.direction.z * t;
        if (map.getHeightAt(wx, wz) < CONFIG.WATER_LEVEL) tWater = t;
      }
    }

    const r = this.groundHitResult;
    if (tWater > 0) {
      r.distance = tWater;
      r.point.copy(ray.origin).addScaledVector(ray.direction, tWater);
      r.normal.set(0, 1, 0);
      r.object = map.waterMesh;
      return r;
    }
    if (tTerrain > 0) {
      r.distance = tTerrain;
      r.point.copy(ray.origin).addScaledVector(ray.direction, tTerrain);
      map.getNormalAt(r.point.x, r.point.z, r.normal);
      r.object = map.terrainMesh;
      return r;
    }
    return null;
  }

  public startGame(): void {
    this.audio.init();
    if (this.state === 'START' || this.state === 'GAMEOVER') {
      this.resetMatch();
      this.audio.playPlayerSpawn(false);
    }
    this.state = 'PLAYING';
    this.clock.getDelta();
    // Only request pointer lock for mouse/keyboard players — gamepad and touch
    // players don't use pointer lock. This goes by the last device used, not
    // "a pad is plugged in": an idle controller must not block mouse lock.
    if (this.lastInputDevice === 'mouse') {
      this.requestPointerLock();
    }
    this.emitHud();
  }

  public resumeGame(): void {
    this.audio.init();
    this.state = 'PLAYING';
    this.clock.getDelta();
    if (this.lastInputDevice === 'mouse') {
      this.requestPointerLock();
    }
    this.emitHud();
  }

  public restartGame(): void {
    if (this.gameMode !== 'SOLO') {
      this.rematchOnlineGame();
      return;
    }
    this.audio.init();
    this.resetMatch();
    this.audio.playPlayerSpawn(false);
    this.state = 'PLAYING';
    this.clock.getDelta();
    if (this.lastInputDevice === 'mouse') {
      this.requestPointerLock();
    }
    this.emitHud();
  }

  private resetMatch(): void {
    for (const e of this.enemies) {
      e.dispose(this.scene);
    }
    this.enemies = [];
    Enemy.resetSquad();
    this.deaths = 0;
    this.killFeed = [];
    this.spawnProtection = this.gameMode === 'PVP_1V1' ? 3 : 0;
    this.floatingDamages = [];
    this.matchWinner = null;

    this.placePlayerForInitialSpawn();
    this.weapon.reset();
    this.isRmbDown = false;
    this.isScopeToggled = false;
    this.pickupManager.reset(this.map);

    this.wave = 1;
    this.score = 0;
    this.kills = 0;
    this.headshots = 0;
    this.waveIntermissionTimer = 0;
    this.waveBannerTimer = 0;
    this.waveBannerText = null;
    this.damageFlash = 0;
    this.hitMarkerTimer = 0;
    this.lastAttackerPos = null;
    this.playerStateSendAccum = 0;
    this.enemyStateSendAccum = 0;

    if (this.gameMode === 'SOLO' || (this.gameMode === 'COOP_WAVES' && this.peerSession.role === 'host')) {
      this.spawnWave(1);
    } else if (this.gameMode === 'PVP_1V1') {
      this.waveBannerText = `1V1 DUEL — FIRST TO ${this.targetKills}`;
      this.waveBannerTimer = 2.6;
    }
  }

  private isRmbDown = false;
  private isScopeToggled = false;
  private isGamepadAdsDown = false;
  private isGamepadFireDown = false;
  private gamepadSprintToggled = false;
  public gamepadConnected = false;
  public gamepadName: string | null = null;
  public gamepadLayout: GamepadLayout | null = null;
  private gamepadManager = new GamepadManager();
  private isModalActive = false;
  private gamepadMove = { x: 0, z: 0, sprint: false, jump: false };
  private touchMove = { x: 0, z: 0, sprint: false };
  private isTouchFireDown = false;
  private isTouchAdsDown = false;
  private touchJumpQueued = false;
  private lastTouchTimestamp = 0;
  private readonly combinedAnalogMove = { x: 0, z: 0, sprint: false, jump: false };
  /** Which device the player last used; decides pointer lock, auto-pause, and Touch HUD visibility. */
  private lastInputDevice: 'mouse' | 'gamepad' | 'touch' = 'mouse';

  public setTouchMove(x: number, z: number, sprint: boolean): void {
    this.touchMove.x = THREE.MathUtils.clamp(x, -1, 1);
    this.touchMove.z = THREE.MathUtils.clamp(z, -1, 1);
    this.touchMove.sprint = sprint;
  }

  public addTouchLook(dx: number, dy: number): void {
    if (this.state !== 'PLAYING' || this.isModalActive || this.matchWinner !== null) return;
    this.player.onTouchLook(dx, dy, this.weapon.adsBlend, this.camera.fov);
    this.weapon.onMouseMove(dx * 0.45, dy * 0.45);
  }

  public setTouchFire(firing: boolean): void {
    if (this.state !== 'PLAYING' || this.isModalActive || this.matchWinner !== null) {
      this.isTouchFireDown = false;
      return;
    }
    const wasDown = this.isTouchFireDown;
    this.isTouchFireDown = firing;
    if (firing && !wasDown) {
      this.handleShooting();
    }
  }

  public toggleTouchAds(): void {
    if (this.state !== 'PLAYING' || this.isModalActive || this.matchWinner !== null) return;
    this.isScopeToggled = !this.isScopeToggled;
    this.syncScopeState();
    this.emitHud();
  }

  public setTouchAds(ads: boolean): void {
    this.isTouchAdsDown = ads;
    if (ads) this.isScopeToggled = false;
    this.syncScopeState();
    this.emitHud();
  }

  public triggerTouchJump(): void {
    if (this.state !== 'PLAYING' || this.isModalActive || this.matchWinner !== null) return;
    this.touchJumpQueued = true;
  }

  public triggerTouchReload(): void {
    if (this.state !== 'PLAYING' || this.isModalActive || this.matchWinner !== null) return;
    this.weapon.startReload(this.audio);
  }

  public cycleTouchZoom(): void {
    if (this.state !== 'PLAYING' || this.isModalActive || this.matchWinner !== null) return;
    this.weapon.cycleScopeZoom();
    this.emitHud();
  }

  public setModalActive(active: boolean): void {
    this.isModalActive = active;
    if (active) {
      this.clearScopeInput();
      // Opening Settings or the Atlas mid-match must stop the match, or bots
      // keep shooting (and can kill the player) behind the modal.
      this.pauseGame();
    }
  }

  /** Pause a running match and release input. No-op outside PLAYING. */
  public pauseGame(): void {
    if (this.state !== 'PLAYING') return;
    this.state = 'PAUSED';
    this.keys = {};
    this.isMouseDown = false;
    this.isGamepadFireDown = false;
    this.clearScopeInput();
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
    this.emitHud();
  }

  public getGamepadTelemetry(): GamepadTelemetry {
    return this.gamepadManager.getTelemetry();
  }

  public testGamepadRumble(): Promise<boolean> {
    return this.gamepadManager.triggerRumble(250, 0.75, 0.75);
  }

  private syncScopeState(): void {
    const wasAds = this.weapon.isAds;
    const nextAds = this.isRmbDown || this.isGamepadAdsDown || this.isTouchAdsDown || this.isScopeToggled;
    this.weapon.setAds(nextAds);
    if (!wasAds && nextAds && this.aimAssist) {
      this.adsSnapTimer = 0.14;
    } else if (!nextAds) {
      this.adsSnapTimer = 0;
    }
  }

  private findAimAssistTarget(coneCos: number): { yawDiff: number; pitchDiff: number; dist: number; dot: number } | null {
    const px = this.player.position.x;
    const py = this.player.position.y;
    const pz = this.player.position.z;
    const lookDirX = -Math.sin(this.player.yaw) * Math.cos(this.player.pitch);
    const lookDirY = Math.sin(this.player.pitch);
    const lookDirZ = -Math.cos(this.player.yaw) * Math.cos(this.player.pitch);

    let bestDot = coneCos;
    let best: { yawDiff: number; pitchDiff: number; dist: number; dot: number } | null = null;

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.state !== 'CHASING') continue;
      const dx = e.group.position.x - px;
      const dy = e.group.position.y + 1.2 - py;
      const dz = e.group.position.z - pz;
      const dist = Math.hypot(dx, dy, dz);
      if (dist < 1.5 || dist > 75) continue;

      const dot = (dx * lookDirX + dy * lookDirY + dz * lookDirZ) / dist;
      if (dot <= bestDot) continue;

      if (this.map) {
        let blocked = false;
        for (let s = 1; s <= 4; s++) {
          const t = s / 5;
          const sy = py + dy * t;
          const terrainY = this.map.getHeightAt(px + dx * t, pz + dz * t);
          if (sy < terrainY + 0.1) {
            blocked = true;
            break;
          }
        }
        if (blocked) continue;
      }

      const targetYaw = Math.atan2(-dx, -dz);
      let yawDiff = targetYaw - this.player.yaw;
      while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
      while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
      const targetPitch = Math.asin(THREE.MathUtils.clamp(dy / dist, -0.95, 0.95));
      const pitchDiff = targetPitch - this.player.pitch;

      bestDot = dot;
      best = { yawDiff, pitchDiff, dist, dot };
    }

    return best;
  }

  private clearScopeInput(): void {
    this.isRmbDown = false;
    this.isGamepadAdsDown = false;
    this.isGamepadFireDown = false;
    this.isTouchAdsDown = false;
    this.isTouchFireDown = false;
    this.touchJumpQueued = false;
    this.isScopeToggled = false;
    this.gamepadSprintToggled = false;
    this.gamepadMove.x = 0;
    this.gamepadMove.z = 0;
    this.gamepadMove.sprint = false;
    this.gamepadMove.jump = false;
    this.touchMove.x = 0;
    this.touchMove.z = 0;
    this.touchMove.sprint = false;
    this.weapon.setAds(false);
  }

  private onGamepadConnected = (): void => {
    this.pollGamepad(0);
  };

  private onGamepadDisconnected = (): void => {
    this.pollGamepad(0);
  };

  private onWindowFocus = (): void => {
    this.pollGamepad(0);
  };

  private triggerGamepadRumble(
    durationMs: number,
    strongMagnitude: number,
    weakMagnitude: number
  ): void {
    void this.gamepadManager.triggerRumble(durationMs, strongMagnitude, weakMagnitude);
  }

  public pollGamepad(dt: number): void {
    const pad = this.gamepadManager.poll();

    const wasConnected = this.gamepadConnected;
    const wasName = this.gamepadName;
    const wasLayout = this.gamepadLayout;
    this.gamepadConnected = Boolean(pad);
    this.gamepadName = pad ? pad.name : null;
    this.gamepadLayout = pad ? pad.layout : null;

    if (
      wasConnected !== this.gamepadConnected ||
      wasName !== this.gamepadName ||
      wasLayout !== this.gamepadLayout
    ) {
      // Controller unplugged or out of battery mid-match: pause rather than
      // leave the player standing still while bots attack.
      if (!pad && this.lastInputDevice === 'gamepad') {
        this.pauseGame();
      }
      this.emitHud();
    }

    if (pad && GamepadManager.isActivelyUsed(pad)) {
      if (this.lastInputDevice !== 'gamepad') {
        this.lastInputDevice = 'gamepad';
        if (document.pointerLockElement) {
          document.exitPointerLock();
        }
        this.emitHud();
      }
    }

    if (!pad) {
      this.gamepadSprintToggled = false;
      this.gamepadMove.x = 0;
      this.gamepadMove.z = 0;
      this.gamepadMove.sprint = false;
      this.gamepadMove.jump = false;
      this.isGamepadFireDown = false;
      this.isGamepadAdsDown = false;
      return;
    }

    // Suppress in-game actions if a full-screen modal (Settings or Atlas) is active
    if (this.isModalActive) {
      this.gamepadMove.x = 0;
      this.gamepadMove.z = 0;
      this.gamepadMove.sprint = false;
      this.gamepadMove.jump = false;
      this.isGamepadFireDown = false;
      return;
    }

    // Menus (title, pause, death, settings) are navigated by the UI layer.
    // The engine only handles the controller during combat.
    if (this.state === 'PLAYING') {
      // 1. Start / Options pauses game (Back / View opens the map: handled by the UI)
      if (pad.justPressed.start) {
        this.audio.playUiSound('back');
        this.pauseGame();
        return;
      }

      if (this.matchWinner !== null) {
        this.gamepadMove.x = 0;
        this.gamepadMove.z = 0;
        this.gamepadMove.sprint = false;
        this.gamepadMove.jump = false;
        this.isGamepadFireDown = false;
        return;
      }

      // 4. Left Stick Analog Movement (deadzone & curve already applied in GamepadManager)
      this.gamepadMove.x = pad.leftStick.x;
      this.gamepadMove.z = pad.leftStick.y;

      if (pad.justPressed.ls) {
        this.gamepadSprintToggled = !this.gamepadSprintToggled;
        if (this.gamepadSprintToggled && this.isScopeToggled) {
          this.isScopeToggled = false;
          this.syncScopeState();
        }
      }
      if (pad.leftStick.magnitude < 0.15) {
        this.gamepadSprintToggled = false;
      }
      this.gamepadMove.jump = pad.justPressed.a; // Edge-triggered Jump to prevent bunny-hopping

      // 5. Left Trigger (LT / L2) & R3 Scope / ADS + Magnification
      const ltHeld = pad.buttons.lt;
      if (ltHeld !== this.isGamepadAdsDown) {
        this.isGamepadAdsDown = ltHeld;
        if (ltHeld) {
          this.isScopeToggled = false;
          this.gamepadSprintToggled = false;
        }
        this.syncScopeState();
        this.emitHud();
      }

      if (pad.justPressed.rs) {
        if (ltHeld) {
          this.weapon.cycleScopeZoom();
        } else {
          this.isScopeToggled = !this.isScopeToggled;
          if (this.isScopeToggled) {
            this.gamepadSprintToggled = false;
          }
          this.syncScopeState();
        }
        this.emitHud();
      }

      this.gamepadMove.sprint =
        !this.weapon.isAds && (this.gamepadSprintToggled || pad.buttons.lb);

      if (this.weapon.isAds) {
        if (pad.justPressed.lb || pad.justPressed.y) {
          this.weapon.cycleScopeZoom();
          this.emitHud();
        } else if (pad.justPressed.dpadUp) {
          this.weapon.stepScopeZoom(1);
          this.emitHud();
        } else if (pad.justPressed.dpadDown) {
          this.weapon.stepScopeZoom(-1);
          this.emitHud();
        } else if (pad.justPressed.b && this.isScopeToggled) {
          this.isScopeToggled = false;
          this.syncScopeState();
          this.emitHud();
        }
      } else {
        if (pad.justPressed.y || pad.justPressed.b) {
          this.weapon.startInspect();
        }
      }

      // 6. X / Square = Reload
      if (pad.justPressed.x) {
        this.weapon.startReload(this.audio);
      }

      // 7. Right Trigger (RT) or Right Bumper (RB) = Fire
      this.isGamepadFireDown = pad.buttons.rt || pad.buttons.rb;

      // 8. Right Stick Look + Precision Response Curve + Aim Assist
      const rx = pad.rightStick.x;
      const ry = pad.rightStick.y;
      const rMag = pad.rightStick.magnitude;

      if (rMag > 0.001) {
        const fovRatio =
          Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5)) /
          Math.tan(THREE.MathUtils.degToRad(this.baseFov * 0.5));
        const adsLookScale = THREE.MathUtils.lerp(
          1.0,
          Math.max(0.24, fovRatio * 1.05),
          this.weapon.adsBlend
        );

        let assistSlowdown = 1.0;
        let assistYawDelta = 0;
        let assistPitchDelta = 0;
        if (this.aimAssist) {
          const coneCos = this.weapon.adsBlend > 0.3 ? 0.994 : 0.988;
          const target = this.findAimAssistTarget(coneCos);
          if (target) {
            assistSlowdown = 0.58;
            assistYawDelta = target.yawDiff * 1.9 * dt;
            assistPitchDelta = target.pitchDiff * 1.35 * dt;
          }
        }

        const baseYawSpeed = 2.75 * adsLookScale * assistSlowdown;
        const basePitchSpeed = 1.85 * adsLookScale * assistSlowdown;

        const padSens = this.player.sensitivityMul * THREE.MathUtils.lerp(1, this.player.adsSensitivityMul, this.weapon.adsBlend);
        this.player.yaw -= rx * baseYawSpeed * padSens * dt - assistYawDelta;
        const maxPitch = Math.PI / 2 - 0.08;
        this.player.pitch = THREE.MathUtils.clamp(
          this.player.pitch - ry * (this.player.invertY ? -1 : 1) * basePitchSpeed * padSens * dt + assistPitchDelta,
          -maxPitch,
          maxPitch
        );

        this.weapon.onMouseMove(rx * 16, ry * 16);
      }
    }
  }

  private requestPointerLock(): void {
    try {
      const el = this.renderer.domElement;
      if (el.requestPointerLock) {
        const promise = el.requestPointerLock() as unknown as Promise<void>;
        if (promise && typeof promise.catch === 'function') {
          promise.catch(() => {});
        }
      }
    } catch {
      // Ignore pointer lock restriction in constrained sandboxes
    }
  }

  private bindEvents(): void {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('focus', this.onWindowFocus);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    window.addEventListener('mousedown', this.onAnyMouseDown, true);
    window.addEventListener('touchstart', this.onGlobalTouchStart, { passive: true, capture: true });
    window.addEventListener('resize', this.onResize);
    window.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('gamepadconnected', this.onGamepadConnected);
    window.addEventListener('gamepaddisconnected', this.onGamepadDisconnected);
    window.addEventListener('webkitgamepadconnected', this.onGamepadConnected);
    window.addEventListener('webkitgamepaddisconnected', this.onGamepadDisconnected);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    document.addEventListener('mousemove', this.onMouseMove);
    this.renderer.domElement.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
  }

  private onContextMenu = (e: MouseEvent): void => {
    if (this.state === 'PLAYING' || e.target === this.renderer.domElement) {
      e.preventDefault();
    }
  };

  private onWheel = (e: WheelEvent): void => {
    if (this.state !== 'PLAYING' || this.matchWinner !== null || !this.weapon.isAds) return;
    if (Math.abs(e.deltaY) < 1) return;
    e.preventDefault();
    // Scroll up zooms in (+1), scroll down zooms out (-1)
    this.weapon.stepScopeZoom(e.deltaY < 0 ? 1 : -1);
    this.emitHud();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    const wasTouch = this.lastInputDevice === 'touch';
    this.lastInputDevice = 'mouse';
    if (wasTouch) this.emitHud();
    // While Settings/Atlas is open, keys belong to the menu, not the player.
    if (this.isModalActive) return;
    this.keys[e.code] = true;

    // Dev builds only: F3 collider outlines, F4 new map seed
    if (import.meta.env.DEV && e.code === 'F3') {
      e.preventDefault();
      this.debugMode = !this.debugMode;
      if (this.map) {
        this.map.colliderDebugGroup.visible = this.debugMode;
      }
      this.emitHud();
      return;
    }

    if (import.meta.env.DEV && e.code === 'F4') {
      e.preventDefault();
      this.regenerateNewSeed();
      return;
    }

    if (this.state === 'PLAYING') {
      if (e.code === 'Escape') {
        this.audio.playUiSound('back');
        this.pauseGame();
        return;
      }
      if (this.matchWinner !== null) return;
      if (e.code === 'KeyR') {
        this.weapon.startReload(this.audio);
      } else if (e.code === 'KeyF') {
        this.weapon.startInspect();
      } else if (e.code === 'KeyQ' && !e.repeat) {
        this.isScopeToggled = !this.isScopeToggled;
        this.syncScopeState();
        this.emitHud();
      } else if (e.code === 'KeyV' && !e.repeat) {
        this.weapon.cycleScopeZoom();
        this.emitHud();
      } else if ((e.code === 'ShiftLeft' || e.code === 'ShiftRight') && this.isScopeToggled) {
        this.isScopeToggled = false;
        this.syncScopeState();
      }
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys[e.code] = false;
  };

  private onWindowBlur = (): void => {
    this.keys = {};
    this.isMouseDown = false;
    this.clearScopeInput();
    // Alt-tab, clicking another monitor, etc. pauses for every input device.
    this.pauseGame();
  };

  private onVisibilityChange = (): void => {
    if (document.hidden) this.pauseGame();
  };

  private onGlobalTouchStart = (): void => {
    this.lastTouchTimestamp = performance.now();
    if (this.lastInputDevice !== 'touch') {
      this.lastInputDevice = 'touch';
      if (document.pointerLockElement) {
        document.exitPointerLock();
      }
      this.emitHud();
    }
  };

  private isSyntheticMouseEvent(e: MouseEvent): boolean {
    if (performance.now() - this.lastTouchTimestamp < 750) return true;
    const caps = (e as unknown as { sourceCapabilities?: { firesTouchEvents?: boolean } }).sourceCapabilities;
    return Boolean(caps?.firesTouchEvents);
  }

  private onAnyMouseDown = (e: MouseEvent): void => {
    if (this.isSyntheticMouseEvent(e)) return;
    const wasTouch = this.lastInputDevice === 'touch';
    this.lastInputDevice = 'mouse';
    if (wasTouch) this.emitHud();
  };

  private onPointerLockChange = (): void => {
    if (!document.pointerLockElement && this.state === 'PLAYING' && this.matchWinner === null) {
      if (this.isModalActive) return;
      // Gamepad and touch players don't use pointer lock.
      if (this.lastInputDevice !== 'mouse') return;
      this.pauseGame();
    }
  };

  private onMouseMove = (e: MouseEvent): void => {
    if (this.isSyntheticMouseEvent(e)) return;
    if (Math.abs(e.movementX) + Math.abs(e.movementY) > 3) {
      const wasTouch = this.lastInputDevice === 'touch';
      this.lastInputDevice = 'mouse';
      if (wasTouch) this.emitHud();
    }
    if (this.state !== 'PLAYING' || this.matchWinner !== null || this.lastInputDevice === 'touch') return;
    if (
      document.pointerLockElement === this.renderer.domElement ||
      this.isMouseDown ||
      this.weapon.isAds
    ) {
      this.player.onMouseMove(e.movementX, e.movementY, this.weapon.adsBlend, this.camera.fov);
      this.weapon.onMouseMove(e.movementX, e.movementY);
    }
  };

  private onMouseDown = (e: MouseEvent): void => {
    if (this.state !== 'PLAYING' || this.isModalActive || this.matchWinner !== null) return;
    if (this.isSyntheticMouseEvent(e) || this.lastInputDevice === 'touch') return;
    if (document.pointerLockElement !== this.renderer.domElement) {
      this.requestPointerLock();
    }
    if (e.button === 0) {
      this.isMouseDown = true;
      this.handleShooting();
    } else if (e.button === 2) {
      e.preventDefault();
      this.isRmbDown = true;
      this.isScopeToggled = false;
      this.syncScopeState();
    }
  };

  private onMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) {
      this.isMouseDown = false;
    } else if (e.button === 2) {
      this.isRmbDown = false;
      this.syncScopeState();
    }
  };

  private onResize = (): void => {
    if (this.isDisposed) return;
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.viewmodelCamera.aspect = w / h;
    this.viewmodelCamera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.post.setSize(w, h);
  };

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || !gl.fenceSync) {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.isDisposed) return;
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private startLoop(): void {
    const tick = () => {
      if (this.isDisposed) return;
      const rawDt = this.clock.getDelta();
      const dt = Math.min(rawDt, 0.05);

      // Measure real FPS
      this.frameCounter++;
      this.fpsAccum += rawDt;
      if (this.fpsAccum >= 0.5) {
        this.fps = Math.round(this.frameCounter / this.fpsAccum);
        this.frameCounter = 0;
        this.fpsAccum = 0;
      }

      this.pollGamepad(dt);
      this.update(dt);

      // Adaptive resolution: trade a little sharpness for a steady frame rate.
      if (!this.isSoftwareGl && this.resScaler.update(rawDt)) {
        const pr = this.basePixelRatio * this.resScaler.scale;
        this.renderer.setPixelRatio(pr);
        const w = this.container.clientWidth || window.innerWidth;
        const h = this.container.clientHeight || window.innerHeight;
        this.renderer.setSize(w, h);
        this.post.setPixelRatio(pr);
      }

      // Still slow at minimum resolution for 4 s: step the preset down once
      // (only if the player hasn't chosen a preset themselves).
      if (!this.isSoftwareGl && !this.userPickedQuality && this.quality !== 'LOW') {
        if (this.resScaler.scale <= 0.56 && this.resScaler.averageMs > 22 && rawDt < 0.25) {
          this.slowFrameTime += rawDt;
          if (this.slowFrameTime > 4) {
            this.slowFrameTime = 0;
            const lower: QualityPreset = this.quality === 'HIGH' ? 'MEDIUM' : 'LOW';
            this.setQuality(lower, true);
            this.resScaler.reset();
            this.waveBannerText = `GRAPHICS SET TO ${lower} FOR SMOOTHER PLAY`;
            this.waveBannerTimer = 2.5;
          }
        } else {
          this.slowFrameTime = 0;
        }
      }

      // Shadows: every frame on HIGH, every other frame on MEDIUM/LOW (the
      // shadow pass redraws every caster; at 30 Hz the lag is not noticeable).
      if (this.renderer.shadowMap.enabled) {
        this.shadowFrame++;
        this.renderer.shadowMap.autoUpdate = this.quality === 'HIGH';
        if (!this.renderer.shadowMap.autoUpdate && this.shadowFrame % 2 === 0) {
          this.renderer.shadowMap.needsUpdate = true;
        }
      }

      this.post.render(this.weapon.group.visible);

      if (this.isSoftwareGl) {
        this.afterDraw(tick);
      } else {
        this.frameId = requestAnimationFrame(tick);
      }
    };

    this.clock.start();
    tick();
  }

  private static readonly noop = (): void => {};

  private handleCoopEnemyHit(dmg: number, enemyPos: THREE.Vector3, role?: string): void {
    const hostAlive = this.state !== 'GAMEOVER';
    const guestAlive = Boolean(this.remotePlayer && this.remotePlayer.alive);

    if (!hostAlive && !guestAlive) return;
    if (hostAlive && !guestAlive) {
      this.onEnemyHitPlayer(dmg, enemyPos, role);
      return;
    }
    if (!hostAlive && guestAlive && this.remotePlayer) {
      if (this.peerSpawnProtection <= 0 && this.peerSession.isConnected) {
        this.peerSession.sendEvent({
          kind: 'playerHit',
          damage: dmg,
          isHeadshot: false,
          attackerX: enemyPos.x,
          attackerY: enemyPos.y,
          attackerZ: enemyPos.z,
          killerRole: role,
        });
      }
      return;
    }

    if (this.remotePlayer) {
      const hdx = this.player.position.x - enemyPos.x;
      const hdz = this.player.position.z - enemyPos.z;
      const gdx = this.remotePlayer.group.position.x - enemyPos.x;
      const gdz = this.remotePlayer.group.position.z - enemyPos.z;
      if (hdx * hdx + hdz * hdz <= gdx * gdx + gdz * gdz) {
        this.onEnemyHitPlayer(dmg, enemyPos, role);
      } else if (this.peerSpawnProtection <= 0 && this.peerSession.isConnected) {
        this.peerSession.sendEvent({
          kind: 'playerHit',
          damage: dmg,
          isHeadshot: false,
          attackerX: enemyPos.x,
          attackerY: enemyPos.y,
          attackerZ: enemyPos.z,
          killerRole: role,
        });
      }
    }
  }

  private handleHostEnemyShot(enemy: Enemy, from: THREE.Vector3, to: THREE.Vector3): void {
    this.onEnemyShot(from, to, false);
    if (this.peerSession.isConnected) {
      this.peerSession.sendEvent({
        kind: 'shotFired',
        fromX: from.x,
        fromY: from.y,
        fromZ: from.z,
        toX: to.x,
        toY: to.y,
        toZ: to.z,
        source: 'enemy',
        enemyId: enemy.id,
      });
    }
  }

  private update(dt: number): void {
    if (!this.map || this.isGenerating) return;

    const elapsed = this.clock.getElapsedTime();

    if (this.state === 'START') {
      if (Math.abs(this.camera.fov - this.baseFov) > 0.05) {
        this.camera.fov = this.baseFov;
        this.camera.updateProjectionMatrix();
      }
      this.titleOrbitAngle += dt * 0.16;
      const ox = Math.sin(this.titleOrbitAngle) * 52;
      const oz = Math.cos(this.titleOrbitAngle) * 52;
      this.camera.position.set(ox, 22, oz);
      this.camera.lookAt(0, 8, 0);
      this.weapon.group.visible = false;
      this.map.update(dt, elapsed, 0, 0);
      this.audio.updateAmbience(dt, ox, 22, oz, this.titleOrbitAngle, this.map, false);
      if (!this.loadingDone) {
        this.hudAccum += dt;
        if (this.hudAccum >= 1 / 15) {
          this.hudAccum = 0;
          this.emitHud();
        }
      }
      return;
    }

    if (this.gameMode === 'SOLO' && this.state !== 'PLAYING') {
      this.weapon.group.visible = true;
      this.viewmodelCamera.position.copy(this.camera.position);
      this.viewmodelCamera.quaternion.copy(this.camera.quaternion);
      this.audio.updateAmbience(
        dt,
        this.player.position.x,
        this.player.position.y - this.player.eyeHeight,
        this.player.position.z,
        this.player.yaw,
        this.map,
        false
      );
      return;
    }

    const canControlPlayer =
      this.state === 'PLAYING' && !this.isModalActive && this.matchWinner === null;

    this.weapon.group.visible = this.state !== 'GAMEOVER';

    // 1. Update Player, Weapon, Camera ADS FOV Zoom, Spatial Valley Ambience, and Map
    if (canControlPlayer) {
      this.combinedAnalogMove.x = THREE.MathUtils.clamp(this.gamepadMove.x + this.touchMove.x, -1, 1);
      this.combinedAnalogMove.z = THREE.MathUtils.clamp(this.gamepadMove.z + this.touchMove.z, -1, 1);
      this.combinedAnalogMove.sprint = this.gamepadMove.sprint || this.touchMove.sprint;
      this.combinedAnalogMove.jump = this.gamepadMove.jump || this.touchJumpQueued;
      this.touchJumpQueued = false;

      this.player.update(
        dt,
        this.keys,
        this.map,
        this.camera,
        this.audio,
        (rx, rz) => {
          this.spawnWaterRipple(rx, rz, 1.85);
        },
        this.weapon.adsBlend,
        this.combinedAnalogMove,
        () => {
          this.triggerGamepadRumble(65, 0.5, 0.35);
        }
      );
      this.audio.updateAmbience(
        dt,
        this.player.position.x,
        this.player.position.y - this.player.eyeHeight,
        this.player.position.z,
        this.player.yaw,
        this.map,
        true
      );
      this.weapon.update(
        dt,
        this.player.isMoving,
        this.player.isSprinting,
        this.player.isGrounded
      );

      if (this.aimAssist) {
        const maxPitch = Math.PI / 2 - 0.08;
        if (this.adsSnapTimer > 0 && this.weapon.isAds) {
          const snapTarget = this.findAimAssistTarget(0.965);
          if (snapTarget) {
            const factor = Math.min(1, 14 * dt);
            this.player.yaw += snapTarget.yawDiff * factor;
            this.player.pitch = THREE.MathUtils.clamp(
              this.player.pitch + snapTarget.pitchDiff * factor,
              -maxPitch,
              maxPitch
            );
          }
          this.adsSnapTimer = Math.max(0, this.adsSnapTimer - dt);
        } else if (this.weapon.isAds || this.isMouseDown || this.isGamepadFireDown || this.isTouchFireDown) {
          const trackTarget = this.findAimAssistTarget(this.weapon.isAds ? 0.995 : 0.99);
          if (trackTarget) {
            this.player.yaw += trackTarget.yawDiff * Math.min(1, 1.15 * dt);
            this.player.pitch = THREE.MathUtils.clamp(
              this.player.pitch + trackTarget.pitchDiff * Math.min(1, 0.95 * dt),
              -maxPitch,
              maxPitch
            );
          }
        }
      }

      // Optical variable magnification zoom when scoping through the ACR EOTech sight (2.0x / 3.0x / 4.0x)
      const baseHalfTan = Math.tan(THREE.MathUtils.degToRad(this.baseFov * 0.5));
      const scopedWorldFov = THREE.MathUtils.radToDeg(
        2 * Math.atan(baseHalfTan / this.weapon.scopeZoom)
      );
      const targetFov = THREE.MathUtils.lerp(this.baseFov, scopedWorldFov, this.weapon.adsBlend);
      if (Math.abs(this.camera.fov - targetFov) > 0.01) {
        this.camera.fov = targetFov;
        this.camera.updateProjectionMatrix();
      }

      const scopedVmFov = THREE.MathUtils.lerp(40, 35, (this.weapon.scopeZoom - 2) / 2);
      const vmTargetFov = THREE.MathUtils.lerp(54, scopedVmFov, this.weapon.adsBlend);
      if (Math.abs(this.viewmodelCamera.fov - vmTargetFov) > 0.01) {
        this.viewmodelCamera.fov = vmTargetFov;
        this.viewmodelCamera.updateProjectionMatrix();
      }

      if (this.isMouseDown || this.isGamepadFireDown || this.isTouchFireDown) {
        this.handleShooting();
      }
    } else {
      this.touchJumpQueued = false;
      this.audio.updateAmbience(
        dt,
        this.player.position.x,
        this.player.position.y - this.player.eyeHeight,
        this.player.position.z,
        this.player.yaw,
        this.map,
        this.state === 'PLAYING'
      );
      this.weapon.update(dt, false, false, true);
    }

    this.viewmodelCamera.position.copy(this.camera.position);
    this.viewmodelCamera.quaternion.copy(this.camera.quaternion);

    this.map.update(dt, elapsed, this.player.position.x, this.player.position.z);

    // Update player-following directional shadow camera aligned with golden-hour sun (0.60, 0.36, -0.71)
    // Snap the shadow frustum centre to whole shadow-map texels in light space,
    // so shadow edges stay still instead of shimmering as the player walks.
    this.snapShadowCenter(this.player.position, _vec3C);
    this.dirLight.position.set(_vec3C.x + 60, _vec3C.y + 36, _vec3C.z - 71);
    this.dirLight.target.position.copy(_vec3C);
    this.dirLight.target.updateMatrixWorld();

    this.vmDirLight.position.copy(this.dirLight.position);
    this.vmDirLight.target.position.copy(this.dirLight.target.position);
    this.vmDirLight.target.updateMatrixWorld();

    // Update RemotePlayer avatar interpolation at full render framerate
    this.remotePlayer?.update(dt);

    // 2. Update Enemies, Distance Culling & Wave Progression
    const maxEnemyDrawDist = CONFIG.QUALITY[this.quality].vegDrawDist + 10;
    let aliveCount = 0;

    if (this.gameMode === 'COOP_WAVES') {
      this.coopTargets.length = 0;
      if (this.state !== 'GAMEOVER') {
        this.coopTargets.push(this.player.position);
      }
      if (this.remotePlayer && this.remotePlayer.alive) {
        this.coopTargets.push(this.remotePlayer.getWorldPosition(this.remoteEyePos));
      }
    }

    if (this.gameMode !== 'PVP_1V1') {
      const isHostCoop = this.gameMode === 'COOP_WAVES' && this.peerSession.role === 'host';
      const isGuestCoop = this.gameMode === 'COOP_WAVES' && this.peerSession.role === 'guest';

      for (let i = this.enemies.length - 1; i >= 0; i--) {
        const e = this.enemies[i];
        if (isGuestCoop) {
          e.isPuppet = true;
          e.update(dt, this.coopTargets, this.map, this.enemies, FpsGameEngine.noop);
        } else if (isHostCoop) {
          e.update(
            dt,
            this.coopTargets,
            this.map,
            this.enemies,
            (dmg, pos, role) => this.handleCoopEnemyHit(dmg, pos, role),
            (from, to) => this.handleHostEnemyShot(e, from, to)
          );
        } else {
          e.update(
            dt,
            this.player.position,
            this.map,
            this.enemies,
            this.onEnemyHitPlayer,
            this.onEnemyShot
          );
        }

        if (e.state === 'DEAD') {
          e.dispose(this.scene);
          this.enemies.splice(i, 1);
        } else if (e.state === 'CHASING') {
          const dEnemy = Math.hypot(
            e.group.position.x - this.player.position.x,
            e.group.position.z - this.player.position.z
          );
          e.group.visible = dEnemy <= maxEnemyDrawDist;
          aliveCount++;
        }
      }

      const canManageWaves =
        this.gameMode === 'SOLO' || (this.gameMode === 'COOP_WAVES' && this.peerSession.role === 'host');
      if (canManageWaves && aliveCount === 0 && this.enemies.length === 0) {
        if (this.waveIntermissionTimer === 0) {
          this.waveIntermissionTimer = 3.5;
          this.score += 250;
          this.waveBannerText = `WAVE ${this.wave} CLEARED — NEXT WAVE IN 3s`;
          this.waveBannerTimer = 3.2;
          if (isHostCoop && this.peerSession.isConnected) {
            this.peerSession.sendEvent({
              kind: 'waveBanner',
              wave: this.wave,
              bannerText: this.waveBannerText,
            });
          }
        } else {
          this.waveIntermissionTimer -= dt;
          if (this.waveIntermissionTimer <= 0) {
            this.waveIntermissionTimer = 0;
            this.spawnWave(this.wave + 1);
          }
        }
      }
    }

    // 3. Update Pickups & Object Pools
    if (this.gameMode === 'SOLO') {
      this.pickupManager.update(dt, this.player, this.weapon, this.audio);
    } else if (this.peerSession.role === 'host') {
      const pickupChanged = this.pickupManager.update(dt, this.player, this.weapon, this.audio, {
        canPickUp: this.state !== 'GAMEOVER' && this.matchWinner === null,
      });
      if (pickupChanged) this.sendPickupSyncNow();
    } else {
      this.pickupManager.update(dt, this.player, this.weapon, this.audio, {
        canPickUp: this.state !== 'GAMEOVER' && this.matchWinner === null,
        isGuest: true,
        onGuestClaim: (pickupId, type) => {
          this.peerSession.sendEvent({ kind: 'pickupClaim', pickupId, type });
        },
      });
    }
    this.updatePools(dt);

    // 4. Decay HUD timers
    if (this.spawnProtection > 0) this.spawnProtection = Math.max(0, this.spawnProtection - dt);
    while (this.killFeed.length > 0 && this.clock.elapsedTime - this.killFeed[0].time > 4.5) this.killFeed.shift();
    if (this.hitMarkerTimer > 0) this.hitMarkerTimer = Math.max(0, this.hitMarkerTimer - dt);
    if (this.damageFlash > 0) this.damageFlash = Math.max(0, this.damageFlash - dt * 1.8);
    if (this.damageAngleTimer > 0) {
      this.damageAngleTimer = Math.max(0, this.damageAngleTimer - dt);
      if (this.damageAngleTimer <= 0) this.lastAttackerPos = null;
    }
    if (this.waveBannerTimer > 0) {
      this.waveBannerTimer = Math.max(0, this.waveBannerTimer - dt);
      if (this.waveBannerTimer <= 0) this.waveBannerText = null;
    }

    // 5. Network state broadcasts (~25 Hz player state, ~20 Hz enemy state)
    if (this.gameMode !== 'SOLO' && this.peerSession.isConnected) {
      this.playerStateSendAccum += dt;
      if (this.playerStateSendAccum >= 0.04) {
        this.playerStateSendAccum %= 0.04;
        this.sendPlayerStateNow();
      }
      if (this.gameMode === 'COOP_WAVES' && this.peerSession.role === 'host') {
        this.enemyStateSendAccum += dt;
        if (this.enemyStateSendAccum >= 0.05) {
          this.enemyStateSendAccum %= 0.05;
          this.sendEnemyStateNow();
        }
      }
    }

    // The HUD is a React tree: re-rendering it every frame (60–144 Hz) costs
    // main-thread time that the renderer needs. 30 Hz is visually identical for
    // counters and bars. Events (hits, reloads, pause...) still emit at once.
    this.hudAccum += dt;
    if (this.hudAccum >= 1 / 30) {
      this.hudAccum = 0;
      this.emitHud();
    }
  }

  private hudAccum = 0;

  public emitHud(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;

    const projectedDamages: FloatingDamage[] = [];
    for (const fd of this.floatingDamages) {
      _projVec.copy(fd.worldPos).project(this.camera);
      if (_projVec.z < 1) {
        projectedDamages.push({
          id: fd.id,
          amount: fd.amount,
          isHeadshot: fd.isHeadshot,
          x: ((_projVec.x + 1) * 0.5) * w,
          y: ((-_projVec.y + 1) * 0.5) * h,
          opacity: Math.max(0, 1 - fd.age / 0.75),
        });
      }
    }

    let damageAngle: number | null = null;
    if (this.lastAttackerPos && this.damageAngleTimer > 0) {
      const dx = this.lastAttackerPos.x - this.player.position.x;
      const dz = this.lastAttackerPos.z - this.player.position.z;
      const worldAngle = Math.atan2(-dx, -dz);
      damageAngle = worldAngle - this.player.yaw;
    }

    const radarBlips: RadarBlip[] = [];
    let enemiesRemaining = 0;
    if (this.gameMode !== 'PVP_1V1') {
      for (const e of this.enemies) {
        if (e.state === 'CHASING') {
          enemiesRemaining++;
          radarBlips.push({
            x: e.group.position.x,
            z: e.group.position.z,
            type: 'enemy',
          });
        }
      }
    }
    if (
      this.gameMode === 'COOP_WAVES' &&
      this.peerSession.isConnected &&
      this.remotePlayer &&
      this.remotePlayer.alive
    ) {
      radarBlips.push({
        x: this.remotePlayer.group.position.x,
        z: this.remotePlayer.group.position.z,
        type: 'ally',
      });
    }
    for (const p of this.pickupManager.pickups) {
      if (!p.active) continue;
      radarBlips.push({
        x: p.position.x,
        z: p.position.z,
        type: p.type,
      });
    }

    const baseSpread = 8;
    const moveSpread = this.player.isMoving ? (this.player.isSprinting ? 12 : 6) : 0;
    const airSpread = !this.player.isGrounded ? 10 : 0;
    const recoilSpread = this.player.recoilPitch * 180;
    const adsSpreadFactor = THREE.MathUtils.lerp(1.0, 0.25, this.weapon.adsBlend);


    let reticleOffsetX = 0;
    let reticleOffsetY = 0;
    if (this.weapon.adsBlend > 0.05 && this.weapon.getReticleWorldPosition(_projVec)) {
      _projVec.project(this.viewmodelCamera);
      if (_projVec.z < 1) {
        reticleOffsetX = _projVec.x * w * 0.5;
        reticleOffsetY = -_projVec.y * h * 0.5;
      }
    }

    const assetFrac = this.assetsTotal > 0 ? this.assetsLoaded / this.assetsTotal : 1;
    this.onHudUpdate({
      state: this.state,
      gameMode: this.gameMode,
      netRole: this.peerSession.role,
      netStatus: this.peerSession.status,
      netError: this.peerSession.errorMessage,
      roomCode: this.peerSession.roomCode,
      pingMs: this.peerSession.pingMs,
      peerConnected: this.peerSession.isConnected,
      peerHp: this.peerHp,
      peerAlive: this.peerAlive,
      peerKills: this.peerKills,
      peerDeaths: this.peerDeaths,
      peerScore: this.peerScore,
      targetKills: this.targetKills,
      matchWinner: this.matchWinner,
      isLoading: this.isLoadingScreen(),
      loadProgress: Math.min(1, (this.generationProgress / 100) * 0.3 + assetFrac * 0.7),
      loadDetail: this.isGenerating
        ? 'Generating terrain'
        : this.assetsTotal > 0 && this.assetsLoaded < this.assetsTotal
        ? `Loading assets ${this.assetsLoaded}/${this.assetsTotal}`
        : 'Finalizing',
      quality: this.quality,
      fps: this.fps,
      playerX: this.player.position.x,
      playerY: this.player.position.y - this.player.eyeHeight,
      playerZ: this.player.position.z,
      playerYaw: this.player.yaw,
      inWater: this.player.inShallowWater,
      isSprinting: this.player.isSprinting,
      minimapSplatCanvas: this.map ? this.map.minimapSplatCanvas : null,
      deaths: this.deaths,
      spawnProtection: Math.max(0, this.spawnProtection),
      killFeed: this.killFeed.map((k) => ({ ...k, age: this.clock.elapsedTime - k.time })),
      lastAttackerRole: this.lastAttackerRole,
      hp: Math.ceil(this.player.hp),
      maxHp: this.player.maxHp,
      magAmmo: this.weapon.magAmmo,
      maxMagAmmo: this.weapon.maxMagAmmo,
      reserveAmmo: this.weapon.reserveAmmo,
      isReloading: this.weapon.isReloading,
      reloadProgress: this.weapon.isReloading
        ? Math.min(1, this.weapon.reloadTimer / this.weapon.reloadDuration)
        : 0,
      adsBlend: this.weapon.adsBlend,
      scopeZoom: this.weapon.scopeZoom,
      reticleOffsetX,
      reticleOffsetY,
      wave: this.wave,
      enemiesRemaining,
      waveBannerText: this.waveBannerText,
      score: this.score,
      kills: this.kills,
      headshots: this.headshots,
      crosshairSpread: (baseSpread + moveSpread + airSpread + recoilSpread) * adsSpreadFactor,
      hitMarkerTimer: this.hitMarkerTimer,
      hitMarkerHeadshot: this.hitMarkerHeadshot,
      damageFlash: this.damageFlash,
      damageAngle,
      isMuted: this.audio.isMuted,
      gamepadConnected: this.gamepadConnected,
      gamepadName: this.gamepadName,
      gamepadLayout: this.gamepadLayout,
      touchActive: this.lastInputDevice === 'touch',
      floatingDamages: projectedDamages,
      radarBlips,
    });
  }

  public dispose(): void {
    this.isDisposed = true;
    this.rejectHelloWaiter(new Error('Engine disposed.'));
    this.unsubPeerStatus?.();
    this.unsubPeerStatus = null;
    this.peerSession.dispose();
    if (this.remotePlayer) {
      this.remotePlayer.dispose(this.scene);
      this.remotePlayer = null;
    }
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);

    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    window.removeEventListener('mousedown', this.onAnyMouseDown, true);
    window.removeEventListener('touchstart', this.onGlobalTouchStart, true);
    window.removeEventListener('focus', this.onWindowFocus);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('gamepadconnected', this.onGamepadConnected);
    window.removeEventListener('gamepaddisconnected', this.onGamepadDisconnected);
    window.removeEventListener('webkitgamepadconnected', this.onGamepadConnected);
    window.removeEventListener('webkitgamepaddisconnected', this.onGamepadDisconnected);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    document.removeEventListener('mousemove', this.onMouseMove);
    this.renderer.domElement.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);

    if (this.map) {
      this.map.dispose(this.scene);
    }
    for (const e of this.enemies) e.dispose(this.scene);
    this.enemies = [];
    this.post.dispose();
    this.skyEnvTarget?.dispose();
    this.audio.dispose();
    this.renderer.dispose();
    // Free the WebGL context now (dev hot reloads otherwise pile up contexts).
    this.renderer.forceContextLoss();
    if (this.renderer.domElement.parentNode) {
      this.renderer.domElement.parentNode.removeChild(this.renderer.domElement);
    }
  }
}
