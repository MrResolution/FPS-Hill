/**
 * Player settings and personal records, saved in localStorage.
 * Every read/write is guarded: private windows and blocked storage fall back
 * to defaults without errors.
 */
import type { QualityPreset } from '../game/MapGenerator';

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
};

const SETTINGS_KEY = 'sector60.settings.v1';
const RECORD_KEY = 'sector60.record.v1';

export function loadSettings(): GameSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<GameSettings>) };
  } catch {
    return { ...DEFAULT_SETTINGS };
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
