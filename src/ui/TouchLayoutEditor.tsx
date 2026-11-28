/**
 * Interactive full-screen editor for repositioning mobile / tablet HUD controls.
 * Supports drag-and-drop via Pointer Events (works with both touch and mouse),
 * right-hand / left-hand presets, live scale/opacity preview, and reset.
 */
import React, { useRef, useState } from 'react';
import { ArrowUp, Crosshair, Flame, Map as MapIcon, Move, Pause, RotateCcw, RotateCw, Check, X } from 'lucide-react';
import {
  cloneTouchLayout,
  DEFAULT_TOUCH_LAYOUT,
  LEFT_HANDED_TOUCH_LAYOUT,
  type TouchControlId,
  type TouchHudLayout,
} from './settings';
import { playUiSound } from './uiAudio';

const CONTROL_LABELS: Record<TouchControlId, string> = {
  joystick: 'Move Stick',
  leftFire: 'Left Fire',
  fire: 'Primary Fire',
  jump: 'Jump',
  aim: 'Aim / Scope',
  reload: 'Reload',
  zoom: 'Scope Zoom',
  utility: 'Map & Pause',
};

const clampPos = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

export function TouchLayoutEditor({
  layout,
  scale,
  opacity,
  showLeftFire,
  onSave,
  onCancel,
}: {
  layout: TouchHudLayout;
  scale: number;
  opacity: number;
  showLeftFire: boolean;
  onSave: (next: TouchHudLayout) => void;
  onCancel: () => void;
}): React.ReactElement {
  const [draft, setDraft] = useState<TouchHudLayout>(() => cloneTouchLayout(layout));
  const [selected, setSelected] = useState<TouchControlId>('fire');
  const [toolbarTop, setToolbarTop] = useState(true);
  const dragRef = useRef<{
    id: TouchControlId;
    pointerId: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);

  const onControlPointerDown = (id: TouchControlId, e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const cur = draft[id];
    const cx = cur.x * window.innerWidth;
    const cy = cur.y * window.innerHeight;
    dragRef.current = {
      id,
      pointerId: e.pointerId,
      offsetX: cx - e.clientX,
      offsetY: cy - e.clientY,
    };
    setSelected(id);
  };

  const onControlPointerMove = (id: TouchControlId, e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== id || drag.pointerId !== e.pointerId) return;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const nx = clampPos((e.clientX + drag.offsetX) / w, 0.05, 0.95);
    const ny = clampPos((e.clientY + drag.offsetY) / h, 0.06, 0.94);
    setDraft((prev) => ({
      ...prev,
      [id]: { x: Number(nx.toFixed(3)), y: Number(ny.toFixed(3)) },
    }));
  };

  const onControlPointerUp = (id: TouchControlId, e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== id || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const items: {
    id: TouchControlId;
    hidden?: boolean;
    render: (isSelected: boolean) => React.ReactElement;
  }[] = [
    {
      id: 'joystick',
      render: (sel) => (
        <div
          className={`w-[104px] h-[104px] rounded-full border-2 flex items-center justify-center ${
            sel ? 'border-[var(--ui-accent)] bg-black/55 shadow-[0_0_24px_rgba(242,179,61,0.45)]' : 'border-white/35 bg-black/35'
          }`}
        >
          <div className="w-10 h-10 rounded-full border border-white/40 bg-white/15 flex items-center justify-center">
            <Move className="w-4 h-4 text-white/80" />
          </div>
          <span className="absolute -bottom-5 font-display text-[9px] tracking-[0.22em] text-white/80 uppercase whitespace-nowrap">
            Move
          </span>
        </div>
      ),
    },
    {
      id: 'leftFire',
      hidden: !showLeftFire,
      render: (sel) => (
        <div
          className={`w-14 h-14 rounded-full border-2 flex flex-col items-center justify-center ${
            sel ? 'border-[var(--ui-accent)] bg-amber-500/25 shadow-[0_0_20px_rgba(242,179,61,0.45)]' : 'border-white/35 bg-black/45'
          }`}
        >
          <Flame className="w-5 h-5 text-white" />
          <span className="font-display text-[7px] font-bold tracking-[0.16em] uppercase text-white/80">Fire L</span>
        </div>
      ),
    },
    {
      id: 'fire',
      render: (sel) => (
        <div
          className={`w-[78px] h-[78px] rounded-full border-2 flex flex-col items-center justify-center ${
            sel ? 'border-white bg-amber-500/35 shadow-[0_0_24px_rgba(242,179,61,0.6)]' : 'border-[var(--ui-accent)] bg-black/50'
          }`}
        >
          <Flame className="w-7 h-7 text-[var(--ui-accent)]" />
          <span className="font-display text-[9px] font-bold tracking-[0.2em] uppercase text-[var(--ui-accent)] mt-0.5">Fire</span>
        </div>
      ),
    },
    {
      id: 'jump',
      render: (sel) => (
        <div
          className={`w-14 h-14 rounded-full border-2 flex flex-col items-center justify-center ${
            sel ? 'border-[var(--ui-accent)] bg-white/15' : 'border-white/35 bg-black/45'
          }`}
        >
          <ArrowUp className="w-5 h-5 text-white" />
          <span className="font-display text-[8px] font-bold tracking-[0.18em] uppercase text-white">Jump</span>
        </div>
      ),
    },
    {
      id: 'aim',
      render: (sel) => (
        <div
          className={`w-14 h-14 rounded-full border-2 flex flex-col items-center justify-center ${
            sel ? 'border-[var(--ui-accent)] bg-white/15' : 'border-white/35 bg-black/45'
          }`}
        >
          <Crosshair className="w-5 h-5 text-white" />
          <span className="font-display text-[8px] font-bold tracking-[0.18em] uppercase text-white mt-0.5">Aim</span>
        </div>
      ),
    },
    {
      id: 'reload',
      render: (sel) => (
        <div
          className={`w-[54px] h-[54px] rounded-full border-2 flex flex-col items-center justify-center ${
            sel ? 'border-[var(--ui-accent)] bg-white/15' : 'border-white/35 bg-black/45'
          }`}
        >
          <RotateCw className="w-4 h-4 text-white" />
          <span className="font-display text-[8px] font-bold tracking-[0.16em] uppercase text-white mt-0.5">Reload</span>
        </div>
      ),
    },
    {
      id: 'zoom',
      render: (sel) => (
        <div
          className={`h-11 px-3 ui-cut-sm border-2 flex items-center justify-center font-mono-tabular text-xs font-bold ${
            sel ? 'border-white bg-amber-500/25 text-white' : 'border-[var(--ui-accent)]/80 bg-black/65 text-[var(--ui-accent)]'
          }`}
        >
          2.0×
        </div>
      ),
    },
    {
      id: 'utility',
      render: (sel) => (
        <div
          className={`flex items-center gap-2 p-1.5 rounded border-2 ${
            sel ? 'border-[var(--ui-accent)] bg-black/75' : 'border-white/30 bg-black/45'
          }`}
        >
          <div className="h-9 px-2.5 ui-cut-sm bg-white/10 flex items-center gap-1.5 font-display text-[10px] font-bold tracking-[0.18em] uppercase text-white">
            <MapIcon className="w-3.5 h-3.5 text-[var(--ui-accent)]" />
            Map
          </div>
          <div className="w-9 h-9 ui-cut-sm bg-white/10 flex items-center justify-center text-white">
            <Pause className="w-3.5 h-3.5" />
          </div>
        </div>
      ),
    },
  ];

  const selPos = draft[selected];

  return (
    <div className="fixed inset-0 z-[65] select-none touch-none overflow-hidden bg-black/75 backdrop-blur-sm ui-fade-in">
      {/* Alignment Grid */}
      <div
        className="absolute inset-0 pointer-events-none opacity-25"
        style={{
          backgroundImage:
            'linear-gradient(rgba(255,255,255,0.12) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.12) 1px, transparent 1px)',
          backgroundSize: '48px 48px',
        }}
      />
      <div className="absolute inset-y-0 left-1/2 w-px bg-[var(--ui-accent)]/20 pointer-events-none" />
      <div className="absolute inset-x-0 top-1/2 h-px bg-[var(--ui-accent)]/20 pointer-events-none" />

      {/* Toolbar */}
      <div
        className={`fixed left-1/2 -translate-x-1/2 z-20 ui-panel ui-cut px-3 py-2 flex flex-wrap items-center justify-center gap-2 max-w-[96vw] ${
          toolbarTop ? 'top-3' : 'bottom-3'
        }`}
      >
        <div className="px-2 text-xs text-white/90 font-display tracking-[0.16em] uppercase">
          Drag controls · <span className="text-[var(--ui-accent)]">{CONTROL_LABELS[selected]}</span>{' '}
          <span className="font-mono-tabular text-[11px] text-white/60">
            ({Math.round(selPos.x * 100)}%, {Math.round(selPos.y * 100)}%)
          </span>
        </div>
        <button
          type="button"
          onClick={() => {
            playUiSound('tab');
            setToolbarTop((t) => !t);
          }}
          className="px-2.5 py-1.5 text-[11px] font-display tracking-[0.14em] uppercase bg-white/10 hover:bg-white/20 text-white/85 cursor-pointer"
        >
          {toolbarTop ? 'Bar ↓' : 'Bar ↑'}
        </button>
        <button
          type="button"
          onClick={() => {
            playUiSound('click');
            setDraft(cloneTouchLayout(DEFAULT_TOUCH_LAYOUT));
          }}
          className="px-2.5 py-1.5 text-[11px] font-display tracking-[0.14em] uppercase bg-white/10 hover:bg-white/20 text-white/85 cursor-pointer flex items-center gap-1"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Right-Hand
        </button>
        <button
          type="button"
          onClick={() => {
            playUiSound('click');
            setDraft(cloneTouchLayout(LEFT_HANDED_TOUCH_LAYOUT));
          }}
          className="px-2.5 py-1.5 text-[11px] font-display tracking-[0.14em] uppercase bg-white/10 hover:bg-white/20 text-white/85 cursor-pointer"
        >
          Left-Hand
        </button>
        <button
          type="button"
          onClick={() => {
            playUiSound('back');
            onCancel();
          }}
          className="px-3 py-1.5 text-[11px] font-display tracking-[0.14em] uppercase bg-white/10 hover:bg-white/20 text-white/90 cursor-pointer flex items-center gap-1"
        >
          <X className="w-3.5 h-3.5" />
          Cancel
        </button>
        <button
          type="button"
          onClick={() => {
            playUiSound('confirm');
            onSave(draft);
          }}
          className="px-3.5 py-1.5 text-[11px] font-display font-bold tracking-[0.16em] uppercase bg-[var(--ui-accent)] hover:bg-[var(--ui-accent-strong)] text-[#14100a] cursor-pointer flex items-center gap-1"
        >
          <Check className="w-3.5 h-3.5" />
          Save
        </button>
      </div>

      {/* Draggable Controls */}
      {items.map((item) => {
        if (item.hidden) return null;
        const pos = draft[item.id];
        const sel = selected === item.id;
        return (
          <div
            key={item.id}
            onPointerDown={(e) => onControlPointerDown(item.id, e)}
            onPointerMove={(e) => onControlPointerMove(item.id, e)}
            onPointerUp={(e) => onControlPointerUp(item.id, e)}
            onPointerCancel={(e) => onControlPointerUp(item.id, e)}
            style={{
              left: `${pos.x * 100}%`,
              top: `${pos.y * 100}%`,
              transform: `translate(-50%, -50%) scale(${scale})`,
              opacity,
            }}
            className={`fixed cursor-grab active:cursor-grabbing touch-none ${sel ? 'z-10' : 'z-0'}`}
          >
            {item.render(sel)}
          </div>
        );
      })}
    </div>
  );
}
