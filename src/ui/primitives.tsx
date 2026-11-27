/** Small shared UI building blocks for menus and the HUD. */
import React from 'react';
import { playUiSound, type UiSoundType } from './uiAudio';

export function GameLogo({ size = 'lg' }: { size?: 'lg' | 'md' }): React.ReactElement {
  const big = size === 'lg';
  return (
    <div className="flex items-center gap-4 select-none">
      <svg viewBox="0 0 48 48" className={big ? 'w-16 h-16' : 'w-10 h-10'} aria-hidden>
        <defs>
          <linearGradient id="logoG" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#ffd56b" />
            <stop offset="1" stopColor="#e08a1e" />
          </linearGradient>
        </defs>
        <path d="M24 2 L44 12 V30 C44 38 34 44 24 46 C14 44 4 38 4 30 V12 Z" fill="none" stroke="url(#logoG)" strokeWidth="2.5" />
        <circle cx="24" cy="25" r="8" fill="none" stroke="#f2b33d" strokeWidth="2" />
        <path d="M24 12 V19 M24 31 V38 M11 25 H18 M30 25 H37" stroke="#f2b33d" strokeWidth="2" strokeLinecap="square" />
        <circle cx="24" cy="25" r="1.8" fill="#ffd56b" />
      </svg>
      <div className="leading-none">
        <div
          className={`font-display font-bold tracking-[0.18em] text-white ui-text-shadow ${big ? 'text-5xl md:text-6xl' : 'text-3xl'}`}
        >
          SECTOR<span className="text-[var(--ui-accent)]">·</span>60
        </div>
        <div className={`font-display tracking-[0.42em] text-[var(--ui-accent)] ${big ? 'text-sm mt-2' : 'text-[11px] mt-1'}`}>
          OPERATION MOSSY HOLLOW
        </div>
      </div>
    </div>
  );
}

export function MenuItem({
  label,
  sub,
  onClick,
  danger,
  autoFocus,
  disabled,
  sound = 'click',
}: {
  label: string;
  sub?: string;
  onClick: () => void;
  danger?: boolean;
  autoFocus?: boolean;
  disabled?: boolean;
  sound?: UiSoundType;
}): React.ReactElement {
  return (
    <button
      data-nav
      autoFocus={autoFocus}
      disabled={disabled}
      onMouseEnter={() => {
        if (!disabled) playUiSound('hover');
      }}
      onClick={() => {
        playUiSound(sound);
        onClick();
      }}
      className={`ui-menu-item group w-full text-left pl-5 pr-4 py-2.5 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-default
        hover:bg-white/[0.06] focus-visible:bg-white/[0.08] focus:bg-white/[0.08]`}
    >
      <div
        className={`font-display text-xl md:text-2xl font-semibold tracking-[0.14em] uppercase transition-colors ui-text-shadow ${
          danger ? 'text-red-300 group-hover:text-red-200' : 'text-white/85 group-hover:text-white group-focus:text-white'
        }`}
      >
        {label}
      </div>
      {sub && <div className="text-xs text-[var(--ui-dim)] tracking-wide mt-0.5">{sub}</div>}
    </button>
  );
}

export function PrimaryButton({
  children,
  onClick,
  autoFocus,
  disabled,
  wide,
  sound = 'confirm',
}: {
  children: React.ReactNode;
  onClick: () => void;
  autoFocus?: boolean;
  disabled?: boolean;
  wide?: boolean;
  sound?: UiSoundType;
}): React.ReactElement {
  return (
    <button
      data-nav
      autoFocus={autoFocus}
      disabled={disabled}
      onMouseEnter={() => {
        if (!disabled) playUiSound('hover');
      }}
      onClick={() => {
        playUiSound(sound);
        onClick();
      }}
      className={`ui-cut relative overflow-hidden px-7 py-3 bg-[var(--ui-accent)] text-[#14100a] font-display font-bold text-sm tracking-[0.2em] uppercase
        hover:bg-[var(--ui-accent-strong)] focus:bg-[var(--ui-accent-strong)] focus:ring-2 focus:ring-white/70 transition-colors cursor-pointer
        disabled:opacity-40 disabled:cursor-default ${wide ? 'w-full' : ''}`}
    >
      {children}
    </button>
  );
}

