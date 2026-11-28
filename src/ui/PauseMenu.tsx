import React, { useRef, useState } from 'react';
import { HintBar, MenuItem, PrimaryButton, SecondaryButton } from './primitives';
import { useMenuNav } from './useMenuNav';
import { playUiSound } from './uiAudio';
import type { FpsGameEngine, HudSnapshot } from '../game/FpsEngine';

export function StatTile({ label, value, accent }: { label: string; value: React.ReactNode; accent?: boolean }): React.ReactElement {
  return (
    <div className="px-4 py-3 bg-white/[0.04] border border-white/[0.07]">
      <div className="text-[11px] text-[var(--ui-dim)] uppercase tracking-[0.18em] font-display">{label}</div>
      <div className={`font-mono-tabular text-2xl font-bold mt-0.5 ${accent ? 'text-[var(--ui-accent)]' : 'text-white'}`}>{value}</div>
    </div>
  );
}

export function PauseMenu({
  engine,
  enabled,
  hud,
  onResume,
  onSettings,
  onRestart,
  onQuit,
}: {
  engine: React.RefObject<FpsGameEngine | null>;
  enabled: boolean;
  hud: HudSnapshot;
  onResume: () => void;
  onSettings: () => void;
  onRestart: () => void;
  onQuit: () => void;
}): React.ReactElement {
  const root = useRef<HTMLDivElement | null>(null);
  const [confirm, setConfirm] = useState<null | 'restart' | 'quit'>(null);
  useMenuNav(engine, {
    enabled,
    root,
    onBack: () => {
      playUiSound('back');
      if (confirm) setConfirm(null);
      else onResume();
    },
    onStart: () => {
      playUiSound('confirm');
      onResume();
    },
  });

  return (
    <div ref={root} className="fixed inset-0 z-40 ui-fade-in">
      <div className="absolute inset-0 bg-black/55 backdrop-blur-[3px]" />
      <div className="absolute inset-0 bg-gradient-to-r from-black/80 via-black/30 to-transparent" />

      <div className="absolute left-[6vw] top-[16vh] ui-rise-in">
        <div className="font-display text-xs tracking-[0.35em] text-[var(--ui-accent)] uppercase mb-2">Mission paused</div>
        <div className="font-display text-5xl font-bold tracking-[0.16em] text-white uppercase ui-text-shadow">Paused</div>
      </div>

      <nav
        inert={confirm !== null}
        className="absolute left-[6vw] top-[36vh] w-[min(420px,80vw)] flex flex-col gap-1 ui-rise-in"
        style={{ animationDelay: '60ms' }}
      >
        <MenuItem label="Resume" onClick={onResume} sound="confirm" autoFocus />
        <MenuItem label="Settings" onClick={onSettings} />
        <MenuItem label="Restart mission" sub="Start again from wave 1" onClick={() => setConfirm('restart')} />
        <MenuItem label="Quit to main menu" onClick={() => setConfirm('quit')} danger />
      </nav>

      <aside className="hidden md:block absolute right-[5vw] top-[16vh] w-[min(360px,40vw)] ui-panel ui-cut p-5 ui-slide-in-right">
        <div className="font-display text-[11px] tracking-[0.3em] text-[var(--ui-accent)] uppercase mb-1">Current mission</div>
        <div className="font-display text-xl font-bold text-white tracking-wider uppercase mb-4">Mossy Hollow · Wave {hud.wave}</div>
        <div className="grid grid-cols-2 gap-2">
          <StatTile label="Score" value={hud.score.toLocaleString()} accent />
          <StatTile label="Hostiles left" value={hud.enemiesRemaining} />
          <StatTile label="Kills" value={hud.kills} />
          <StatTile label="Headshots" value={hud.headshots} />
          <StatTile label="Health" value={`${hud.hp}`} />
          <StatTile label="Deaths" value={hud.deaths} />
        </div>
      </aside>

      <div className="absolute left-[6vw] bottom-[5vh]">
        <HintBar
          hints={[
            { keys: ['Esc'], label: 'Resume' },
            { keys: ['↑', '↓'], label: 'Navigate' },
            { keys: ['Enter'], label: 'Select' },
          ]}
        />
      </div>

      {confirm && (
        <ConfirmDialog
          title={confirm === 'restart' ? 'Restart mission?' : 'Quit to main menu?'}
          body={
            confirm === 'restart'
              ? 'Your current progress (wave, score and kills) will be lost.'
              : 'The current mission will end and its progress will be lost.'
          }
          confirmLabel={confirm === 'restart' ? 'Restart' : 'Quit'}
          onConfirm={() => {
            const c = confirm;
            setConfirm(null);
            if (c === 'restart') onRestart();
            else onQuit();
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  );
}

export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}): React.ReactElement {
  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/60 ui-fade-in" onClick={onCancel}>
      <div className="ui-panel ui-cut w-[min(440px,90vw)] p-6 ui-pop" onClick={(e) => e.stopPropagation()}>
        <div className="font-display text-2xl font-bold tracking-wider text-white uppercase mb-2">{title}</div>
        <p className="text-sm text-white/70 mb-6">{body}</p>
        <div className="flex gap-3 justify-end">
          <SecondaryButton onClick={onCancel} sound="back" autoFocus>
            Cancel
          </SecondaryButton>
          <PrimaryButton onClick={onConfirm}>{confirmLabel}</PrimaryButton>
        </div>
      </div>
    </div>
  );
}
