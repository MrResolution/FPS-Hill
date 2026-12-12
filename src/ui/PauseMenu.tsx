import React, { useRef, useState } from 'react';
import { Check, Copy, Wifi } from 'lucide-react';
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
  const [copied, setCopied] = useState(false);
  const isOnline = hud.gameMode !== 'SOLO';
  const isHost = hud.netRole === 'host';
  const isPvp = hud.gameMode === 'PVP_1V1';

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

  const copyRoomCode = () => {
    if (!hud.roomCode) return;
    void navigator.clipboard?.writeText(hud.roomCode);
    playUiSound('click');
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div ref={root} className="fixed inset-0 z-40 ui-fade-in">
      <div className="absolute inset-0 bg-black/55 backdrop-blur-[3px]" />
      <div className="absolute inset-0 bg-gradient-to-r from-black/80 via-black/30 to-transparent" />

      <div className="absolute left-[6vw] top-[16vh] ui-rise-in">
        <div className="font-display text-xs tracking-[0.35em] text-[var(--ui-accent)] uppercase mb-2">
          {isOnline ? 'Menu open · Match live' : 'Mission paused'}
        </div>
        <div className="font-display text-5xl font-bold tracking-[0.16em] text-white uppercase ui-text-shadow">Paused</div>
      </div>

      <nav
        inert={confirm !== null}
        className="absolute left-[6vw] top-[36vh] w-[min(420px,80vw)] flex flex-col gap-1 ui-rise-in"
        style={{ animationDelay: '60ms' }}
      >
        <MenuItem label="Resume" onClick={onResume} sound="confirm" autoFocus />
        <MenuItem label="Settings" onClick={onSettings} />
        {!isOnline && (
          <MenuItem label="Restart mission" sub="Start again from wave 1" onClick={() => setConfirm('restart')} />
        )}
        {isOnline && isHost && (
          <MenuItem
            label="Rematch"
            sub={hud.peerConnected ? 'Reset match for both players' : 'Waiting for friend to connect'}
            disabled={!hud.peerConnected}
            onClick={() => setConfirm('restart')}
          />
        )}
        <MenuItem label={isOnline ? 'Leave session' : 'Quit to main menu'} onClick={() => setConfirm('quit')} danger />
      </nav>

      <aside className="hidden md:block absolute right-[5vw] top-[16vh] w-[min(380px,40vw)] ui-panel ui-cut p-5 ui-slide-in-right">
        <div className="font-display text-[11px] tracking-[0.3em] text-[var(--ui-accent)] uppercase mb-1">
          {isOnline ? 'Online session' : 'Current mission'}
        </div>
        <div className="font-display text-xl font-bold text-white tracking-wider uppercase mb-3">
          {isPvp
            ? `1v1 PvP · First to ${hud.targetKills}`
            : isOnline
              ? `Co-op Waves · Wave ${hud.wave}`
              : `Mossy Hollow · Wave ${hud.wave}`}
        </div>

        {isOnline && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-white/[0.04] border border-white/10">
            <div className="flex items-center gap-2">
              <span className="font-display text-[10px] tracking-[0.2em] text-white/55 uppercase">Room</span>
              <span className="font-mono-tabular text-sm font-bold tracking-[0.2em] text-[var(--ui-accent)]">
                {hud.roomCode ?? '------'}
              </span>
              {hud.roomCode && (
                <button
                  type="button"
                  onClick={copyRoomCode}
                  className="ml-1 px-2 py-0.5 bg-white/10 hover:bg-white/20 border border-white/15 text-[10px] font-display tracking-[0.15em] uppercase text-white flex items-center gap-1 cursor-pointer"
                >
                  {copied ? <Check className="w-3 h-3 text-emerald-300" /> : <Copy className="w-3 h-3" />}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5 font-mono-tabular text-xs text-emerald-300">
              <Wifi className="w-3.5 h-3.5" />
              <span>{hud.pingMs !== null ? `${Math.round(hud.pingMs)} ms` : '—'}</span>
            </div>
          </div>
        )}

        {isPvp ? (
          <div className="grid grid-cols-2 gap-2">
            <StatTile label="Your kills" value={hud.kills} accent />
            <StatTile label="Friend kills" value={hud.peerConnected ? hud.peerKills : '—'} />
            <StatTile label="Your deaths" value={hud.deaths} />
            <StatTile label="Friend deaths" value={hud.peerConnected ? hud.peerDeaths : '—'} />
            <StatTile label="Your HP" value={`${hud.hp}`} />
            <StatTile label="Friend" value={hud.peerConnected ? (hud.peerAlive ? `${hud.peerHp} HP` : 'Down') : 'Offline'} />
          </div>
        ) : isOnline ? (
          <div className="grid grid-cols-2 gap-2">
            <StatTile label="Your score" value={hud.score.toLocaleString()} accent />
            <StatTile label="Hostiles left" value={hud.enemiesRemaining} />
            <StatTile label="Your kills" value={hud.kills} />
            <StatTile label="Friend kills" value={hud.peerConnected ? hud.peerKills : '—'} />
            <StatTile label="Your HP" value={`${hud.hp}`} />
            <StatTile label="Ally status" value={hud.peerConnected ? (hud.peerAlive ? `${hud.peerHp} HP` : 'Downed') : 'Offline'} />
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <StatTile label="Score" value={hud.score.toLocaleString()} accent />
            <StatTile label="Hostiles left" value={hud.enemiesRemaining} />
            <StatTile label="Kills" value={hud.kills} />
            <StatTile label="Headshots" value={hud.headshots} />
            <StatTile label="Health" value={`${hud.hp}`} />
            <StatTile label="Deaths" value={hud.deaths} />
          </div>
        )}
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
          title={
            confirm === 'restart'
              ? isOnline
                ? 'Start rematch?'
                : 'Restart mission?'
              : isOnline
                ? 'Leave session?'
                : 'Quit to main menu?'
          }
          body={
            confirm === 'restart'
              ? isOnline
                ? 'Both players will respawn and the current match scores will reset.'
                : 'Your current progress (wave, score and kills) will be lost.'
              : isOnline
                ? 'You will disconnect from the current online session.'
                : 'The current mission will end and its progress will be lost.'
          }
          confirmLabel={confirm === 'restart' ? (isOnline ? 'Rematch' : 'Restart') : isOnline ? 'Leave' : 'Quit'}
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
