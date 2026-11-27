import React, { useEffect, useState } from 'react';
import { GameLogo } from './primitives';

const TIPS = [
  'Hostiles fight from cover and reload behind it. Push them while they are reloading.',
  'Bullets that pass close to an enemy make them seek cover. Use suppressing fire.',
  'Flankers swing wide around you. Watch the compass for red markers on your sides.',
  'Headshots deal double damage and score 150 points.',
  'Moving targets are harder to hit. Keep moving between cover.',
  'The watchtower deck blocks fire from below, but you are visible from range.',
  'Health and ammo crates respawn at their pads around the valley.',
  'Press M (or View on a controller) to open the tactical map.',
];

export function LoadingScreen({ progress, detail }: { progress: number; detail: string }): React.ReactElement {
  const [tip, setTip] = useState(() => Math.floor(Math.random() * TIPS.length));
  const [shown, setShown] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => setTip((t) => (t + 1) % TIPS.length), 5200);
    return () => window.clearInterval(id);
  }, []);

  // Ease the bar toward the real progress so it never jumps backwards or stutters
  useEffect(() => {
    let raf = 0;
    const step = () => {
      setShown((s) => (Math.abs(progress - s) < 0.002 ? progress : s + (Math.max(s, progress) - s) * 0.08));
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [progress]);

  const pct = Math.round(shown * 100);

  return (
    <div className="fixed inset-0 z-[60] ui-topo-bg ui-grain overflow-hidden ui-fade-in">
      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/40" />

      <div className="absolute top-[12vh] left-[7vw] ui-rise-in">
        <GameLogo />
      </div>

      <div className="absolute left-[7vw] right-[7vw] bottom-[9vh]">
        <div className="flex items-end justify-between mb-3">
          <div>
            <div className="font-display text-xs tracking-[0.35em] text-[var(--ui-accent)] uppercase mb-1">Area of operations</div>
            <div className="font-display text-3xl md:text-4xl font-bold tracking-[0.12em] text-white uppercase ui-text-shadow">
              Mossy Hollow Valley
            </div>
            <div className="text-sm text-[var(--ui-dim)] mt-1">Wave defense · Hold the valley against hostile squads</div>
          </div>
          <div className="text-right">
            <div className="font-mono-tabular text-3xl font-bold text-white">{pct}%</div>
            <div className="text-xs text-[var(--ui-dim)] uppercase tracking-widest font-display">{detail}</div>
          </div>
        </div>

        <div className="relative h-[3px] bg-white/10 overflow-hidden">
          <div className="absolute inset-y-0 left-0 bg-[var(--ui-accent)] transition-[width] duration-150" style={{ width: `${pct}%` }} />
          <div className="absolute inset-y-0 w-1/4 bg-gradient-to-r from-transparent via-white/40 to-transparent animate-[ui-shimmer_1.6s_linear_infinite]" />
        </div>

        <div key={tip} className="mt-6 max-w-2xl flex gap-3 ui-rise-in">
          <span className="font-display text-xs font-bold tracking-[0.3em] text-[var(--ui-accent)] pt-0.5">TIP</span>
          <p className="text-sm text-white/80 leading-relaxed">{TIPS[tip]}</p>
        </div>
      </div>
    </div>
  );
}
