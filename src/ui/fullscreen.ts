/**
 * Cross-browser fullscreen & mobile orientation helpers for phones, tablets, and desktop.
 * Supports standard Fullscreen API plus webkit/moz/ms prefixes, and detects PWA/iOS standalone mode.
 */
import { useCallback, useEffect, useState } from 'react';

type PrefixedDoc = Document & {
  webkitFullscreenElement?: Element | null;
  mozFullScreenElement?: Element | null;
  msFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  mozFullScreenEnabled?: boolean;
  msFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
  mozCancelFullScreen?: () => Promise<void> | void;
  msExitFullscreen?: () => Promise<void> | void;
};

type PrefixedEl = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
  mozRequestFullScreen?: () => Promise<void> | void;
  msRequestFullscreen?: () => Promise<void> | void;
};

type PrefixedNav = Navigator & { standalone?: boolean };

export function isStandaloneDisplay(): boolean {
  if (typeof window === 'undefined') return false;
  const mq =
    window.matchMedia?.('(display-mode: fullscreen)').matches ||
    window.matchMedia?.('(display-mode: standalone)').matches;
  return Boolean(mq || (navigator as PrefixedNav).standalone);
}

export function isFullscreenSupported(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as PrefixedDoc;
  const el = document.documentElement as PrefixedEl;
  const enabled =
    doc.fullscreenEnabled ??
    doc.webkitFullscreenEnabled ??
    doc.mozFullScreenEnabled ??
    doc.msFullscreenEnabled;
  if (enabled === false) return false;
  return Boolean(
    el.requestFullscreen ||
      el.webkitRequestFullscreen ||
      el.mozRequestFullScreen ||
      el.msRequestFullscreen
  );
}

export function isFullscreenActive(): boolean {
  if (typeof document === 'undefined') return false;
  if (isStandaloneDisplay()) return true;
  const doc = document as PrefixedDoc;
  return Boolean(
    doc.fullscreenElement ||
      doc.webkitFullscreenElement ||
      doc.mozFullScreenElement ||
      doc.msFullscreenElement
  );
}

export function isTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const points = typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0;
  return coarse || points > 0;
}

export function isIosSafariWithoutFullscreen(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos = /iPhone|iPod/i.test(ua);
  return isIos && !isFullscreenSupported() && !isStandaloneDisplay();
}

export async function enterFullscreen(): Promise<boolean> {
  if (typeof document === 'undefined') return false;
  if (isFullscreenActive()) return true;
  const el = document.documentElement as PrefixedEl;
  const req =
    el.requestFullscreen ||
    el.webkitRequestFullscreen ||
    el.mozRequestFullScreen ||
    el.msRequestFullscreen;
  if (!req) return false;

  try {
    await Promise.resolve(req.call(el));
    if (isTouchDevice()) {
      const orientation = screen.orientation as ScreenOrientation & {
        lock?: (o: string) => Promise<void>;
      };
      if (orientation && typeof orientation.lock === 'function') {
        orientation.lock('landscape').catch(() => {});
      }
    }
    return true;
  } catch {
    return false;
  }
}

export async function exitFullscreen(): Promise<boolean> {
  if (typeof document === 'undefined') return false;
  if (isStandaloneDisplay()) return false;
  const doc = document as PrefixedDoc;
  if (
    !doc.fullscreenElement &&
    !doc.webkitFullscreenElement &&
    !doc.mozFullScreenElement &&
    !doc.msFullscreenElement
  ) {
    return true;
  }
  const exit =
    doc.exitFullscreen ||
    doc.webkitExitFullscreen ||
    doc.mozCancelFullScreen ||
    doc.msExitFullscreen;
  if (!exit) return false;

  try {
    await Promise.resolve(exit.call(doc));
    if (screen.orientation && typeof screen.orientation.unlock === 'function') {
      try {
        screen.orientation.unlock();
      } catch {
        // ignore
      }
    }
    return true;
  } catch {
    return false;
  }
}

export async function toggleFullscreen(): Promise<boolean> {
  if (isFullscreenActive()) {
    await exitFullscreen();
    return false;
  }
  return enterFullscreen();
}

export function useFullscreen(): {
  isFullscreen: boolean;
  isSupported: boolean;
  isStandalone: boolean;
  isTouch: boolean;
  needsIosHomeScreenHint: boolean;
  toggle: () => void;
} {
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => isFullscreenActive());
  const isSupported = isFullscreenSupported();
  const isStandalone = isStandaloneDisplay();
  const isTouch = isTouchDevice();
  const needsIosHomeScreenHint = isIosSafariWithoutFullscreen();

  useEffect(() => {
    const sync = () => setIsFullscreen(isFullscreenActive());
    const events = [
      'fullscreenchange',
      'webkitfullscreenchange',
      'mozfullscreenchange',
      'MSFullscreenChange',
      'resize',
    ];
    events.forEach((ev) => document.addEventListener(ev, sync));
    window.addEventListener('resize', sync);
    return () => {
      events.forEach((ev) => document.removeEventListener(ev, sync));
      window.removeEventListener('resize', sync);
    };
  }, []);

  const toggle = useCallback(() => {
    void toggleFullscreen();
  }, []);

  return {
    isFullscreen,
    isSupported,
    isStandalone,
    isTouch,
    needsIosHomeScreenHint,
    toggle,
  };
}
