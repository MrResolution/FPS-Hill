/**
 * In-game HUD: compass, mission status, kill feed, minimap, health, ammo,
 * crosshair, hit markers, damage indicators and banners.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Cross, Maximize2, Minimize2, Wifi } from 'lucide-react';
import type { HudSnapshot } from '../game/FpsEngine';
import { KeyCap } from './primitives';
import { useFullscreen } from './fullscreen';

const TAU = Math.PI * 2;
const wrapDeg = (d: number) => ((d % 360) + 540) % 360 - 180;
/** Heading in degrees clockwise from north (-Z). */
export const headingDeg = (yaw: number) => (((-yaw * 180) / Math.PI) % 360 + 360) % 360;

export function Hud({
  hud,
  showMinimap,
  showDamageNumbers,
  showFps,
}: {
  hud: HudSnapshot;
  showMinimap: boolean;
  showDamageNumbers: boolean;
  showFps: boolean;
}): React.ReactElement {
  const hpPct = Math.max(0, Math.min(100, (hud.hp / hud.maxHp) * 100));
  const low = hpPct <= 30;
  const { isFullscreen, isSupported, isStandalone, isTouch, toggle } = useFullscreen();

  return (
    <div className="fixed inset-0 pointer-events-none z-20 select-none">
      {/* Low-health and hit vignettes */}
      {low && (
        <div
          className="absolute inset-0"
          style={{
            boxShadow: 'inset 0 0 160px 70px rgba(150, 0, 0, 0.55)',
            animation: 'ui-pulse-danger 1.1s ease-in-out infinite',
          }}
        />
      )}
      <div
        className="absolute inset-0 transition-opacity duration-100"
        style={{ opacity: hud.damageFlash * 0.9, boxShadow: 'inset 0 0 120px 40px rgba(220, 30, 30, 0.8)' }}
      />

      {/* Scope vignette */}
      {hud.adsBlend > 0.02 && (
        <div
          className="absolute inset-0"
          style={{
            opacity: hud.adsBlend,
            background: 'radial-gradient(circle at 50% 50%, transparent 30%, rgba(0,0,0,0.25) 56%, rgba(0,0,0,0.7) 100%)',
          }}
        />
      )}

      <Compass hud={hud} />
      <MissionStatus hud={hud} />
      <WaitingRoomBadge hud={hud} />
      <KillFeed hud={hud} />
      <div className={`absolute top-3.5 flex items-center gap-3 ${hud.touchActive ? 'right-[9.2rem]' : 'top-4 right-5'}`}>
        {showFps && (
          <div className="font-mono-tabular text-xs text-white/70 ui-text-shadow">{hud.fps} FPS</div>
        )}
        {isTouch && isSupported && !isStandalone && (
          <button
            type="button"
            onClick={toggle}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            className="pointer-events-auto ui-panel ui-cut-sm p-2 text-white/85 hover:text-white active:scale-95 transition-transform"
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4 text-[var(--ui-accent)]" /> : <Maximize2 className="w-4 h-4 text-[var(--ui-accent)]" />}
          </button>
        )}
      </div>

      {showDamageNumbers && <DamageNumbers hud={hud} />}
      <DamageDirection hud={hud} />
      <Crosshair hud={hud} />
      <WaveBanner text={hud.waveBannerText} />

      {hud.spawnProtection > 0 && (
        <div className="absolute top-[30%] left-1/2 -translate-x-1/2 text-center ui-fade-in">
          <div className="font-display text-sm tracking-[0.35em] text-sky-200 uppercase ui-text-shadow">Spawn protection</div>
          <div className="font-mono-tabular text-2xl font-bold text-white ui-text-shadow">{hud.spawnProtection.toFixed(1)}</div>
        </div>
      )}

      {/* Bottom-left: minimap + health (minimap hidden during touch mode so it doesn't collide with the left joystick) */}
      <div className={`absolute left-6 flex items-end gap-4 ${hud.touchActive ? 'bottom-4' : 'bottom-6'}`}>
        {showMinimap && !hud.touchActive && <Minimap hud={hud} />}
        <HealthBlock hud={hud} hpPct={hpPct} low={low} />
      </div>

      {/* Weapon + ammo (top-right under Map/Pause on touch, bottom-right on desktop/controller) */}
      <AmmoBlock hud={hud} />
    </div>
  );
}

