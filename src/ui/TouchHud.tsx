/**
 * Mobile / Touch HUD: floating or fixed virtual movement joystick,
 * multi-touch camera look, aim-while-firing trigger, and customizable
 * placement, scale, opacity, and sensitivity via Settings.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Crosshair, Flame, Map as MapIcon, Pause, RotateCw, ArrowUp, ChevronUp } from 'lucide-react';
import type { FpsGameEngine, HudSnapshot } from '../game/FpsEngine';
import type { GameSettings } from './settings';
import { playUiSound } from './uiAudio';

const JOY_MAX_R = 46;
const JOY_DEADZONE = 0.14;
const AUTO_SPRINT_Y = 0.84;

export function TouchHud({
  engine,
  hud,
  settings,
  onPause,
  onToggleMap,
}: {
  engine: React.RefObject<FpsGameEngine | null>;
  hud: HudSnapshot;
  settings: GameSettings;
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

  const layout = settings.touchLayout;
  const scale = settings.touchScale;
  const opacity = settings.touchOpacity;
  const isLeftHandedMove = layout.joystick.x > 0.5;
  const maxR = JOY_MAX_R * scale;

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

  // ---- Virtual Joystick ----
  const updateJoystick = (clientX: number, clientY: number) => {
    const origin = originRef.current;
    if (!origin) return;
    const rawDx = clientX - origin.x;
    const rawDy = clientY - origin.y;
    const dist = Math.hypot(rawDx, rawDy);
    const clamped = Math.min(dist, maxR);
    const angle = dist > 0.001 ? Math.atan2(rawDy, rawDx) : 0;
    const tx = (Math.cos(angle) * clamped) / scale;
    const ty = (Math.sin(angle) * clamped) / scale;
    setJoyThumb({ x: tx, y: ty });

    const mag = clamped / maxR;
    if (mag < JOY_DEADZONE) {
      setTouchSprint(false);
      engine.current?.setTouchMove(0, 0, false);
      return;
    }

    const norm = (mag - JOY_DEADZONE) / (1 - JOY_DEADZONE);
    const nx = Math.cos(angle) * norm;
    const ny = Math.sin(angle) * norm;
    const sprinting = settings.touchAutoSprint && -ny > AUTO_SPRINT_Y && Math.abs(nx) < 0.7;
    setTouchSprint(sprinting);
    engine.current?.setTouchMove(nx, ny, sprinting);
  };

  const onMoveZoneStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (moveTouchId.current !== null) return;
    const t = e.changedTouches[0];
    if (!t) return;
    moveTouchId.current = t.identifier;

    if (settings.touchJoystickMode === 'fixed') {
      const o = {
        x: layout.joystick.x * window.innerWidth,
        y: layout.joystick.y * window.innerHeight,
      };
      originRef.current = o;
      setJoyOrigin(o);
      updateJoystick(t.clientX, t.clientY);
      return;
    }

    const minX = isLeftHandedMove ? window.innerWidth * 0.6 : 68;
    const maxX = isLeftHandedMove ? window.innerWidth - 68 : window.innerWidth * 0.4;
    const cx = Math.max(minX, Math.min(maxX, t.clientX));
    const cy = Math.max(100, Math.min(window.innerHeight - 72, t.clientY));
    const o = { x: cx, y: cy };
    originRef.current = o;
    setJoyOrigin(o);
    setJoyThumb({ x: 0, y: 0 });
    setTouchSprint(false);
    engine.current?.setTouchMove(0, 0, false);
  };

  const onMoveZoneMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (moveTouchId.current === null) return;
    const t = findTouch(e.changedTouches, moveTouchId.current);
    if (!t) return;
    updateJoystick(t.clientX, t.clientY);
  };

  const onMoveZoneEnd = (e: React.TouchEvent<HTMLDivElement>) => {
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

  // ---- Camera Look Zone ----
  const onLookZoneStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (lookTouchId.current !== null) return;
    const t = e.changedTouches[0];
    if (!t) return;
    lookTouchId.current = t.identifier;
    lastLookRef.current = { x: t.clientX, y: t.clientY };
  };

  const onLookZoneMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (lookTouchId.current === null || !lastLookRef.current) return;
    const t = findTouch(e.changedTouches, lookTouchId.current);
    if (!t) return;
    const dx = t.clientX - lastLookRef.current.x;
    const dy = t.clientY - lastLookRef.current.y;
    lastLookRef.current = { x: t.clientX, y: t.clientY };
    engine.current?.addTouchLook(dx, dy);
  };

  const onLookZoneEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (lookTouchId.current === null) return;
    const t = findTouch(e.changedTouches, lookTouchId.current);
    if (!t) return;
    lookTouchId.current = null;
    lastLookRef.current = null;
  };

  // ---- Primary Aim-While-Firing Button ----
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

  // ---- Secondary Fire Button (Two-Thumb Shoot) ----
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

  const posStyle = (pos: { x: number; y: number }): React.CSSProperties => ({
    left: `${pos.x * 100}%`,
    top: `${pos.y * 100}%`,
    transform: `translate(-50%, -50%) scale(${scale})`,
    opacity,
  });

  return (
    <div className="fixed inset-0 z-25 pointer-events-none select-none ui-fade-in">
      {/* Movement Touch Zone (follows whichever side the joystick is placed on) */}
      <div
        className={`absolute top-16 bottom-0 w-[44%] pointer-events-auto touch-none ${
          isLeftHandedMove ? 'right-0' : 'left-0'
        }`}
        onTouchStart={onMoveZoneStart}
        onTouchMove={onMoveZoneMove}
        onTouchEnd={onMoveZoneEnd}
        onTouchCancel={onMoveZoneEnd}
      />

      {/* Camera Look Touch Zone */}
      <div
        className={`absolute top-16 bottom-0 w-[56%] pointer-events-auto touch-none ${
          isLeftHandedMove ? 'left-0' : 'right-0'
        }`}
        onTouchStart={onLookZoneStart}
        onTouchMove={onLookZoneMove}
        onTouchEnd={onLookZoneEnd}
        onTouchCancel={onLookZoneEnd}
      />

      {/* Active Virtual Joystick OR Idle Resting Ring */}
      {joyOrigin ? (
        <div
          className="fixed w-[116px] h-[116px] rounded-full border border-white/25 bg-black/25 backdrop-blur-[2px] flex items-center justify-center"
          style={{
            left: joyOrigin.x,
            top: joyOrigin.y,
            transform: `translate(-50%, -50%) scale(${scale})`,
            opacity,
          }}
        >
          {settings.touchAutoSprint && (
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
          )}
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
        <div
          style={posStyle(layout.joystick)}
          className="fixed w-[104px] h-[104px] rounded-full border border-white/15 bg-black/20 flex items-center justify-center"
        >
          <div className="w-10 h-10 rounded-full border border-white/25 bg-white/10" />
          <span className="absolute -bottom-5 font-display text-[9px] tracking-[0.24em] text-white/40 uppercase">
            Move
          </span>
        </div>
      )}

      {/* Secondary Fire Button */}
      {settings.touchShowLeftFire && (
        <button
          type="button"
          aria-label="Fire"
          style={posStyle(layout.leftFire)}
          onTouchStart={onLeftFireStart}
          onTouchEnd={onLeftFireEnd}
          onTouchCancel={onLeftFireEnd}
          className={`fixed w-14 h-14 rounded-full pointer-events-auto touch-none flex items-center justify-center border transition-colors active:scale-95 ${
            firingVisual
              ? 'bg-[var(--ui-accent)] border-white text-[#14100a] shadow-[0_0_20px_rgba(242,179,61,0.55)]'
              : 'bg-black/45 border-white/25 text-white/85 backdrop-blur-sm'
          }`}
        >
          <Flame className="w-6 h-6" />
        </button>
      )}

      {/* Utility Cluster: Map + Pause */}
      <div
        style={posStyle(layout.utility)}
        className="fixed flex items-center gap-2 pointer-events-auto touch-none"
      >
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

      {/* Primary Fire (Hold & drag to aim while firing) */}
      <button
        type="button"
        aria-label="Fire weapon"
        style={posStyle(layout.fire)}
        onTouchStart={onRightFireStart}
        onTouchMove={onRightFireMove}
        onTouchEnd={onRightFireEnd}
        onTouchCancel={onRightFireEnd}
        className={`fixed w-[78px] h-[78px] rounded-full pointer-events-auto touch-none flex flex-col items-center justify-center border-2 transition-colors active:scale-95 ${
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
        style={posStyle(layout.jump)}
        onTouchStart={(e) => {
          e.stopPropagation();
          playUiSound('hover');
          engine.current?.triggerTouchJump();
        }}
        className="fixed w-14 h-14 rounded-full pointer-events-auto touch-none bg-black/45 border border-white/25 text-white/90 active:bg-white/25 active:scale-95 backdrop-blur-sm flex flex-col items-center justify-center"
      >
        <ArrowUp className="w-5 h-5" />
        <span className="font-display text-[8px] font-bold tracking-[0.18em] uppercase">Jump</span>
      </button>

      {/* ADS / Scope Toggle */}
      <button
        type="button"
        aria-label="Aim down sights"
        style={posStyle(layout.aim)}
        onTouchStart={(e) => {
          e.stopPropagation();
          playUiSound('click');
          engine.current?.toggleTouchAds();
        }}
        className={`fixed w-14 h-14 rounded-full pointer-events-auto touch-none border flex flex-col items-center justify-center active:scale-95 backdrop-blur-sm transition-colors ${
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
          style={posStyle(layout.zoom)}
          onTouchStart={(e) => {
            e.stopPropagation();
            playUiSound('tab');
            engine.current?.cycleTouchZoom();
          }}
          className="fixed h-11 px-3 ui-cut-sm pointer-events-auto touch-none bg-black/65 border border-[var(--ui-accent)]/70 text-[var(--ui-accent)] active:bg-white/20 backdrop-blur-sm font-mono-tabular text-xs font-bold"
        >
          {hud.scopeZoom.toFixed(1)}×
        </button>
      )}

      {/* Reload */}
      <button
        type="button"
        aria-label="Reload weapon"
        style={posStyle(layout.reload)}
        onTouchStart={(e) => {
          e.stopPropagation();
          playUiSound('click');
          engine.current?.triggerTouchReload();
        }}
        className={`fixed w-[54px] h-[54px] rounded-full pointer-events-auto touch-none border flex flex-col items-center justify-center active:scale-95 backdrop-blur-sm transition-colors ${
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
  );
}
