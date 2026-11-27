/**
 * Controller navigation for menus: D-pad / left stick moves focus between
 * [data-nav] elements inside the active menu, left/right adjusts sliders,
 * A activates, B goes back, Start runs `onStart` (e.g. resume).
 * Keyboard users get the same via Tab / arrows / Enter on native buttons.
 */
import { useEffect, useRef } from 'react';
import type { FpsGameEngine } from '../game/FpsEngine';
import { playUiSound } from './uiAudio';

interface NavOptions {
  enabled: boolean;
  /** Element that contains this menu's [data-nav] controls */
  root: React.RefObject<HTMLElement | null>;
  onBack?: () => void;
  onStart?: () => void;
  /** Extra buttons (e.g. LB/RB to switch settings tabs) */
  onShoulder?: (dir: -1 | 1) => void;
}

export function useMenuNav(engine: React.RefObject<FpsGameEngine | null>, opts: NavOptions): void {
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    if (!opts.enabled) return;
    let raf = 0;
    const initial = engine.current?.getGamepadTelemetry();
    const prev: Record<string, boolean> = initial?.connected
      ? {
          a: initial.buttons.a,
          b: initial.buttons.b,
          back: initial.buttons.back,
          start: initial.buttons.start,
          lb: initial.buttons.lb,
          rb: initial.buttons.rb,
        }
      : {};
    let repeatAt = 0;
    let lastDir = 0;

    const focusables = (): HTMLElement[] => {
      const root = optsRef.current.root.current;
      if (!root) return [];
      return Array.from(root.querySelectorAll<HTMLElement>('[data-nav]')).filter(
        (el) => !(el as HTMLButtonElement).disabled && el.offsetParent !== null && !el.closest('[inert]')
      );
    };

    const move = (dir: number) => {
      const items = focusables();
      if (items.length === 0) return;
      const idx = items.indexOf(document.activeElement as HTMLElement);
      const next = idx < 0 ? 0 : (idx + dir + items.length) % items.length;
      if (items[next] !== document.activeElement) {
        playUiSound('hover');
      }
      items[next].focus();
    };

    const adjust = (dir: number) => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return;
      if (el instanceof HTMLInputElement && el.type === 'range') {
        const step = Number(el.step) || 1;
        const v = Math.min(Number(el.max), Math.max(Number(el.min), Number(el.value) + dir * step));
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(el, String(v));
        el.dispatchEvent(new Event('input', { bubbles: true }));
      } else if (el.parentElement) {
        // Segmented controls: move between sibling options
        const sibs = Array.from(el.parentElement.querySelectorAll<HTMLElement>(':scope > [data-nav]'));
        if (sibs.length > 1) {
          const i = sibs.indexOf(el);
          const n = sibs[Math.min(sibs.length - 1, Math.max(0, i + dir))];
          n.focus();
          n.click();
        }
      }
    };

    const loop = () => {
      const e = engine.current;
      if (e) {
        const t = e.getGamepadTelemetry();
        if (t.connected) {
          const b = t.buttons;
          const edge = (k: string, v: boolean) => {
            const was = prev[k];
            prev[k] = v;
            return v && !was;
          };
          const now = performance.now();
          const vert = b.dpadUp || t.leftStick.y < -0.6 ? -1 : b.dpadDown || t.leftStick.y > 0.6 ? 1 : 0;
          const horiz = b.dpadLeft || t.leftStick.x < -0.6 ? -1 : b.dpadRight || t.leftStick.x > 0.6 ? 1 : 0;
          const dir = vert !== 0 ? vert * 10 : horiz;
          if (dir !== 0 && (dir !== lastDir || now > repeatAt)) {
            repeatAt = now + (dir === lastDir ? 110 : 380);
            if (vert !== 0) move(vert);
            else adjust(horiz);
          }
          lastDir = dir;

          if (edge('a', b.a)) {
            const el = document.activeElement as HTMLElement | null;
            if (el && el.hasAttribute('data-nav')) el.click();
            else move(1);
          }
          if (edge('b', b.b) || edge('back', b.back)) optsRef.current.onBack?.();
          if (edge('start', b.start)) optsRef.current.onStart?.();
          if (edge('lb', b.lb)) optsRef.current.onShoulder?.(-1);
          if (edge('rb', b.rb)) optsRef.current.onShoulder?.(1);
        }
      }
      raf = requestAnimationFrame(loop);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Tab' || ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
        playUiSound('hover');
      }
    };
    window.addEventListener('keydown', onKey);
    raf = requestAnimationFrame(loop);
    return () => {
      window.removeEventListener('keydown', onKey);
      cancelAnimationFrame(raf);
    };
  }, [opts.enabled, engine]);
}