export function SecondaryButton({
  children,
  onClick,
  autoFocus,
  wide,
  sound = 'click',
}: {
  children: React.ReactNode;
  onClick: () => void;
  autoFocus?: boolean;
  wide?: boolean;
  sound?: UiSoundType;
}): React.ReactElement {
  return (
    <button
      data-nav
      autoFocus={autoFocus}
      onMouseEnter={() => playUiSound('hover')}
      onClick={() => {
        playUiSound(sound);
        onClick();
      }}
      className={`ui-cut px-6 py-3 bg-white/[0.06] border border-white/15 text-white/85 font-display font-semibold text-sm tracking-[0.18em] uppercase
        hover:bg-white/[0.12] hover:text-white focus:bg-white/[0.14] focus:text-white transition-colors cursor-pointer ${wide ? 'w-full' : ''}`}
    >
      {children}
    </button>
  );
}

export function KeyCap({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <span className="inline-flex items-center justify-center min-w-[1.6rem] h-6 px-1.5 rounded-[3px] bg-white/10 border border-white/25 border-b-2 text-[11px] font-mono-tabular font-bold text-white/90">
      {children}
    </span>
  );
}

export function SectionLabel({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div className="flex items-center gap-3 mb-3">
      <span className="font-display text-xs font-semibold tracking-[0.3em] text-[var(--ui-accent)] uppercase">{children}</span>
      <span className="flex-1 h-px bg-white/10" />
    </div>
  );
}

export function SettingRow({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }): React.ReactElement {
  return (
    <div className="flex items-center justify-between gap-6 py-3 border-b border-white/[0.06]">
      <div className="min-w-0">
        <div className="text-sm font-semibold text-white/90">{label}</div>
        {hint && <div className="text-xs text-[var(--ui-dim)] mt-0.5">{hint}</div>}
      </div>
      <div className="shrink-0 w-[min(46%,300px)] flex justify-end">{children}</div>
    </div>
  );
}

export function Slider({
  value,
  min,
  max,
  step,
  onChange,
  format,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
}): React.ReactElement {
  const fill = ((value - min) / (max - min)) * 100;
  return (
    <div className="flex items-center gap-3 w-full">
      <input
        data-nav
        type="range"
        className="ui-range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ ['--fill' as string]: `${fill}%` }}
        onMouseEnter={() => playUiSound('hover')}
        onChange={(e) => {
          playUiSound('slider');
          onChange(Number(e.target.value));
        }}
      />
      <span className="w-12 text-right font-mono-tabular text-sm text-white/90">{format ? format(value) : value}</span>
    </div>
  );
}

export function Toggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }): React.ReactElement {
  return (
    <button
      data-nav
      role="switch"
      aria-checked={value}
      onMouseEnter={() => playUiSound('hover')}
      onClick={() => {
        playUiSound(!value ? 'toggleOn' : 'toggleOff');
        onChange(!value);
      }}
      className={`relative w-24 h-8 ui-cut-sm font-display text-xs font-bold tracking-[0.2em] transition-colors cursor-pointer focus:ring-1 focus:ring-white/60 ${
        value ? 'bg-[var(--ui-accent)] text-[#14100a]' : 'bg-white/[0.07] text-white/60 border border-white/15'
      }`}
    >
      {value ? 'ON' : 'OFF'}
    </button>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}): React.ReactElement {
  return (
    <div className="flex w-full">
      {options.map((o) => (
        <button
          data-nav
          key={o.value}
          onMouseEnter={() => playUiSound('hover')}
          onClick={() => {
            if (o.value !== value) playUiSound('tab');
            onChange(o.value);
          }}
          className={`flex-1 py-2 text-[11px] font-display font-bold tracking-[0.16em] uppercase border transition-colors cursor-pointer -ml-px first:ml-0 focus:z-10 focus:ring-1 focus:ring-white/60 ${
            value === o.value
              ? 'bg-[var(--ui-accent)] text-[#14100a] border-[var(--ui-accent)]'
              : 'bg-white/[0.05] text-white/70 border-white/15 hover:bg-white/[0.1]'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Footer of input hints, e.g. [Esc] Back  [Enter] Select */
export function HintBar({ hints }: { hints: { keys: string[]; label: string }[] }): React.ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-white/70">
      {hints.map((h) => (
        <span key={h.label} className="flex items-center gap-1.5">
          {h.keys.map((k) => (
            <KeyCap key={k}>{k}</KeyCap>
          ))}
          <span className="ml-1 tracking-wide uppercase font-display">{h.label}</span>
        </span>
      ))}
    </div>
  );
}
