import React, { useRef, useState } from 'react';
import { Gamepad2, Maximize2, Minimize2 } from 'lucide-react';
import { GameLogo, HintBar, MenuItem } from './primitives';
import { OnlineModal } from './OnlineModal';
import type { PersonalRecord } from './settings';
import { useMenuNav } from './useMenuNav';
import { useFullscreen } from './fullscreen';
import type { FpsGameEngine, HudSnapshot } from '../game/FpsEngine';

export function TitleScreen({
  engine,
  enabled,
  hud,
  record,
  gamepadName,
  onlineBusy,
  onlineError,
  onPlay,
  onHostOnline,
  onJoinOnline,
  onClearOnlineError,
  onSettings,
  onControls,
}: {
  engine: React.RefObject<FpsGameEngine | null>;
  enabled: boolean;
  hud: HudSnapshot;
  record: PersonalRecord;
  gamepadName: string | null;
  onlineBusy: null | 'host' | 'join';
  onlineError: string | null;
  onPlay: () => void;
  onHostOnline: (mode: 'COOP_WAVES' | 'PVP_1V1', targetKills: number) => void;
  onJoinOnline: (code: string) => void;
  onClearOnlineError: () => void;
  onSettings: () => void;
  onControls: () => void;
}): React.ReactElement {
  const root = useRef<HTMLDivElement | null>(null);
  const [onlineOpen, setOnlineOpen] = useState(false);
  const { isFullscreen, isSupported, isStandalone, toggle } = useFullscreen();
  useMenuNav(engine, { enabled: enabled && !onlineOpen, root });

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

      <nav
        inert={onlineOpen}
        className="absolute left-[6vw] top-[40vh] w-[min(420px,80vw)] flex flex-col gap-1 ui-rise-in"
        style={{ animationDelay: '80ms' }}
      >
        <MenuItem label="Deploy" sub="Start a solo mission" onClick={onPlay} sound="confirm" autoFocus />
        <MenuItem
          label="Online (2P)"
          sub="Co-op Waves or 1v1 PvP with a friend"
          onClick={() => {
            onClearOnlineError();
            setOnlineOpen(true);
          }}
        />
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

      {onlineOpen && (
        <OnlineModal
          engine={engine}
          enabled={enabled && onlineOpen}
          hud={hud}
          busy={onlineBusy}
          error={onlineError}
          onHost={onHostOnline}
          onJoin={onJoinOnline}
          onClose={() => {
            onClearOnlineError();
            setOnlineOpen(false);
          }}
        />
      )}
    </div>
  );
}
