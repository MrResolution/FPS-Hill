import React, { useRef } from 'react';
import { Gamepad2 } from 'lucide-react';
import { HintBar, KeyCap, PrimaryButton, SectionLabel, Segmented, SettingRow, Slider, Toggle, SecondaryButton } from './primitives';
import { cloneTouchLayout, DEFAULT_SETTINGS, DEFAULT_TOUCH_LAYOUT, type GameSettings } from './settings';
import { useMenuNav } from './useMenuNav';
import { playUiSound } from './uiAudio';
import { useFullscreen } from './fullscreen';
import type { FpsGameEngine } from '../game/FpsEngine';
import type { GamepadLayout } from '../game/GamepadManager';
import type { QualityPreset } from '../game/MapGenerator';

export type SettingsTab = 'gameplay' | 'graphics' | 'audio' | 'touch' | 'controls';
const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'gameplay', label: 'Gameplay' },
  { id: 'graphics', label: 'Graphics' },
  { id: 'audio', label: 'Audio' },
  { id: 'touch', label: 'Touch' },
  { id: 'controls', label: 'Controls' },
];

const QUALITY_INFO: Record<QualityPreset | 'AUTO', string> = {
  AUTO: 'Picks a preset for your GPU and lowers it if the frame rate drops.',
  LOW: 'Fastest. No post-processing, lighter grass and shadows.',
  MEDIUM: 'Balanced. Anti-aliasing and colour grading.',
  HIGH: 'Best looking. Adds bloom, denser grass and full-rate shadows.',
};

