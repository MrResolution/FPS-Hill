import React, { useEffect, useRef, useState } from 'react';
import { HintBar, PrimaryButton, SecondaryButton } from './primitives';
import { StatTile, ConfirmDialog } from './PauseMenu';
import { useMenuNav } from './useMenuNav';
import { playUiSound } from './uiAudio';
import type { FpsGameEngine, HudSnapshot } from '../game/FpsEngine';

const ROLE_NAMES: Record<string, string> = {
  rifleman: 'Hostile Rifleman',
  assault: 'Hostile Assaulter',
  flanker: 'Hostile Flanker',
};

/** Short delay before respawn is allowed, so a death registers. */
const RESPAWN_DELAY = 2.2;

export function DeathScreen({
  engine,
  enabled,
  hud,
  isNewBest,
  onRespawn,
  onRestart,
  onQuit,
}: {
  engine: React.RefObject<FpsGameEngine | null>;
  enabled: boolean;
  hud: HudSnapshot;
  isNewBest: boolean;
  onRespawn: () => void;
  onRestart: () => void;
  onQuit: () => void;
}): React.ReactElement {
  const root = useRef<HTMLDivElement | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const ready = elapsed >= RESPAWN_DELAY;

  useEffect(() => {
    const start = performance.now();
    const id = window.setInterval(() => setElapsed((performance.now() - start) / 1000), 50);
    return () => window.clearInterval(id);
  }, []);

  // Focus "Respawn" once it becomes available
  useEffect(() => {
    if (ready) root.current?.querySelector<HTMLElement>('[data-actions] [data-nav]')?.focus();
  }, [ready]);

  useMenuNav(engine, {
    enabled,
    root,
    onBack: () => {
      setConfirmQuit((c) => {
        playUiSound(c ? 'back' : 'click');
        return !c;
      });
    },
  });

  const isOnline = hud.gameMode !== 'SOLO';
  const isHost = hud.netRole === 'host';
  const isPvp = hud.gameMode === 'PVP_1V1';
  const isFriendKiller =
    isPvp ||
    hud.lastAttackerRole === 'player' ||
    hud.lastAttackerRole === 'HOST' ||
    hud.lastAttackerRole === 'GUEST';
  const killer = isFriendKiller
    ? 'Friend'
    : hud.lastAttackerRole
      ? ROLE_NAMES[hud.lastAttackerRole] ?? 'Hostile'
      : 'Hostile fire';

  return (
    <div ref={root} className="fixed inset-0 z-40 ui-fade-in">
      {/* Desaturated red wash over the frozen world */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(120,10,10,0.35),rgba(0,0,0,0.85))] backdrop-grayscale-[0.7] backdrop-blur-[2px]" />

      <div className="relative h-full flex flex-col items-center justify-center px-6 text-center">
        <div className="font-display text-xs tracking-[0.5em] text-red-300/90 uppercase mb-2 ui-rise-in">You were eliminated</div>
        <div className="font-display text-6xl md:text-7xl font-bold tracking-[0.2em] text-white uppercase ui-text-shadow ui-pop">
          K.I.A.
        </div>
        <div className="mt-3 text-sm text-white/75 ui-rise-in">
          Killed by <span className="text-red-300 font-semibold">{killer}</span> · {isPvp ? '1v1 PvP' : `Wave ${hud.wave}`}
        </div>

        {isPvp ? (
          <div className="mt-8 grid grid-cols-2 md:grid-cols-4 gap-2 w-[min(640px,92vw)] ui-rise-in" style={{ animationDelay: '120ms' }}>
            <StatTile label="You" value={hud.kills} accent />
            <StatTile label="Friend" value={hud.peerKills} />
            <StatTile label="Deaths" value={hud.deaths} />
            <StatTile label="Target" value={`${hud.targetKills}`} />
          </div>
        ) : (
          <div className="mt-8 grid grid-cols-2 md:grid-cols-4 gap-2 w-[min(640px,92vw)] ui-rise-in" style={{ animationDelay: '120ms' }}>
            <StatTile label="Score" value={hud.score.toLocaleString()} accent />
            <StatTile label="Wave" value={hud.wave} />
            <StatTile label="Kills" value={hud.kills} />
            <StatTile label="Headshots" value={hud.headshots} />
          </div>
        )}
        {isNewBest && !isOnline && (
          <div className="mt-4 font-display text-sm tracking-[0.3em] text-[var(--ui-accent)] uppercase ui-pop">New personal best</div>
        )}

        <div data-actions inert={confirmQuit} className="mt-9 flex flex-col sm:flex-row items-center gap-3 ui-rise-in" style={{ animationDelay: '200ms' }}>
          <PrimaryButton onClick={onRespawn} disabled={!ready}>
            {ready ? 'Respawn' : `Respawn in ${Math.ceil(RESPAWN_DELAY - elapsed)}`}
          </PrimaryButton>
          {!isOnline && <SecondaryButton onClick={onRestart}>Restart from wave 1</SecondaryButton>}
          {isOnline && isHost && hud.peerConnected && (
            <SecondaryButton onClick={onRestart}>Rematch</SecondaryButton>
          )}
          <SecondaryButton onClick={() => setConfirmQuit(true)}>
            {isOnline ? 'Leave session' : 'Main menu'}
          </SecondaryButton>
        </div>
        <div className="mt-3 text-xs text-white/50">
          {isPvp
            ? `Respawning returns you to the arena. First to ${hud.targetKills} kills wins.`
            : 'Respawning keeps your wave and score. Enemies stay where they are.'}
        </div>
      </div>

      <div className="absolute left-[6vw] bottom-[5vh]">
        <HintBar
          hints={[
            { keys: ['Enter'], label: 'Select' },
            { keys: ['Esc'], label: isOnline ? 'Leave' : 'Main menu' },
          ]}
        />
      </div>

      {confirmQuit && (
        <ConfirmDialog
          title={isOnline ? 'Leave session?' : 'Quit to main menu?'}
          body={
            isOnline
              ? 'You will disconnect from the current online session.'
              : 'The current mission will end and its progress will be lost.'
          }
          confirmLabel={isOnline ? 'Leave' : 'Quit'}
          onConfirm={onQuit}
          onCancel={() => setConfirmQuit(false)}
        />
      )}
    </div>
  );
}
