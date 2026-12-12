import React, { useRef } from 'react';
import { Trophy, Skull, Minus } from 'lucide-react';
import type { FpsGameEngine, HudSnapshot } from '../game/FpsEngine';
import { HintBar, PrimaryButton, SecondaryButton } from './primitives';
import { StatTile } from './PauseMenu';
import { useMenuNav } from './useMenuNav';
import { playUiSound } from './uiAudio';

export function MatchEndScreen({
  engine,
  enabled,
  hud,
  onRematch,
  onLeave,
}: {
  engine: React.RefObject<FpsGameEngine | null>;
  enabled: boolean;
  hud: HudSnapshot;
  onRematch: () => void;
  onLeave: () => void;
}): React.ReactElement {
  const root = useRef<HTMLDivElement | null>(null);
  const isHost = hud.netRole === 'host';
  const isPvp = hud.gameMode === 'PVP_1V1';

  useMenuNav(engine, {
    enabled,
    root,
    onBack: () => {
      playUiSound('back');
      onLeave();
    },
  });

  const won =
    (hud.matchWinner === 'host' && hud.netRole === 'host') ||
    (hud.matchWinner === 'guest' && hud.netRole === 'guest');
  const isDraw = hud.matchWinner === 'draw';
  const isCoopDefeat = hud.matchWinner === 'coop_defeat';

  const headline = isDraw ? 'Draw' : won ? 'Victory' : 'Defeat';
  const eyebrow = isCoopDefeat
    ? 'Squad eliminated · Co-op Waves'
    : isPvp
      ? `1v1 PvP · First to ${hud.targetKills}`
      : 'Match Complete';

  const accentClass = isDraw
    ? 'text-white'
    : won
      ? 'text-[var(--ui-accent)]'
      : 'text-red-400';

  return (
    <div ref={root} className="fixed inset-0 z-40 ui-fade-in">
      <div
        className={`absolute inset-0 backdrop-blur-[3px] ${
          won
            ? 'bg-[radial-gradient(ellipse_at_center,rgba(242,179,61,0.16),rgba(0,0,0,0.88))]'
            : isDraw
              ? 'bg-black/80'
              : 'bg-[radial-gradient(ellipse_at_center,rgba(140,15,15,0.28),rgba(0,0,0,0.88))]'
        }`}
      />

      <div className="relative h-full flex flex-col items-center justify-center px-6 text-center">
        <div className="mb-3 ui-pop">
          {won ? (
            <Trophy className="w-11 h-11 text-[var(--ui-accent)] mx-auto" />
          ) : isDraw ? (
            <Minus className="w-11 h-11 text-white/75 mx-auto" />
          ) : (
            <Skull className="w-11 h-11 text-red-400 mx-auto" />
          )}
        </div>

        <div className="font-display text-xs tracking-[0.45em] text-white/70 uppercase mb-2 ui-rise-in">
          {eyebrow}
        </div>
        <div className={`font-display text-6xl md:text-7xl font-bold tracking-[0.2em] uppercase ui-text-shadow ui-pop ${accentClass}`}>
          {headline}
        </div>

        {isPvp ? (
          <div className="mt-8 w-[min(640px,92vw)] ui-rise-in" style={{ animationDelay: '100ms' }}>
            <div className="grid grid-cols-2 gap-3 mb-2">
              <div className="ui-panel ui-cut p-4 text-left border-[var(--ui-accent)]/35">
                <div className="font-display text-[11px] tracking-[0.3em] text-[var(--ui-accent)] uppercase">You</div>
                <div className="mt-2 flex items-baseline justify-between">
                  <span className="font-mono-tabular text-3xl font-bold text-white">{hud.kills}</span>
                  <span className="text-xs font-display tracking-wider text-white/60 uppercase">
                    {hud.deaths} {hud.deaths === 1 ? 'Death' : 'Deaths'}
                  </span>
                </div>
              </div>
              <div className="ui-panel ui-cut p-4 text-left">
                <div className="font-display text-[11px] tracking-[0.3em] text-white/65 uppercase">Friend</div>
                <div className="mt-2 flex items-baseline justify-between">
                  <span className="font-mono-tabular text-3xl font-bold text-white">{hud.peerKills}</span>
                  <span className="text-xs font-display tracking-wider text-white/60 uppercase">
                    {hud.peerDeaths} {hud.peerDeaths === 1 ? 'Death' : 'Deaths'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-8 grid grid-cols-2 md:grid-cols-4 gap-2 w-[min(640px,92vw)] ui-rise-in" style={{ animationDelay: '100ms' }}>
            <StatTile label="Wave" value={hud.wave} accent />
            <StatTile label="Your Score" value={hud.score.toLocaleString()} />
            <StatTile label="Your Kills" value={hud.kills} />
            <StatTile label="Friend Kills" value={hud.peerKills} />
          </div>
        )}

        <div className="mt-9 flex flex-col sm:flex-row items-center gap-3 ui-rise-in" style={{ animationDelay: '180ms' }}>
          {isHost ? (
            <PrimaryButton autoFocus disabled={!hud.peerConnected} onClick={onRematch}>
              Rematch
            </PrimaryButton>
          ) : (
            <div className="px-5 py-3 bg-white/[0.05] border border-white/15 font-display text-xs tracking-[0.22em] text-white/75 uppercase">
              Waiting for Host to rematch...
            </div>
          )}
          <SecondaryButton autoFocus={!isHost} onClick={onLeave}>
            Leave session
          </SecondaryButton>
        </div>

        {isHost && !hud.peerConnected && (
          <div className="mt-3 text-xs text-white/55">
            Friend disconnected — rematch requires both players connected.
          </div>
        )}
      </div>

      <div className="absolute left-[6vw] bottom-[5vh]">
        <HintBar
          hints={[
            { keys: ['Enter'], label: 'Select' },
            { keys: ['Esc'], label: 'Leave' },
          ]}
        />
      </div>
    </div>
  );
}