export function SettingsMenu({
  engine,
  enabled,
  tab,
  onTab,
  settings,
  onChange,
  activeQuality,
  gamepadName,
  gamepadLayout = null,
  onEditTouchLayout,
  onClose,
}: {
  engine: React.RefObject<FpsGameEngine | null>;
  enabled: boolean;
  tab: SettingsTab;
  onTab: (t: SettingsTab) => void;
  settings: GameSettings;
  onChange: (s: GameSettings) => void;
  activeQuality: QualityPreset;
  gamepadName: string | null;
  gamepadLayout?: GamepadLayout | null;
  onEditTouchLayout: () => void;
  onClose: () => void;
}): React.ReactElement {
  const root = useRef<HTMLDivElement | null>(null);
  const { isFullscreen, isSupported, isStandalone, needsIosHomeScreenHint, toggle } = useFullscreen();
  const set = <K extends keyof GameSettings>(k: K, v: GameSettings[K]) => onChange({ ...settings, [k]: v });
  const cycleTab = (dir: -1 | 1) => {
    const i = TABS.findIndex((t) => t.id === tab);
    playUiSound('tab');
    onTab(TABS[(i + dir + TABS.length) % TABS.length].id);
  };
  useMenuNav(engine, { enabled, root, onBack: onClose, onShoulder: cycleTab });

  return (
    <div ref={root} className="fixed inset-0 z-50 ui-fade-in">
      <div className="absolute inset-0 bg-black/75 backdrop-blur-md" />

      <div className="relative h-full flex flex-col px-[6vw] pt-[8vh] pb-[5vh]">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
          <div>
            <div className="font-display text-xs tracking-[0.35em] text-[var(--ui-accent)] uppercase mb-1">Options</div>
            <div className="font-display text-3xl sm:text-4xl font-bold tracking-[0.16em] text-white uppercase">Settings</div>
          </div>
          <div className="flex items-center gap-3">
            <SecondaryButton onClick={() => onChange({ ...DEFAULT_SETTINGS, touchLayout: cloneTouchLayout(DEFAULT_TOUCH_LAYOUT) })} sound="back">Reset</SecondaryButton>
            <PrimaryButton onClick={onClose} sound="back">Back</PrimaryButton>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 border-b border-white/10 mb-6 overflow-x-auto">
          <span className="hidden md:inline-flex mr-2">
            <KeyCap>LB</KeyCap>
          </span>
          {TABS.map((t) => (
            <button
              data-nav
              key={t.id}
              onMouseEnter={() => playUiSound('hover')}
              onClick={() => {
                if (t.id !== tab) playUiSound('tab');
                onTab(t.id);
              }}
              className={`relative shrink-0 px-4 sm:px-5 py-3 font-display text-sm font-semibold tracking-[0.2em] uppercase transition-colors cursor-pointer focus:text-white ${
                tab === t.id ? 'text-white' : 'text-white/45 hover:text-white/80'
              }`}
            >
              {t.label}
              {tab === t.id && <span className="absolute left-3 right-3 -bottom-px h-[2px] bg-[var(--ui-accent)]" />}
            </button>
          ))}
          <span className="hidden md:inline-flex ml-2">
            <KeyCap>RB</KeyCap>
          </span>
        </div>

        <div key={tab} className="flex-1 overflow-y-auto ui-scroll-y pr-2 max-w-3xl ui-rise-in">
          {tab === 'gameplay' && (
            <>
              <SectionLabel>Aim</SectionLabel>
              <SettingRow label="Look sensitivity" hint="Mouse and right stick">
                <Slider value={settings.sensitivity} min={0.2} max={3} step={0.05} onChange={(v) => set('sensitivity', v)} format={(v) => v.toFixed(2)} />
              </SettingRow>
              <SettingRow label="Aim-down-sights sensitivity" hint="Multiplier while scoped">
                <Slider value={settings.adsSensitivity} min={0.3} max={1.5} step={0.05} onChange={(v) => set('adsSensitivity', v)} format={(v) => `${v.toFixed(2)}×`} />
              </SettingRow>
              <SettingRow label="Invert vertical look">
                <Toggle value={settings.invertY} onChange={(v) => set('invertY', v)} />
              </SettingRow>
              <SettingRow label="Aim assist" hint="Target slowdown, ADS snap and gentle tracking">
                <Toggle value={settings.aimAssist} onChange={(v) => set('aimAssist', v)} />
              </SettingRow>
              <SettingRow label="Field of view" hint="Horizontal view width at 1× zoom">
                <Slider value={settings.fov} min={60} max={105} step={1} onChange={(v) => set('fov', v)} format={(v) => `${v}°`} />
              </SettingRow>

              <div className="h-6" />
              <SectionLabel>Interface</SectionLabel>
              <SettingRow label="Minimap">
                <Toggle value={settings.showMinimap} onChange={(v) => set('showMinimap', v)} />
              </SettingRow>
              <SettingRow label="Damage numbers">
                <Toggle value={settings.showDamageNumbers} onChange={(v) => set('showDamageNumbers', v)} />
              </SettingRow>
              <SettingRow label="FPS counter">
                <Toggle value={settings.showFps} onChange={(v) => set('showFps', v)} />
              </SettingRow>
            </>
          )}

          {tab === 'graphics' && (
            <>
              <SectionLabel>Display</SectionLabel>
              <SettingRow
                label="Fullscreen"
                hint={
                  isStandalone
                    ? 'Running in standalone fullscreen mode.'
                    : needsIosHomeScreenHint
                    ? 'On iPhone Safari, tap Share → Add to Home Screen for fullscreen.'
                    : isSupported
                    ? 'Expands the game edge-to-edge and locks landscape on mobile/tablet.'
                    : 'Not supported by this browser.'
                }
              >
                <Toggle
                  value={isFullscreen}
                  onChange={() => {
                    if (isSupported && !isStandalone) toggle();
                  }}
                />
              </SettingRow>

              <div className="h-6" />
              <SectionLabel>Quality</SectionLabel>
              <SettingRow
                label="Graphics preset"
                hint={settings.quality === 'AUTO' ? `${QUALITY_INFO.AUTO} Currently ${activeQuality}.` : QUALITY_INFO[settings.quality]}
              >
                <Segmented
                  value={settings.quality}
                  onChange={(v) => set('quality', v)}
                  options={[
                    { value: 'AUTO', label: 'Auto' },
                    { value: 'LOW', label: 'Low' },
                    { value: 'MEDIUM', label: 'Med' },
                    { value: 'HIGH', label: 'High' },
                  ]}
                />
              </SettingRow>
              <p className="text-xs text-[var(--ui-dim)] mt-4 max-w-xl leading-relaxed">
                Render resolution scales automatically to keep the frame rate smooth. Shadows, grass density, draw distance and
                post-processing follow the preset.
              </p>
            </>
          )}

          {tab === 'audio' && (
            <>
              <SectionLabel>Volume</SectionLabel>
              <SettingRow label="Master volume">
                <Slider value={settings.masterVolume} min={0} max={1} step={0.01} onChange={(v) => set('masterVolume', v)} format={(v) => `${Math.round(v * 100)}`} />
              </SettingRow>
              <SettingRow label="Ambience" hint="Forest, wind and river">
                <Slider value={settings.ambienceVolume} min={0} max={1} step={0.01} onChange={(v) => set('ambienceVolume', v)} format={(v) => `${Math.round(v * 100)}`} />
              </SettingRow>
            </>
          )}

          {tab === 'touch' && (
            <>
              <SectionLabel>Screen Look &amp; Stick</SectionLabel>
              <SettingRow label="Touch look sensitivity" hint="Drag speed when rotating the camera">
                <Slider
                  value={settings.touchLookSensitivity}
                  min={0.3}
                  max={3}
                  step={0.05}
                  onChange={(v) => set('touchLookSensitivity', v)}
                  format={(v) => v.toFixed(2)}
                />
              </SettingRow>
              <SettingRow label="Touch ADS sensitivity" hint="Multiplier while aiming down sights">
                <Slider
                  value={settings.touchAdsSensitivity}
                  min={0.3}
                  max={1.5}
                  step={0.05}
                  onChange={(v) => set('touchAdsSensitivity', v)}
                  format={(v) => `${v.toFixed(2)}×`}
                />
              </SettingRow>
              <SettingRow label="Joystick mode" hint="Floating spawns under thumb; Fixed stays anchored">
                <Segmented
                  value={settings.touchJoystickMode}
                  onChange={(v) => set('touchJoystickMode', v)}
                  options={[
                    { value: 'floating', label: 'Floating' },
                    { value: 'fixed', label: 'Fixed' },
                  ]}
                />
              </SettingRow>
              <SettingRow label="Auto-sprint on stick push" hint="Pushing move stick to top notch triggers sprint">
                <Toggle value={settings.touchAutoSprint} onChange={(v) => set('touchAutoSprint', v)} />
              </SettingRow>
              <SettingRow label="Secondary fire button" hint="Extra fire trigger on the movement side">
                <Toggle value={settings.touchShowLeftFire} onChange={(v) => set('touchShowLeftFire', v)} />
              </SettingRow>

              <div className="h-6" />
              <SectionLabel>Mobile HUD Appearance &amp; Placement</SectionLabel>
              <SettingRow label="Button &amp; stick size">
                <Slider
                  value={settings.touchScale}
                  min={0.75}
                  max={1.4}
                  step={0.05}
                  onChange={(v) => set('touchScale', v)}
                  format={(v) => `${Math.round(v * 100)}%`}
                />
              </SettingRow>
              <SettingRow label="HUD opacity">
                <Slider
                  value={settings.touchOpacity}
                  min={0.35}
                  max={1}
                  step={0.05}
                  onChange={(v) => set('touchOpacity', v)}
                  format={(v) => `${Math.round(v * 100)}%`}
                />
              </SettingRow>
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <PrimaryButton onClick={onEditTouchLayout}>Customize HUD layout</PrimaryButton>
                <SecondaryButton
                  onClick={() => set('touchLayout', cloneTouchLayout(DEFAULT_TOUCH_LAYOUT))}
                  sound="back"
                >
                  Reset HUD positions
                </SecondaryButton>
              </div>
            </>
          )}

          {tab === 'controls' && <ControlsReference gamepadName={gamepadName} gamepadLayout={gamepadLayout} />}
        </div>

        <div className="mt-5 pt-4 border-t border-white/10">
          <HintBar
            hints={[
              { keys: ['Esc'], label: 'Back' },
              { keys: ['LB', 'RB'], label: 'Switch tab' },
              { keys: ['←', '→'], label: 'Adjust' },
            ]}
          />
        </div>
      </div>
    </div>
  );
}

