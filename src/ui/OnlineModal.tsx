import React, { useRef, useState } from 'react';
import { Globe, Loader2, Users, Swords, X } from 'lucide-react';
import type { FpsGameEngine, HudSnapshot } from '../game/FpsEngine';
import { HintBar, PrimaryButton, SecondaryButton, SectionLabel, Segmented } from './primitives';
import { useMenuNav } from './useMenuNav';
import { playUiSound } from './uiAudio';

type OnlineMode = 'COOP_WAVES' | 'PVP_1V1';
type TargetKillsOption = '5' | '10' | '15';

export function OnlineModal({
  engine,
  enabled,
  hud,
  busy,
  error,
  onHost,
  onJoin,
  onClose,
}: {
  engine: React.RefObject<FpsGameEngine | null>;
  enabled: boolean;
  hud: HudSnapshot;
  busy: null | 'host' | 'join';
  error: string | null;
  onHost: (mode: OnlineMode, targetKills: number) => void;
  onJoin: (code: string) => void;
  onClose: () => void;
}): React.ReactElement {
  const root = useRef<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<OnlineMode>('COOP_WAVES');
  const [targetKills, setTargetKills] = useState<TargetKillsOption>('10');
  const [roomCode, setRoomCode] = useState('');

  useMenuNav(engine, {
    enabled,
    root,
    onBack: () => {
      if (busy) return;
      playUiSound('back');
      onClose();
    },
  });

  const cleanCode = roomCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  const isBusy = busy !== null;
  const activeError = error || hud.netError;
  const statusText =
    busy === 'host' || hud.netStatus === 'hosting'
      ? 'Creating room and waiting for connection...'
      : busy === 'join' || hud.netStatus === 'connecting'
        ? `Connecting to room ${cleanCode}...`
        : null;

  return (
    <div ref={root} className="fixed inset-0 z-40 flex items-center justify-center p-4 ui-fade-in">
      <div className="absolute inset-0 bg-black/75 backdrop-blur-[4px]" onClick={() => !isBusy && onClose()} />

      <div
        className="relative ui-panel ui-cut w-[min(620px,94vw)] max-h-[90dvh] overflow-y-auto ui-scroll-y p-6 md:p-7 ui-pop"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 mb-5">
          <div>
            <div className="flex items-center gap-2 font-display text-xs tracking-[0.35em] text-[var(--ui-accent)] uppercase">
              <Globe className="w-3.5 h-3.5" />
              <span>Peer-to-Peer Session</span>
            </div>
            <h2 className="font-display text-3xl font-bold tracking-[0.14em] text-white uppercase mt-1">
              Online (2P)
            </h2>
          </div>
          <button
            type="button"
            disabled={isBusy}
            aria-label="Close online menu"
            onClick={() => {
              playUiSound('back');
              onClose();
            }}
            className="w-9 h-9 ui-cut-sm bg-white/[0.06] border border-white/15 text-white/75 hover:text-white hover:bg-white/[0.12] flex items-center justify-center cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Host Room */}
        <div className="mb-6">
          <SectionLabel>Host Room</SectionLabel>
          <div className="space-y-4">
            <div>
              <div className="text-xs font-display tracking-[0.2em] text-white/65 uppercase mb-2">Mode</div>
              <Segmented<OnlineMode>
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'COOP_WAVES', label: 'Co-op Waves' },
                  { value: 'PVP_1V1', label: '1v1 PvP' },
                ]}
              />
              <div className="mt-2 flex items-center gap-2 text-xs text-[var(--ui-dim)]">
                {mode === 'COOP_WAVES' ? (
                  <>
                    <Users className="w-3.5 h-3.5 text-[#22d3ee]" />
                    <span>Team up with a friend to survive escalating hostile waves.</span>
                  </>
                ) : (
                  <>
                    <Swords className="w-3.5 h-3.5 text-[var(--ui-accent)]" />
                    <span>Head-to-head tactical duel across Mossy Hollow.</span>
                  </>
                )}
              </div>
            </div>

            {mode === 'PVP_1V1' && (
              <div>
                <div className="text-xs font-display tracking-[0.2em] text-white/65 uppercase mb-2">
                  Target Kills
                </div>
                <Segmented<TargetKillsOption>
                  value={targetKills}
                  onChange={setTargetKills}
                  options={[
                    { value: '5', label: '5 Kills' },
                    { value: '10', label: '10 Kills' },
                    { value: '15', label: '15 Kills' },
                  ]}
                />
              </div>
            )}

            <PrimaryButton
              wide
              autoFocus
              disabled={isBusy}
              onClick={() => onHost(mode, Number(targetKills))}
            >
              {busy === 'host' ? 'Creating Room...' : 'Host Game'}
            </PrimaryButton>
          </div>
        </div>

        {/* Join Room */}
        <div className="mb-5">
          <SectionLabel>Join Room</SectionLabel>
          <form
            className="flex flex-col sm:flex-row gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!isBusy && cleanCode.length === 6) {
                playUiSound('confirm');
                onJoin(cleanCode);
              }
            }}
          >
            <input
              data-nav
              type="text"
              value={cleanCode}
              disabled={isBusy}
              maxLength={6}
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              placeholder="ROOM CODE"
              aria-label="6-character room code"
              onChange={(e) => setRoomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
              className="flex-1 px-4 py-3 bg-black/50 border border-white/20 focus:border-[var(--ui-accent)] focus:outline-none font-mono-tabular text-lg font-bold tracking-[0.35em] text-center uppercase text-white placeholder:text-white/25 placeholder:tracking-[0.2em] disabled:opacity-50"
            />
            <PrimaryButton
              disabled={isBusy || cleanCode.length !== 6}
              onClick={() => onJoin(cleanCode)}
            >
              {busy === 'join' ? 'Connecting...' : 'Join Game'}
            </PrimaryButton>
          </form>
        </div>

        {statusText && (
          <div className="mb-4 px-4 py-2.5 bg-[var(--ui-accent)]/10 border border-[var(--ui-accent)]/35 flex items-center gap-2.5 text-xs text-[var(--ui-accent)] font-display tracking-[0.14em] uppercase">
            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            <span>{statusText}</span>
          </div>
        )}

        {activeError && !statusText && (
          <div className="mb-4 px-4 py-2.5 bg-red-500/15 border border-red-500/45 text-xs text-red-200 leading-relaxed">
            {activeError}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-white/10">
          <HintBar
            hints={[
              { keys: ['Esc'], label: 'Back' },
              { keys: ['Enter'], label: 'Select' },
            ]}
          />
          <SecondaryButton
            sound="back"
            onClick={() => {
              if (!isBusy) onClose();
            }}
          >
            Back
          </SecondaryButton>
        </div>
      </div>
    </div>
  );
}
