import React, { useRef } from 'react';
import { Gamepad2, Maximize2, Minimize2 } from 'lucide-react';
import { GameLogo, HintBar, MenuItem } from './primitives';
import type { PersonalRecord } from './settings';
import { useMenuNav } from './useMenuNav';
import { useFullscreen } from './fullscreen';
import type { FpsGameEngine } from '../game/FpsEngine';

export function TitleScreen({
  engine,
  enabled,
  record,
  gamepadName,
  onPlay,
  onSettings,
  onControls,
}: {
  engine: React.RefObject<FpsGameEngine | null>;
  enabled: boolean;
  record: PersonalRecord;
  gamepadName: string | null;
  onPlay: () => void;
  onSettings: () => void;
  onControls: () => void;
}): React.ReactElement {
  const root = useRef<HTMLDivElement | null>(null);
  const { isFullscreen, isSupported, isStandalone, toggle } = useFullscreen();
  useMenuNav(engine, { enabled, root });

  return (
    <div ref={root} className="fixed inset-0 z-30 ui-fade-in">
      {/* Cinematic framing over the live valley flyover */}
      <div className="absolute inset-0 bg-gradient-to-r from-black/85 via-black/45 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-black/70 to-transparent" />
      <div className="absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-black/50 to-transparent" />

      {isSupported && !isStandalone && (
        <button
          type="button"
          onClick={toggle}
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          className="absolute right-[5vw] top-[4vh] z-10 ui-panel ui-cut-sm px-3.5 py-2 flex items-center gap-2 text-xs font-display tracking-[0.2em] uppercase text-white/85 hover:text-white hover:border-[var(--ui-accent)]/60 transition-colors cursor-pointer"
        >
          {isFullscreen ? <Minimize2 className="w-4 h-4 text-[var(--ui-accent)]" /> : <Maximize2 className="w-4 h-4 text-[var(--ui-accent)]" />}
          <span>{isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}</span>
        </button>
      )}

      <div className="absolute left-[6vw] top-[14vh] ui-rise-in">
        <GameLogo />
      </div>

      <nav className="absolute left-[6vw] top-[42vh] w-[min(420px,80vw)] flex flex-col gap-1 ui-rise-in" style={{ animationDelay: '80ms' }}>
        <MenuItem label="Deploy" sub="Start a new mission" onClick={onPlay} sound="confirm" autoFocus />
        <MenuItem label="Settings" sub="Controls, graphics and audio" onClick={onSettings} />
        <MenuItem label="Controls" sub="Keyboard, mouse, controller and touch" onClick={onControls} />
      </nav>

      {(record.bestWave > 0 || record.bestScore > 0) && (
        <div className="hidden md:block absolute right-[5vw] top-[16vh] ui-panel ui-cut px-6 py-4 min-w-[220px] ui-slide-in-right">
          <div className="font-display text-[11px] tracking-[0.3em] text-[var(--ui-accent)] uppercase mb-3">Service record</div>
          <div className="grid grid-cols-2 gap-x-6 gap-y-2">
            <div>
              <div className="text-[11px] text-[var(--ui-dim)] uppercase tracking-wider">Best wave</div>
              <div className="font-mono-tabular text-2xl font-bold text-white">{record.bestWave}</div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--ui-dim)] uppercase tracking-wider">Best score</div>
              <div className="font-mono-tabular text-2xl font-bold text-white">{record.bestScore.toLocaleString()}</div>
            </div>
            <div className="col-span-2">
              <div className="text-[11px] text-[var(--ui-dim)] uppercase tracking-wider">Hostiles neutralized</div>
              <div className="font-mono-tabular text-lg font-semibold text-white/90">{record.totalKills.toLocaleString()}</div>
            </div>
          </div>
        </div>
      )}

      <div className="absolute left-[6vw] right-[5vw] bottom-[5vh] flex flex-wrap items-center justify-between gap-4">
        <HintBar
          hints={[
            { keys: ['↑', '↓'], label: 'Navigate' },
            { keys: ['Enter'], label: 'Select' },
          ]}
        />
        <div className="flex items-center gap-4 text-xs text-white/55">
          {gamepadName && (
            <span className="flex items-center gap-2 text-emerald-300/90">
              <Gamepad2 className="w-4 h-4" />
              {gamepadName}
            </span>
          )}
          <span className="font-mono-tabular">v1.0</span>
        </div>
      </div>
    </div>
  );
}