const KEYBOARD: [string, string[]][] = [
  ['Move', ['W', 'A', 'S', 'D']],
  ['Sprint', ['Shift']],
  ['Jump', ['Space']],
  ['Fire', ['LMB']],
  ['Aim down sights (hold)', ['RMB']],
  ['Toggle scope', ['Q']],
  ['Cycle scope zoom', ['V']],
  ['Adjust zoom while aiming', ['Wheel']],
  ['Reload', ['R']],
  ['Inspect weapon', ['F']],
  ['Tactical map', ['M']],
  ['Pause', ['Esc']],
];

const CONTROLLER: [string, string[]][] = [
  ['Move', ['LS']],
  ['Look', ['RS']],
  ['Sprint', ['L3', 'LB']],
  ['Jump', ['A']],
  ['Fire', ['RT', 'RB']],
  ['Aim down sights', ['LT']],
  ['Toggle scope / zoom', ['R3']],
  ['Zoom while aiming', ['Y', 'LB', 'D-pad ↑↓']],
  ['Reload', ['X']],
  ['Inspect weapon', ['B', 'Y']],
  ['Tactical map', ['View']],
  ['Pause', ['Menu']],
];

const TOUCH: [string, string[]][] = [
  ['Activate touch HUD', ['Touch screen']],
  ['Move & auto-sprint', ['Left Pad']],
  ['Camera look', ['Right Drag']],
  ['Fire (drag to aim)', ['Fire']],
  ['Aim & cycle zoom', ['Aim', 'Zoom']],
  ['Jump & reload', ['Jump', 'Reload']],
  ['Map & pause', ['Top Right']],
];