// -----------------------------------------------------------------------------
function Compass({ hud }: { hud: HudSnapshot }): React.ReactElement {
  const heading = headingDeg(hud.playerYaw);
  const width = 420;
  const pxPerDeg = width / 180; // ±90° visible
  const marks: React.ReactNode[] = [];
  const labels: Record<number, string> = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
  for (let d = 0; d < 360; d += 15) {
    const rel = wrapDeg(d - heading);
    if (Math.abs(rel) > 92) continue;
    const x = width / 2 + rel * pxPerDeg;
    const label = labels[d];
    marks.push(
      <div key={d} className="absolute top-0 -translate-x-1/2 flex flex-col items-center" style={{ left: x }}>
        <div className={`w-px ${label ? 'h-3 bg-white/85' : 'h-2 bg-white/40'}`} />
        {label ? (
          <span className={`mt-0.5 font-display text-xs font-bold ${d === 0 ? 'text-[var(--ui-accent)]' : 'text-white/90'}`}>{label}</span>
        ) : (
          d % 30 === 0 && <span className="mt-0.5 font-mono-tabular text-[9px] text-white/45">{d}</span>
        )}
      </div>
    );
  }
  // Enemy markers within 80 m
  const enemies: React.ReactNode[] = [];
  hud.radarBlips.forEach((b, i) => {
    if (b.type !== 'enemy') return;
    const dx = b.x - hud.playerX;
    const dz = b.z - hud.playerZ;
    const dist = Math.hypot(dx, dz);
    if (dist > 80) return;
    const bearing = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
    const rel = wrapDeg(bearing - heading);
    if (Math.abs(rel) > 90) return;
    enemies.push(
      <div
        key={i}
        className="absolute top-[3px] -translate-x-1/2 w-0 h-0 border-l-[5px] border-r-[5px] border-t-[7px] border-l-transparent border-r-transparent border-t-red-500"
        style={{ left: width / 2 + rel * pxPerDeg, opacity: 1 - dist / 100 }}
      />
    );
  });

  return (
    <div className="hidden sm:flex absolute top-4 left-1/2 -translate-x-1/2 flex-col items-center">
      <div
        className="relative h-9 overflow-hidden"
        style={{
          width: `min(${width}px, 42vw)`,
          maskImage: 'linear-gradient(to right, transparent, black 18%, black 82%, transparent)',
          WebkitMaskImage: 'linear-gradient(to right, transparent, black 18%, black 82%, transparent)',
        }}
      >
        <div className="absolute inset-x-0 top-0 h-px bg-white/25" />
        {marks}
        {enemies}
      </div>
      <div className="-mt-1 flex flex-col items-center">
        <div className="w-0 h-0 border-l-[5px] border-r-[5px] border-b-[6px] border-l-transparent border-r-transparent border-b-[var(--ui-accent)]" />
        <span className="font-mono-tabular text-xs font-bold text-white ui-text-shadow">{Math.round(heading).toString().padStart(3, '0')}</span>
      </div>
    </div>
  );
}

function NetMetaBadges({ hud }: { hud: HudSnapshot }): React.ReactElement {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {hud.roomCode && (
        <span className="px-2 py-0.5 bg-black/55 border border-white/15 font-mono-tabular text-[11px] tracking-[0.18em] text-white/85 uppercase">
          ROOM {hud.roomCode}
        </span>
      )}
      {hud.pingMs !== null && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-black/55 border border-white/15 font-mono-tabular text-[11px] text-emerald-300/90">
          <Wifi className="w-3 h-3" />
          {Math.round(hud.pingMs)} ms
        </span>
      )}
    </div>
  );
}

