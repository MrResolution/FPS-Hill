/**
 * Player settings and personal records, saved in localStorage.
 * Every read/write is guarded: private windows and blocked storage fall back
 * to defaults without errors.
 */
import type { QualityPreset } from '../game/MapGenerator';

export interface TouchControlPos {
  /** Normalized horizontal center (0..1 of viewport width) */
  x: number;
  /** Normalized vertical center (0..1 of viewport height) */
  y: number;
}

export type TouchControlId =
  | 'joystick'
  | 'leftFire'
  | 'fire'
  | 'jump'
  | 'aim'
  | 'reload'
  | 'zoom'
  | 'utility';

export type TouchHudLayout = Record<TouchControlId, TouchControlPos>;

export const DEFAULT_TOUCH_LAYOUT: TouchHudLayout = {
  joystick: { x: 0.13, y: 0.72 },
  leftFire: { x: 0.1, y: 0.44 },
  fire: { x: 0.89, y: 0.77 },
  jump: { x: 0.88, y: 0.56 },
  aim: { x: 0.76, y: 0.63 },
  reload: { x: 0.76, y: 0.81 },
  zoom: { x: 0.65, y: 0.62 },
  utility: { x: 0.9, y: 0.08 },
};

export const LEFT_HANDED_TOUCH_LAYOUT: TouchHudLayout = {
  joystick: { x: 0.87, y: 0.72 },
  leftFire: { x: 0.9, y: 0.44 },
  fire: { x: 0.11, y: 0.77 },
  jump: { x: 0.12, y: 0.56 },
  aim: { x: 0.24, y: 0.63 },
  reload: { x: 0.24, y: 0.81 },
  zoom: { x: 0.35, y: 0.62 },
  utility: { x: 0.1, y: 0.08 },
};

export type TouchJoystickMode = 'floating' | 'fixed';

export interface GameSettings {
  sensitivity: number; // 0.2 .. 3
  adsSensitivity: number; // 0.3 .. 1.5 (multiplier while aiming)
  invertY: boolean;
  aimAssist: boolean;
  fov: number; // 60 .. 105
  quality: QualityPreset | 'AUTO';
  masterVolume: number; // 0 .. 1
  ambienceVolume: number; // 0 .. 1
  showFps: boolean;
  showDamageNumbers: boolean;
  showMinimap: boolean;
  touchLookSensitivity: number; // 0.3 .. 3
  touchAdsSensitivity: number; // 0.3 .. 1.5
  touchJoystickMode: TouchJoystickMode;
  touchAutoSprint: boolean;
  touchShowLeftFire: boolean;
  touchScale: number; // 0.75 .. 1.4
  touchOpacity: number; // 0.35 .. 1
  touchLayout: TouchHudLayout;
}

export function cloneTouchLayout(layout: TouchHudLayout = DEFAULT_TOUCH_LAYOUT): TouchHudLayout {
  return {
    joystick: { ...layout.joystick },
    leftFire: { ...layout.leftFire },
    fire: { ...layout.fire },
    jump: { ...layout.jump },
    aim: { ...layout.aim },
    reload: { ...layout.reload },
    zoom: { ...layout.zoom },
    utility: { ...layout.utility },
  };
}

export const DEFAULT_SETTINGS: GameSettings = {
  sensitivity: 1,
  adsSensitivity: 1,
  invertY: false,
  aimAssist: true,
  fov: 75,
  quality: 'AUTO',
  masterVolume: 0.85,
  ambienceVolume: 0.8,
  showFps: false,
  showDamageNumbers: true,
  showMinimap: true,
  touchLookSensitivity: 1,
  touchAdsSensitivity: 0.85,
  touchJoystickMode: 'floating',
  touchAutoSprint: true,
  touchShowLeftFire: true,
  touchScale: 1,
  touchOpacity: 0.9,
  touchLayout: cloneTouchLayout(DEFAULT_TOUCH_LAYOUT),
};

const SETTINGS_KEY = 'sector60.settings.v1';
const RECORD_KEY = 'sector60.record.v1';

export function loadSettings(): GameSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS, touchLayout: cloneTouchLayout(DEFAULT_TOUCH_LAYOUT) };
    const parsed = JSON.parse(raw) as Partial<GameSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      touchLayout: {
        ...cloneTouchLayout(DEFAULT_TOUCH_LAYOUT),
        ...(parsed.touchLayout ?? {}),
      },
    };
  } catch {
    return { ...DEFAULT_SETTINGS, touchLayout: cloneTouchLayout(DEFAULT_TOUCH_LAYOUT) };
  }
}

export function saveSettings(s: GameSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // storage unavailable: settings last for this session only
  }
}

export interface PersonalRecord {
  bestWave: number;
  bestScore: number;
  totalKills: number;
}

export function loadRecord(): PersonalRecord {
  try {
    const raw = localStorage.getItem(RECORD_KEY);
    if (raw) return { bestWave: 0, bestScore: 0, totalKills: 0, ...(JSON.parse(raw) as Partial<PersonalRecord>) };
  } catch {
    // ignore
  }
  return { bestWave: 0, bestScore: 0, totalKills: 0 };
}

export function saveRecord(r: PersonalRecord): void {
  try {
    localStorage.setItem(RECORD_KEY, JSON.stringify(r));
  } catch {
    // ignore
  }
}
