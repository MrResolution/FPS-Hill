/**
 * Mobile / Touch HUD: floating virtual movement joystick on the left,
 * multi-touch camera look on the right, aim-while-firing trigger, and
 * ergonomic ADS, Zoom, Jump, Reload, Map, and Pause buttons.
 * Activates automatically whenever the user touches the screen.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Crosshair, Flame, Map as MapIcon, Pause, RotateCw, ArrowUp, ChevronUp } from 'lucide-react';
import type { FpsGameEngine, HudSnapshot } from '../game/FpsEngine';
import { playUiSound } from './uiAudio';

const JOY_MAX_R = 46;
const JOY_DEADZONE = 0.14;
const AUTO_SPRINT_Y = 0.84;

export function TouchHud({
  engine,
  hud,
  onPause,
  onToggleMap,
}: {
  engine: React.RefObject<FpsGameEngine | null>;
  hud: HudSnapshot;
  onPause: () => void;
  onToggleMap: () => void;
}): React.ReactElement {
  const moveTouchId = useRef<number | null>(null);
  const lookTouchId = useRef<number | null>(null);
  const fireTouchId = useRef<number | null>(null);
  const leftFireTouchId = useRef<number | null>(null);

  const originRef = useRef<{ x: number; y: number } | null>(null);
  const lastLookRef = useRef<{ x: number; y: number } | null>(null);
  const lastFireRef = useRef<{ x: number; y: number } | null>(null);

  const [joyOrigin, setJoyOrigin] = useState<{ x: number; y: number } | null>(null);
  const [joyThumb, setJoyThumb] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [touchSprint, setTouchSprint] = useState(false);
  const [firingVisual, setFiringVisual] = useState(false);

  // Always clear touch inputs if the Touch HUD unmounts (pause, death, or switch to mouse/gamepad)
  useEffect(() => {
    const e = engine.current;
    return () => {
      e?.setTouchMove(0, 0, false);
      e?.setTouchFire(false);
    };
  }, [engine]);

  const findTouch = (list: React.TouchList, id: number): React.Touch | null => {
    for (let i = 0; i < list.length; i++) {
      if (list[i].identifier === id) return list[i];
    }
    return null;
  };

  // ---- Left Virtual Joystick ----
  const updateJoystick = (clientX: number, clientY: number) => {
    const origin = originRef.current;
    if (!origin) return;
    const rawDx = clientX - origin.x;
    const rawDy = clientY - origin.y;
    const dist = Math.hypot(rawDx, rawDy);
    const clamped = Math.min(dist, JOY_MAX_R);
    const angle = dist > 0.001 ? Math.atan2(rawDy, rawDx) : 0;
    const tx = Math.cos(angle) * clamped;
    const ty = Math.sin(angle) * clamped;
    setJoyThumb({ x: tx, y: ty });

    const mag = clamped / JOY_MAX_R;
    if (mag < JOY_DEADZONE) {
      setTouchSprint(false);
      engine.current?.setTouchMove(0, 0, false);
      return;
    }

    const norm = (mag - JOY_DEADZONE) / (1 - JOY_DEADZONE);
    const nx = Math.cos(angle) * norm;
    const ny = Math.sin(angle) * norm;
    const sprinting = -ny > AUTO_SPRINT_Y && Math.abs(nx) < 0.7;
    setTouchSprint(sprinting);
    engine.current?.setTouchMove(nx, ny, sprinting);
  };

  const onLeftZoneStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (moveTouchId.current !== null) return;
    const t = e.changedTouches[0];
    if (!t) return;
    moveTouchId.current = t.identifier;
    const cx = Math.max(68, Math.min(window.innerWidth * 0.4, t.clientX));
    const cy = Math.max(110, Math.min(window.innerHeight - 76, t.clientY));
    const o = { x: cx, y: cy };
    originRef.current = o;
    setJoyOrigin(o);
    setJoyThumb({ x: 0, y: 0 });
    setTouchSprint(false);
    engine.current?.setTouchMove(0, 0, false);
  };

  const onLeftZoneMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (moveTouchId.current === null) return;
    const t = findTouch(e.changedTouches, moveTouchId.current);
    if (!t) return;
    updateJoystick(t.clientX, t.clientY);
  };

  const onLeftZoneEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (moveTouchId.current === null) return;
    const t = findTouch(e.changedTouches, moveTouchId.current);
    if (!t) return;
    moveTouchId.current = null;
    originRef.current = null;
    setJoyOrigin(null);
    setJoyThumb({ x: 0, y: 0 });
    setTouchSprint(false);
    engine.current?.setTouchMove(0, 0, false);
  };

  // ---- Right Camera Look Zone ----
  const onRightZoneStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (lookTouchId.current !== null) return;
    const t = e.changedTouches[0];
    if (!t) return;
    lookTouchId.current = t.identifier;
    lastLookRef.current = { x: t.clientX, y: t.clientY };
  };

  const onRightZoneMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (lookTouchId.current === null || !lastLookRef.current) return;
    const t = findTouch(e.changedTouches, lookTouchId.current);
    if (!t) return;
    const dx = t.clientX - lastLookRef.current.x;
    const dy = t.clientY - lastLookRef.current.y;
    lastLookRef.current = { x: t.clientX, y: t.clientY };
    engine.current?.addTouchLook(dx, dy);
  };

  const onRightZoneEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (lookTouchId.current === null) return;
    const t = findTouch(e.changedTouches, lookTouchId.current);
    if (!t) return;
    lookTouchId.current = null;
    lastLookRef.current = null;
  };

  // ---- Right Aim-While-Firing Button ----
  const onRightFireStart = (e: React.TouchEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (fireTouchId.current !== null) return;
    const t = e.changedTouches[0];
    if (!t) return;
    fireTouchId.current = t.identifier;
    lastFireRef.current = { x: t.clientX, y: t.clientY };
    setFiringVisual(true);
    engine.current?.setTouchFire(true);
  };

  const onRightFireMove = (e: React.TouchEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (fireTouchId.current === null || !lastFireRef.current) return;
    const t = findTouch(e.changedTouches, fireTouchId.current);
    if (!t) return;
    const dx = t.clientX - lastFireRef.current.x;
    const dy = t.clientY - lastFireRef.current.y;
    lastFireRef.current = { x: t.clientX, y: t.clientY };
    engine.current?.addTouchLook(dx, dy);
  };

  const onRightFireEnd = (e: React.TouchEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (fireTouchId.current === null) return;
    const t = findTouch(e.changedTouches, fireTouchId.current);
    if (!t) return;
    fireTouchId.current = null;
    lastFireRef.current = null;
    if (leftFireTouchId.current === null) {
      setFiringVisual(false);
      engine.current?.setTouchFire(false);
    }
  };

  // ---- Left Secondary Fire Button (Two-Thumb Shoot) ----
  const onLeftFireStart = (e: React.TouchEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (leftFireTouchId.current !== null) return;
    const t = e.changedTouches[0];
    if (!t) return;
    leftFireTouchId.current = t.identifier;
    setFiringVisual(true);
    engine.current?.setTouchFire(true);
  };

  const onLeftFireEnd = (e: React.TouchEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (leftFireTouchId.current === null) return;
    const t = findTouch(e.changedTouches, leftFireTouchId.current);
    if (!t) return;
    leftFireTouchId.current = null;
    if (fireTouchId.current === null) {
      setFiringVisual(false);
      engine.current?.setTouchFire(false);
    }
  };

  const scoped = hud.adsBlend > 0.25;
  const lowAmmo = hud.magAmmo <= Math.ceil(hud.maxMagAmmo * 0.25);

  return (
    <div className="fixed inset-0 z-25 pointer-events-none select-none ui-fade-in">
      {/* Left Movement Touch Zone */}
      <div
        className="absolute left-0 top-16 bottom-0 w-[44%] pointer-events-auto touch-none"
        onTouchStart={onLeftZoneStart}
        onTouchMove={onLeftZoneMove}
        onTouchEnd={onLeftZoneEnd}
        onTouchCancel={onLeftZoneEnd}
      />

      {/* Right Camera Look Touch Zone */}
      <div
        className="absolute right-0 top-16 bottom-0 w-[56%] pointer-events-auto touch-none"
        onTouchStart={onRightZoneStart}
        onTouchMove={onRightZoneMove}
        onTouchEnd={onRightZoneEnd}
        onTouchCancel={onRightZoneEnd}
      />

      {/* Active Floating Joystick Visual OR Idle Resting Ghost Ring */}
      {joyOrigin ? (
        <div
          className="fixed w-[116px] h-[116px] -ml-[58px] -mt-[58px] rounded-full border border-white/25 bg-black/25 backdrop-blur-[2px] flex items-center justify-center"
          style={{ left: joyOrigin.x, top: joyOrigin.y }}
        >
          {/* Auto-sprint lock notch */}
          <div
            className={`absolute -top-6 flex flex-col items-center transition-colors ${
              touchSprint ? 'text-[var(--ui-accent)] scale-110' : 'text-white/40'
            }`}
          >
            <ChevronUp className="w-4 h-4" />
            <span className="font-display text-[9px] font-bold tracking-[0.22em] uppercase leading-none">
              Sprint
            </span>
          </div>
          <div className="w-6 h-6 rounded-full border border-white/15" />
          <div
            className={`absolute w-12 h-12 rounded-full border-2 shadow-lg transition-colors ${
              touchSprint
                ? 'bg-[var(--ui-accent)]/85 border-white'
                : 'bg-white/25 border-white/75'
            }`}
            style={{ transform: `translate(${joyThumb.x}px, ${joyThumb.y}px)` }}
          />
        </div>
      ) : (
        <div className="fixed left-7 bottom-24 w-[104px] h-[104px] rounded-full border border-white/15 bg-black/20 flex items-center justify-center">
          <div className="w-10 h-10 rounded-full border border-white/25 bg-white/10" />
          <span className="absolute -bottom-5 font-display text-[9px] tracking-[0.24em] text-white/40 uppercase">
            Move
          </span>
        </div>
      )}

      {/* Left-side secondary fire button for two-thumb aim & shoot */}
      <button
        type="button"
        aria-label="Fire"
        onTouchStart={onLeftFireStart}
        onTouchEnd={onLeftFireEnd}
        onTouchCancel={onLeftFireEnd}
        className={`fixed left-7 bottom-56 w-14 h-14 rounded-full pointer-events-auto touch-none flex items-center justify-center border transition-transform active:scale-95 ${
          firingVisual
            ? 'bg-[var(--ui-accent)] border-white text-[#14100a] shadow-[0_0_20px_rgba(242,179,61,0.55)]'
            : 'bg-black/45 border-white/25 text-white/85 backdrop-blur-sm'
        }`}
      >
        <Flame className="w-6 h-6" />
      </button>

      {/* Top-Right Touch Utility Buttons: Map + Pause */}
      <div className="fixed top-3.5 right-4 flex items-center gap-2 pointer-events-auto touch-none">
        <button
          type="button"
          aria-label="Tactical map"
          onTouchStart={(e) => {
            e.stopPropagation();
            playUiSound('tab');
            onToggleMap();
          }}
          className="h-10 px-3 ui-cut-sm bg-black/55 border border-white/20 text-white/85 active:bg-white/20 backdrop-blur-sm flex items-center gap-1.5 font-display text-[11px] font-bold tracking-[0.18em] uppercase"
        >
          <MapIcon className="w-4 h-4 text-[var(--ui-accent)]" />
          Map
        </button>
        <button
          type="button"
          aria-label="Pause"
          onTouchStart={(e) => {
            e.stopPropagation();
            playUiSound('back');
            onPause();
          }}
          className="w-10 h-10 ui-cut-sm bg-black/55 border border-white/20 text-white/85 active:bg-white/20 backdrop-blur-sm flex items-center justify-center"
        >
          <Pause className="w-4 h-4" />
        </button>
      </div>

      {/* Right Action Cluster: Fire (with aim-drag), ADS, Zoom, Jump, Reload */}
      <div className="fixed right-5 bottom-6 pointer-events-none">
        {/* Primary Fire (Hold & drag to aim while firing) */}
        <button
          type="button"
          aria-label="Fire weapon"
          onTouchStart={onRightFireStart}
          onTouchMove={onRightFireMove}
          onTouchEnd={onRightFireEnd}
          onTouchCancel={onRightFireEnd}
          className={`fixed right-6 bottom-7 w-[78px] h-[78px] rounded-full pointer-events-auto touch-none flex flex-col items-center justify-center border-2 transition-transform active:scale-95 ${
            firingVisual
              ? 'bg-[var(--ui-accent)] border-white text-[#14100a] shadow-[0_0_26px_rgba(242,179,61,0.65)]'
              : 'bg-black/50 border-[var(--ui-accent)]/75 text-[var(--ui-accent)] backdrop-blur-sm'
          }`}
        >
          <Flame className="w-7 h-7" />
          <span className="font-display text-[9px] font-bold tracking-[0.2em] uppercase mt-0.5">Fire</span>
        </button>

        {/* Jump */}
        <button
          type="button"
          aria-label="Jump"
          onTouchStart={(e) => {
            e.stopPropagation();
            playUiSound('hover');
            engine.current?.triggerTouchJump();
          }}
          className="fixed right-8 bottom-[7.5rem] w-14 h-14 rounded-full pointer-events-auto touch-none bg-black/45 border border-white/25 text-white/90 active:bg-white/25 active:scale-95 backdrop-blur-sm flex flex-col items-center justify-center"
        >
          <ArrowUp className="w-5 h-5" />
          <span className="font-display text-[8px] font-bold tracking-[0.18em] uppercase">Jump</span>
        </button>

        {/* ADS / Scope Toggle */}
        <button
          type="button"
          aria-label="Aim down sights"
          onTouchStart={(e) => {
            e.stopPropagation();
            playUiSound('click');
            engine.current?.toggleTouchAds();
          }}
          className={`fixed right-[7.2rem] bottom-[5.8rem] w-14 h-14 rounded-full pointer-events-auto touch-none border flex flex-col items-center justify-center active:scale-95 backdrop-blur-sm transition-colors ${
            scoped
              ? 'bg-[var(--ui-accent)] border-white text-[#14100a]'
              : 'bg-black/45 border-white/25 text-white/90'
          }`}
        >
          <Crosshair className="w-5 h-5" />
          <span className="font-display text-[8px] font-bold tracking-[0.18em] uppercase mt-0.5">
            {scoped ? 'Scoped' : 'Aim'}
          </span>
        </button>

        {/* Scope Magnification Cycle (visible when scoped) */}
        {scoped && (
          <button
            type="button"
            aria-label="Cycle scope zoom"
            onTouchStart={(e) => {
              e.stopPropagation();
              playUiSound('tab');
              engine.current?.cycleTouchZoom();
            }}
            className="fixed right-[11.3rem] bottom-[6.4rem] h-11 px-3 ui-cut-sm pointer-events-auto touch-none bg-black/65 border border-[var(--ui-accent)]/70 text-[var(--ui-accent)] active:bg-white/20 backdrop-blur-sm font-mono-tabular text-xs font-bold"
          >
            {hud.scopeZoom.toFixed(1)}×
          </button>
        )}

        {/* Reload */}
        <button
          type="button"
          aria-label="Reload weapon"
          onTouchStart={(e) => {
            e.stopPropagation();
            playUiSound('click');
            engine.current?.triggerTouchReload();
          }}
          className={`fixed right-[7.2rem] bottom-7 w-[54px] h-[54px] rounded-full pointer-events-auto touch-none border flex flex-col items-center justify-center active:scale-95 backdrop-blur-sm transition-colors ${
            hud.isReloading
              ? 'bg-white/20 border-[var(--ui-accent)] text-[var(--ui-accent)]'
              : lowAmmo
              ? 'bg-amber-500/25 border-[var(--ui-accent)] text-[var(--ui-accent)] animate-pulse'
              : 'bg-black/45 border-white/25 text-white/85'
          }`}
        >
          <RotateCw className={`w-4 h-4 ${hud.isReloading ? 'animate-spin' : ''}`} />
          <span className="font-display text-[8px] font-bold tracking-[0.16em] uppercase mt-0.5">
            {hud.isReloading ? `${Math.round(hud.reloadProgress * 100)}%` : 'Reload'}
          </span>
        </button>
      </div>
    </div>
  );
}