function WaitingRoomBadge({ hud }: { hud: HudSnapshot }): React.ReactElement | null {
  const [copied, setCopied] = useState(false);
  if (hud.gameMode === 'SOLO' || hud.netRole !== 'host' || hud.peerConnected || !hud.roomCode) {
    return null;
  }
  const copyCode = () => {
    if (!hud.roomCode) return;
    void navigator.clipboard?.writeText(hud.roomCode);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };
  const unlocked = !document.pointerLockElement;
  return (
    <div className="absolute top-20 left-1/2 -translate-x-1/2 ui-panel ui-cut-sm px-4 py-2 flex items-center gap-3 ui-fade-in">
      <span className="w-2 h-2 rounded-full bg-[var(--ui-accent)] animate-pulse" />
      <div className="text-left">
        <div className="font-display text-[10px] tracking-[0.28em] text-white/60 uppercase">Waiting for friend</div>
        <div className="font-display text-sm font-bold tracking-[0.22em] text-white uppercase">
          Room Code: <span className="font-mono-tabular text-[var(--ui-accent)]">{hud.roomCode}</span>
        </div>
      </div>
      {unlocked && (
        <button
          type="button"
          onClick={copyCode}
          className="pointer-events-auto px-2.5 py-1 bg-white/10 hover:bg-white/20 border border-white/20 text-[11px] font-display tracking-[0.16em] uppercase text-white flex items-center gap-1 cursor-pointer"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-300" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      )}
    </div>
  );
}

function MissionStatus({ hud }: { hud: HudSnapshot }): React.ReactElement {
  if (hud.gameMode === 'PVP_1V1') {
    return (
      <div className="absolute top-5 left-6 ui-text-shadow">
        <div className="flex items-center gap-2 mb-1.5">
          <span className="font-display text-[11px] tracking-[0.3em] text-[var(--ui-accent)] uppercase">1v1 PvP</span>
          <span className="text-white/30">·</span>
          <span className="font-display text-[11px] tracking-[0.2em] text-white/70 uppercase">
            First to {hud.targetKills}
          </span>
        </div>
        <div className="ui-panel ui-cut-sm px-3.5 py-2 flex items-center gap-4">
          <div>
            <div className="font-display text-[10px] tracking-[0.24em] text-[var(--ui-accent)] uppercase">You</div>
            <div className="font-mono-tabular text-2xl font-bold text-white leading-none mt-0.5">{hud.kills}</div>
          </div>
          <div className="font-display text-xs tracking-[0.2em] text-white/40 uppercase">vs</div>
          <div>
            <div className="font-display text-[10px] tracking-[0.24em] text-white/65 uppercase">
              {hud.peerConnected ? 'Friend' : 'Waiting'}
            </div>
            <div className="font-mono-tabular text-2xl font-bold text-white/90 leading-none mt-0.5">{hud.peerKills}</div>
          </div>
        </div>
        <NetMetaBadges hud={hud} />
      </div>
    );
  }

  if (hud.gameMode === 'COOP_WAVES') {
    const allyPct = Math.max(0, Math.min(100, hud.peerHp));
    return (
      <div className="absolute top-5 left-6 ui-text-shadow">
        <div className="flex items-baseline gap-3">
          <span className="font-display text-xs tracking-[0.3em] text-[var(--ui-accent)] uppercase">Wave</span>
          <span className="font-display text-3xl font-bold text-white leading-none">{hud.wave}</span>
        </div>
        <div className="mt-2 flex items-center gap-2">
          <span className="w-2 h-2 rotate-45 bg-red-500" />
          <span className="font-display text-sm font-semibold tracking-[0.16em] text-white/90 uppercase">
            {hud.enemiesRemaining} {hud.enemiesRemaining === 1 ? 'hostile' : 'hostiles'} remaining
          </span>
        </div>
        <div className="mt-1 font-mono-tabular text-sm text-white/70">
          <span className="text-white/45 font-display tracking-[0.2em] text-[11px] mr-2">SCORE</span>
          {hud.score.toLocaleString()}
        </div>

        {/* Compact Ally card */}
        <div className="mt-2.5 ui-panel ui-cut-sm px-3 py-2 w-52">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-display font-bold tracking-[0.2em] text-[#22d3ee] uppercase">Ally</span>
            <span className="font-mono-tabular text-white/70">
              {hud.peerConnected ? `${hud.peerKills} kills` : 'Offline'}
            </span>
          </div>
          {!hud.peerConnected ? (
            <div className="mt-1 font-display text-[11px] tracking-[0.14em] text-white/60 uppercase">
              Waiting for friend
            </div>
          ) : !hud.peerAlive ? (
            <div className="mt-1 font-display text-[11px] font-semibold tracking-[0.18em] text-red-400 uppercase">
              Downed
            </div>
          ) : (
            <div className="mt-1.5 flex items-center gap-2">
              <div className="flex-1 h-1.5 bg-white/15 overflow-hidden">
                <div
                  className={`h-full transition-all duration-150 ${
                    allyPct <= 30 ? 'bg-red-400' : 'bg-[#22d3ee]'
                  }`}
                  style={{ width: `${allyPct}%` }}
                />
              </div>
              <span className="font-mono-tabular text-[11px] text-white/85 w-7 text-right">{Math.round(allyPct)}</span>
            </div>
          )}
        </div>

        <NetMetaBadges hud={hud} />
      </div>
    );
  }

  return (
    <div className="absolute top-5 left-6 ui-text-shadow">
      <div className="flex items-baseline gap-3">
        <span className="font-display text-xs tracking-[0.3em] text-[var(--ui-accent)] uppercase">Wave</span>
        <span className="font-display text-3xl font-bold text-white leading-none">{hud.wave}</span>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span className="w-2 h-2 rotate-45 bg-red-500" />
        <span className="font-display text-sm font-semibold tracking-[0.16em] text-white/90 uppercase">
          {hud.enemiesRemaining} {hud.enemiesRemaining === 1 ? 'hostile' : 'hostiles'} remaining
        </span>
      </div>
      <div className="mt-1 font-mono-tabular text-sm text-white/70">
        <span className="text-white/45 font-display tracking-[0.2em] text-[11px] mr-2">SCORE</span>
        {hud.score.toLocaleString()}
      </div>
    </div>
  );
}

function KillFeed({ hud }: { hud: HudSnapshot }): React.ReactElement {
  return (
    <div className={`absolute right-5 flex flex-col items-end gap-1.5 ${hud.touchActive ? 'top-44' : 'top-20 right-6'}`}>
      {hud.killFeed.map((k) => {
        const fade = Math.max(0, Math.min(1, (4.5 - k.age) / 0.6));
        const text = k.label
          ? k.headshot
            ? `${k.label} · Headshot`
            : k.label
          : k.headshot
            ? 'Headshot'
            : 'Hostile eliminated';
        return (
          <div
            key={k.id}
            className="ui-slide-in-right flex items-center gap-3 pl-3 pr-4 py-1.5 bg-black/55 border-l-2 border-[var(--ui-accent)]"
            style={{ opacity: fade }}
          >
            <span className={`font-display text-sm font-bold tracking-[0.18em] uppercase ${k.headshot ? 'text-[var(--ui-accent)]' : 'text-white'}`}>
              {text}
            </span>
            {k.points > 0 && <span className="font-mono-tabular text-sm font-bold text-white/85">+{k.points}</span>}
          </div>
        );
      })}
    </div>
  );
}

function DamageNumbers({ hud }: { hud: HudSnapshot }): React.ReactElement {
  return (
    <>
      {hud.floatingDamages.map((fd) => (
        <div
          key={fd.id}
          className="absolute -translate-x-1/2 -translate-y-1/2 font-display font-bold ui-text-shadow"
          style={{ left: fd.x, top: fd.y, opacity: fd.opacity, transform: `translate(-50%, ${-50 - (1 - fd.opacity) * 60}%)` }}
        >
          <span className={fd.isHeadshot ? 'text-lg text-[var(--ui-accent)]' : 'text-sm text-white'}>{fd.amount}</span>
        </div>
      ))}
    </>
  );
}

function DamageDirection({ hud }: { hud: HudSnapshot }): React.ReactElement | null {
  if (hud.damageAngle === null) return null;
  return (
    <div className="absolute top-1/2 left-1/2 w-56 h-56 -ml-28 -mt-28" style={{ transform: `rotate(${hud.damageAngle}rad)` }}>
      <svg viewBox="0 0 100 100" className="w-full h-full overflow-visible">
        <defs>
          <linearGradient id="dmgG" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="rgba(239,68,68,0.95)" />
            <stop offset="1" stopColor="rgba(239,68,68,0)" />
          </linearGradient>
        </defs>
        <path d="M 30 6 Q 50 -2 70 6 L 62 16 Q 50 11 38 16 Z" fill="url(#dmgG)" />
      </svg>
    </div>
  );
}

function Crosshair({ hud }: { hud: HudSnapshot }): React.ReactElement {
  const spread = hud.crosshairSpread;
  const op = Math.max(0, 1 - hud.adsBlend * 2.6);
  const line = 'absolute bg-white shadow-[0_0_2px_rgba(0,0,0,0.95)]';
  return (
    <>
      <div className="absolute top-1/2 left-1/2 w-0 h-0" style={{ opacity: op }}>
        <div className={`${line} w-[2px] h-[9px] -left-px`} style={{ top: -spread - 9 }} />
        <div className={`${line} w-[2px] h-[9px] -left-px`} style={{ top: spread }} />
        <div className={`${line} h-[2px] w-[9px] -top-px`} style={{ left: -spread - 9 }} />
        <div className={`${line} h-[2px] w-[9px] -top-px`} style={{ left: spread }} />
        <div className="absolute w-[3px] h-[3px] -left-[1.5px] -top-[1.5px] bg-white/90 rounded-full" />
      </div>
      {hud.hitMarkerTimer > 0 && (
        <svg
          className="absolute top-1/2 left-1/2 w-8 h-8 -translate-x-1/2 -translate-y-1/2"
          viewBox="0 0 24 24"
          stroke={hud.hitMarkerHeadshot ? '#f2b33d' : '#ffffff'}
          strokeWidth={hud.hitMarkerHeadshot ? 2.6 : 2}
          strokeLinecap="square"
          style={{ opacity: Math.min(1, hud.hitMarkerTimer / 0.08), filter: 'drop-shadow(0 0 2px rgba(0,0,0,0.9))' }}
        >
          <line x1="4" y1="4" x2="9" y2="9" />
          <line x1="20" y1="4" x2="15" y2="9" />
          <line x1="4" y1="20" x2="9" y2="15" />
          <line x1="20" y1="20" x2="15" y2="15" />
        </svg>
      )}
    </>
  );
}

function WaveBanner({ text }: { text: string | null }): React.ReactElement | null {
  if (!text) return null;
  // "WAVE 2 — 5 HOSTILES INBOUND" → title + subtitle
  const [title, sub] = text.split(' — ');
  return (
    <div key={text} className="absolute top-[18%] left-1/2 -translate-x-1/2 text-center" style={{ animation: 'ui-banner 2.6s ease forwards' }}>
      <div className="font-display text-4xl md:text-5xl font-bold tracking-[0.32em] text-white uppercase ui-text-shadow whitespace-nowrap">
        {title}
      </div>
      {sub && <div className="mt-2 font-display text-sm tracking-[0.4em] text-[var(--ui-accent)] uppercase ui-text-shadow">{sub}</div>}
      <div className="mx-auto mt-3 h-px w-64 bg-gradient-to-r from-transparent via-[var(--ui-accent)] to-transparent" />
    </div>
  );
}

function HealthBlock({ hud, hpPct, low }: { hud: HudSnapshot; hpPct: number; low: boolean }): React.ReactElement {
  const segments = 10;
  return (
    <div className="pb-1 ui-text-shadow">
      <div className="flex items-center gap-2 mb-1.5">
        <Cross className={`w-4 h-4 ${low ? 'text-red-400' : 'text-white/90'}`} fill="currentColor" />
        <span className={`font-mono-tabular text-3xl font-bold leading-none ${low ? 'text-red-400' : 'text-white'}`}>{hud.hp}</span>
        {hud.inWater && <span className="ml-2 font-display text-[11px] tracking-[0.25em] text-sky-300 uppercase">Wading</span>}
      </div>
      <div className="flex gap-[3px]">
        {Array.from({ length: segments }, (_, i) => {
          const segFill = Math.max(0, Math.min(1, hpPct / 10 - i));
          return (
            <div key={i} className="relative w-[18px] h-[6px] bg-white/15 -skew-x-[20deg] overflow-hidden">
              <div
                className={`absolute inset-y-0 left-0 ${low ? 'bg-red-500' : hpPct > 60 ? 'bg-white' : 'bg-[var(--ui-accent)]'}`}
                style={{ width: `${segFill * 100}%` }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function AmmoBlock({ hud }: { hud: HudSnapshot }): React.ReactElement {
  const lowMag = hud.magAmmo <= Math.ceil(hud.maxMagAmmo * 0.25);
  const empty = hud.magAmmo === 0 && hud.reserveAmmo === 0;
  return (
    <div className={`absolute text-right ui-text-shadow ${hud.touchActive ? 'right-4 top-16' : 'right-7 bottom-6'}`}>
      {/* Reload prompt (hidden on touch because the Touch Reload button pulses) */}
      {!hud.touchActive && !hud.isReloading && lowMag && !empty && (
        <div className="mb-2 flex items-center justify-end gap-2 font-display text-xs tracking-[0.25em] uppercase text-[var(--ui-accent)]">
          <KeyCap>R</KeyCap> Reload
        </div>
      )}
      {empty && <div className="mb-1.5 font-display text-xs tracking-[0.3em] uppercase text-red-400">No ammo</div>}

      <div className="flex items-end justify-end gap-3 leading-none">
        <span className={`font-mono-tabular font-bold ${hud.touchActive ? 'text-4xl' : 'text-5xl'} ${hud.magAmmo === 0 ? 'text-red-400' : lowMag ? 'text-[var(--ui-accent)]' : 'text-white'}`}>
          {hud.magAmmo}
        </span>
        <span className="font-mono-tabular text-xl font-semibold text-white/55 pb-1">{hud.reserveAmmo}</span>
      </div>

      {/* Round counter */}
      {!hud.touchActive && (
        <div className="mt-2 flex justify-end gap-[2px]">
          {Array.from({ length: hud.maxMagAmmo }, (_, i) => (
            <div key={i} className={`w-[3px] h-[9px] ${i < hud.magAmmo ? 'bg-white/90' : 'bg-white/15'}`} />
          ))}
        </div>
      )}

      <div className="mt-1.5 flex items-center justify-end gap-2.5 font-display text-[11px] tracking-[0.2em] uppercase text-white/70">
        {!hud.touchActive && (
          <>
            <span>ACR · Suppressed</span>
            <span className="text-white/30">|</span>
            <span>Auto</span>
            <span className="text-white/30">|</span>
          </>
        )}
        <span className="text-[var(--ui-accent)]">{hud.scopeZoom.toFixed(1)}×</span>
      </div>

      {hud.isReloading && (
        <div className={`mt-2 ml-auto ${hud.touchActive ? 'w-32' : 'w-48'}`}>
          <div className="h-[3px] bg-white/15 overflow-hidden">
            <div className="h-full bg-[var(--ui-accent)]" style={{ width: `${hud.reloadProgress * 100}%` }} />
          </div>
          <div className="mt-1 font-display text-[10px] tracking-[0.3em] text-white/70 uppercase">Reloading</div>
        </div>
      )}
    </div>
  );
}

// -----------------------------------------------------------------------------
function Minimap({ hud }: { hud: HudSnapshot }): React.ReactElement {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const SIZE = 184;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== SIZE * dpr) {
      canvas.width = SIZE * dpr;
      canvas.height = SIZE * dpr;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const half = SIZE / 2;
    const range = 60; // metres from centre to edge
    const scale = half / range;

    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, SIZE, SIZE);
    ctx.clip();
    ctx.fillStyle = '#0b0f13';
    ctx.fillRect(0, 0, SIZE, SIZE);

    // Map rotates with the player (forward is always up)
    ctx.save();
    ctx.translate(half, half);
    ctx.rotate(hud.playerYaw);
    ctx.scale(scale, scale);
    ctx.translate(-hud.playerX, -hud.playerZ);
    if (hud.minimapSplatCanvas) {
      ctx.globalAlpha = 0.92;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(hud.minimapSplatCanvas, -120, -120, 240, 240);
      ctx.globalAlpha = 1;
    }
    ctx.restore();

    // Range ring
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(half, half, half * 0.5, 0, TAU);
    ctx.stroke();

    // View cone
    const grad = ctx.createRadialGradient(half, half, 2, half, half, half * 0.9);
    grad.addColorStop(0, 'rgba(255,255,255,0.22)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(half, half);
    ctx.arc(half, half, half * 0.9, -Math.PI / 2 - 0.55, -Math.PI / 2 + 0.55);
    ctx.closePath();
    ctx.fill();

    // Blips
    const c = Math.cos(hud.playerYaw);
    const s = Math.sin(hud.playerYaw);
    for (const b of hud.radarBlips) {
      const dx = b.x - hud.playerX;
      const dz = b.z - hud.playerZ;
      let rx = (dx * c - dz * s) * scale;
      let ry = (dx * s + dz * c) * scale;
      const edge = half - 6;
      const outside = Math.abs(rx) > edge || Math.abs(ry) > edge;
      if (b.type !== 'enemy' && outside) continue;
      if (outside) {
        const k = edge / Math.max(Math.abs(rx), Math.abs(ry));
        rx *= k;
        ry *= k;
      }
      const x = half + rx;
      const y = half + ry;
      if (b.type === 'enemy') {
        ctx.fillStyle = outside ? 'rgba(239,68,68,0.6)' : '#ef4444';
        ctx.beginPath();
        ctx.moveTo(x, y - 4.5);
        ctx.lineTo(x + 4.5, y);
        ctx.lineTo(x, y + 4.5);
        ctx.lineTo(x - 4.5, y);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.8)';
        ctx.lineWidth = 1;
        ctx.stroke();
      } else if (b.type === 'ally') {
        ctx.fillStyle = '#22d3ee';
        ctx.beginPath();
        ctx.moveTo(x, y - 4.5);
        ctx.lineTo(x + 4.5, y);
        ctx.lineTo(x, y + 4.5);
        ctx.lineTo(x - 4.5, y);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.85)';
        ctx.lineWidth = 1;
        ctx.stroke();
      } else {
        ctx.fillStyle = b.type === 'health' ? '#34d399' : '#f2b33d';
        ctx.fillRect(x - 3, y - 3, 6, 6);
        ctx.strokeStyle = 'rgba(0,0,0,0.8)';
        ctx.strokeRect(x - 3, y - 3, 6, 6);
        if (b.type === 'health') {
          ctx.fillStyle = '#0b0f13';
          ctx.fillRect(x - 0.6, y - 2, 1.2, 4);
          ctx.fillRect(x - 2, y - 0.6, 4, 1.2);
        }
      }
    }

    // Player arrow
    ctx.translate(half, half);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5.5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5.5, 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // North marker on the frame
    const na = -Math.PI / 2 + hud.playerYaw;
    const nx = half + Math.cos(na) * (half - 10);
    const ny = half + Math.sin(na) * (half - 10);
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.beginPath();
    ctx.arc(nx, ny, 8, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#f2b33d';
    ctx.font = 'bold 10px "Chakra Petch", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', nx, ny + 0.5);
  }, [hud.playerX, hud.playerZ, hud.playerYaw, hud.radarBlips, hud.minimapSplatCanvas]);

  return (
    <div className="relative ui-cut p-[3px] bg-white/15">
      <canvas ref={ref} style={{ width: SIZE, height: SIZE }} className="block ui-cut" />
      <div className="absolute bottom-1.5 right-2.5 font-display text-[9px] tracking-[0.2em] text-white/60">M · MAP</div>
    </div>
  );
}