const LAYOUT_LABELS: Record<GamepadLayout, string> = {
  standard: 'Standard',
  'linux-raw': 'Linux evdev',
  custom: 'Custom',
};

function ControlsReference({
  gamepadName,
  gamepadLayout,
}: {
  gamepadName: string | null;
  gamepadLayout: GamepadLayout | null;
}): React.ReactElement {
  const Table = ({ rows }: { rows: [string, string[]][] }) => (
    <div className="divide-y divide-white/[0.06]">
      {rows.map(([action, keys]) => (
        <div key={action} className="flex items-center justify-between py-2.5">
          <span className="text-sm text-white/85">{action}</span>
          <span className="flex gap-1.5">
            {keys.map((k) => (
              <KeyCap key={k}>{k}</KeyCap>
            ))}
          </span>
        </div>
      ))}
    </div>
  );
  return (
    <div className="grid md:grid-cols-2 gap-10">
      <div>
        <SectionLabel>Keyboard & mouse</SectionLabel>
        <Table rows={KEYBOARD} />
      </div>
      <div>
        <SectionLabel>Controller</SectionLabel>
        <div className={`flex items-center gap-2 text-xs mb-3 ${gamepadName ? 'text-emerald-300' : 'text-[var(--ui-dim)]'}`}>
          <Gamepad2 className="w-4 h-4 shrink-0" />
          <span>
            {gamepadName
              ? `${gamepadName} connected${gamepadLayout ? ` · ${LAYOUT_LABELS[gamepadLayout]} layout` : ''}`
              : 'No controller detected. Press any button on it to connect.'}
          </span>
        </div>
        <Table rows={CONTROLLER} />
      </div>
      <div className="md:col-span-2">
        <SectionLabel>Touch (Mobile / Tablet)</SectionLabel>
        <Table rows={TOUCH} />
      </div>
    </div>
  );
}
