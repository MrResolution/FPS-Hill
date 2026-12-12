/** Full-screen tactical map (M / View). North-up, with grid, landmarks and contacts. */
import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { HudSnapshot } from '../game/FpsEngine';
import { CONFIG, MAP_LANDMARKS } from '../game/MapGenerator';
import { HintBar } from './primitives';
import { headingDeg } from './Hud';

const GRID = 6; // A–F × 1–6

export function MapOverlay({ hud, onClose }: { hud: HudSnapshot; onClose?: () => void }): React.ReactElement {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const S = Math.round(rect.width);
    if (canvas.width !== S * dpr) {
      canvas.width = S * dpr;
      canvas.height = S * dpr;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const toPx = (w: number) => ((w + CONFIG.HALF_SIZE) / CONFIG.MAP_SIZE) * S;

    ctx.clearRect(0, 0, S, S);
    if (hud.minimapSplatCanvas) {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(hud.minimapSplatCanvas, 0, 0, S, S);
    }
    // Slight darkening for contrast with the overlays
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    ctx.fillRect(0, 0, S, S);

    // Grid
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    for (let i = 1; i < GRID; i++) {
      const p = (i / GRID) * S;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, S);
      ctx.moveTo(0, p);
      ctx.lineTo(S, p);
      ctx.stroke();
    }

    // Landmarks
    ctx.font = '600 12px "Chakra Petch", sans-serif';
    ctx.textAlign = 'center';
    for (const l of MAP_LANDMARKS) {
      const x = toPx(l.x);
      const y = toPx(l.z);
      ctx.fillStyle = 'rgba(242,179,61,0.95)';
      ctx.beginPath();
      ctx.moveTo(x, y - 5);
      ctx.lineTo(x + 5, y);
      ctx.lineTo(x, y + 5);
      ctx.lineTo(x - 5, y);
      ctx.closePath();
      ctx.fill();
      const label = l.name.toUpperCase();
      const w = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(0,0,0,0.65)';
      ctx.fillRect(x - w / 2 - 5, y + 8, w + 10, 17);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, x, y + 21);
    }

    // Pickups and contacts
    for (const b of hud.radarBlips) {
      const x = toPx(b.x);
      const y = toPx(b.z);
      if (b.type === 'enemy') {
        ctx.fillStyle = '#ef4444';
        ctx.strokeStyle = 'rgba(0,0,0,0.85)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (b.type === 'ally') {
        ctx.fillStyle = '#22d3ee';
        ctx.strokeStyle = 'rgba(0,0,0,0.85)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, y - 6);
        ctx.lineTo(x + 6, y);
        ctx.lineTo(x, y + 6);
        ctx.lineTo(x - 6, y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillStyle = b.type === 'health' ? '#34d399' : '#f2b33d';
        ctx.fillRect(x - 4.5, y - 4.5, 9, 9);
        ctx.strokeStyle = 'rgba(0,0,0,0.85)';
        ctx.strokeRect(x - 4.5, y - 4.5, 9, 9);
      }
    }

    // Player
    const px = toPx(hud.playerX);
    const py = toPx(hud.playerZ);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-hud.playerYaw);
    const cone = ctx.createRadialGradient(0, 0, 4, 0, 0, 70);
    cone.addColorStop(0, 'rgba(255,255,255,0.35)');
    cone.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = cone;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 70, -Math.PI / 2 - 0.55, -Math.PI / 2 + 0.55);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(0,0,0,0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(8, 9);
    ctx.lineTo(0, 4);
    ctx.lineTo(-8, 9);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }, [hud.playerX, hud.playerZ, hud.playerYaw, hud.radarBlips, hud.minimapSplatCanvas]);

  const col = Math.min(GRID - 1, Math.max(0, Math.floor(((hud.playerX + CONFIG.HALF_SIZE) / CONFIG.MAP_SIZE) * GRID)));
  const row = Math.min(GRID - 1, Math.max(0, Math.floor(((hud.playerZ + CONFIG.HALF_SIZE) / CONFIG.MAP_SIZE) * GRID)));
  const grid = `${String.fromCharCode(65 + col)}${row + 1}`;

  return (
    <div
      className={`fixed inset-0 z-30 ui-fade-in ${onClose ? 'pointer-events-auto' : 'pointer-events-none'}`}
      onClick={onClose}
    >
      <div className="absolute inset-0 bg-black/70 backdrop-blur-[2px]" />
      {onClose && (
        <button
          type="button"
          aria-label="Close tactical map"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          className="absolute top-4 right-4 z-10 w-10 h-10 ui-cut-sm bg-black/70 border border-white/25 text-white/90 hover:bg-white/15 active:bg-white/25 flex items-center justify-center cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>
      )}
      <div className="relative h-full flex items-center justify-center gap-8 px-6">
        <div className="relative">
          {/* Column letters / row numbers */}
          <div className="absolute -top-6 inset-x-0 flex">
            {Array.from({ length: GRID }, (_, i) => (
              <span key={i} className="flex-1 text-center font-display text-xs text-white/60">
                {String.fromCharCode(65 + i)}
              </span>
            ))}
          </div>
          <div className="absolute -left-6 inset-y-0 flex flex-col">
            {Array.from({ length: GRID }, (_, i) => (
              <span key={i} className="flex-1 flex items-center font-display text-xs text-white/60">
                {i + 1}
              </span>
            ))}
          </div>
          <div className="ui-cut p-[3px] bg-white/20">
            <canvas ref={ref} className="block ui-cut" style={{ width: 'min(78vh, 62vw)', height: 'min(78vh, 62vw)' }} />
          </div>
        </div>

        <aside className="hidden md:block w-64 ui-panel ui-cut p-5 ui-slide-in-right">
          <div className="font-display text-[11px] tracking-[0.3em] text-[var(--ui-accent)] uppercase mb-1">Tactical map</div>
          <div className="font-display text-2xl font-bold text-white tracking-wider uppercase">Mossy Hollow</div>
          <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
            <div>
              <div className="text-[11px] text-[var(--ui-dim)] uppercase tracking-wider">Grid</div>
              <div className="font-mono-tabular text-xl font-bold text-white">{grid}</div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--ui-dim)] uppercase tracking-wider">Heading</div>
              <div className="font-mono-tabular text-xl font-bold text-white">{Math.round(headingDeg(hud.playerYaw))}°</div>
            </div>
          </div>
          <div className="mt-5 space-y-2 text-sm text-white/80">
            <Legend swatch={<span className="w-3 h-3 rounded-full bg-red-500 inline-block" />} label="Hostile contact" />
            {hud.gameMode === 'COOP_WAVES' && (
              <Legend swatch={<span className="w-3 h-3 rotate-45 bg-[#22d3ee] inline-block" />} label="Ally" />
            )}
            <Legend swatch={<span className="w-3 h-3 bg-[#34d399] inline-block" />} label="Health" />
            <Legend swatch={<span className="w-3 h-3 bg-[#f2b33d] inline-block" />} label="Ammunition" />
            <Legend swatch={<span className="w-3 h-3 rotate-45 bg-[#f2b33d] inline-block" />} label="Landmark" />
            <Legend swatch={<span className="w-3 h-3 bg-[#2e2a26] border border-white/50 inline-block" />} label="Structure" />
          </div>
          <div className="mt-6">
            <HintBar hints={[{ keys: ['M'], label: 'Close' }]} />
          </div>
        </aside>
      </div>
    </div>
  );
}

function Legend({ swatch, label }: { swatch: React.ReactNode; label: string }): React.ReactElement {
  return (
    <div className="flex items-center gap-3">
      {swatch}
      <span>{label}</span>
    </div>
  );
}
