import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FpsGameEngine, HudSnapshot } from './game/FpsEngine';
import { LoadingScreen } from './ui/LoadingScreen';
import { TitleScreen } from './ui/TitleScreen';
import { PauseMenu } from './ui/PauseMenu';
import { DeathScreen } from './ui/DeathScreen';
import { SettingsMenu, type SettingsTab } from './ui/SettingsMenu';
import { Hud } from './ui/Hud';
import { TouchHud } from './ui/TouchHud';
import { TouchLayoutEditor } from './ui/TouchLayoutEditor';
import { MapOverlay } from './ui/MapOverlay';
import { loadRecord, loadSettings, saveRecord, saveSettings, type GameSettings, type PersonalRecord, type TouchHudLayout } from './ui/settings';
import { enterFullscreen, isTouchDevice } from './ui/fullscreen';
import { playUiSound, setUiAudioHandler } from './ui/uiAudio';

const INITIAL_HUD: HudSnapshot = {
  state: 'START',
  isLoading: true,
  loadProgress: 0,
  loadDetail: 'Preparing',
  quality: 'HIGH',
  fps: 60,
  playerX: 0,
  playerY: 0,
  playerZ: 0,
  playerYaw: 0,
  inWater: false,
  isSprinting: false,
  minimapSplatCanvas: null,
  deaths: 0,
  spawnProtection: 0,
  killFeed: [],
  lastAttackerRole: null,
  hp: 100,
  maxHp: 100,
  magAmmo: 30,
  maxMagAmmo: 30,
  reserveAmmo: 90,
  isReloading: false,
  reloadProgress: 0,
  adsBlend: 0,
  scopeZoom: 2.0,
  reticleOffsetX: 0,
  reticleOffsetY: 0,
  wave: 1,
  enemiesRemaining: 0,
  waveBannerText: null,
  score: 0,
  kills: 0,
  headshots: 0,
  crosshairSpread: 8,
  hitMarkerTimer: 0,
  hitMarkerHeadshot: false,
  damageFlash: 0,
  damageAngle: null,
  isMuted: false,
  gamepadConnected: false,
  gamepadName: null,
  gamepadLayout: null,
  touchActive: false,
  floatingDamages: [],
  radarBlips: [],
};

export default function App(): React.ReactElement {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<FpsGameEngine | null>(null);

  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [settings, setSettings] = useState<GameSettings>(() => loadSettings());
  const [record, setRecord] = useState<PersonalRecord>(() => loadRecord());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [touchEditorOpen, setTouchEditorOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('gameplay');
  const [mapOpen, setMapOpen] = useState(false);
  const [isNewBest, setIsNewBest] = useState(false);

  // ---- Engine lifecycle ----
  useEffect(() => {
    const mount = canvasMountRef.current;
    if (!mount) return;
    const engine = new FpsGameEngine(mount, (snapshot) => setHud(snapshot));
    engineRef.current = engine;
    engine.applySettings(loadSettings());
    setUiAudioHandler((type) => engine.audio.playUiSound(type));
    // Dev only: expose the engine for console profiling (stripped from production builds)
    if (import.meta.env.DEV) (window as unknown as { __engine: FpsGameEngine }).__engine = engine;
    return () => {
      setUiAudioHandler(null);
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // ---- Settings: apply live and persist ----
  const updateSettings = useCallback((s: GameSettings) => {
    setSettings(s);
    saveSettings(s);
    engineRef.current?.applySettings(s);
  }, []);

  // Menus pause gameplay input
  useEffect(() => {
    engineRef.current?.setModalActive(settingsOpen || touchEditorOpen);
  }, [settingsOpen, touchEditorOpen]);

  // ---- Personal record (best wave/score, lifetime kills) ----
  const lastKills = useRef(0);
  useEffect(() => {
    if (hud.kills > lastKills.current) {
      const add = hud.kills - lastKills.current;
      setRecord((r) => {
        const next = { ...r, totalKills: r.totalKills + add };
        saveRecord(next);
        return next;
      });
    }
    lastKills.current = hud.kills;
  }, [hud.kills]);

  const prevState = useRef(hud.state);
  useEffect(() => {
    if (hud.state === 'GAMEOVER' && prevState.current !== 'GAMEOVER') {
      setRecord((r) => {
        const best = hud.score > r.bestScore || hud.wave > r.bestWave;
        setIsNewBest(best && hud.score > 0);
        const next = { ...r, bestScore: Math.max(r.bestScore, hud.score), bestWave: Math.max(r.bestWave, hud.wave) };
        saveRecord(next);
        return next;
      });
    }
    if (hud.state !== 'PLAYING') setMapOpen(false);
    prevState.current = hud.state;
  }, [hud.state, hud.score, hud.wave]);

  // ---- Tactical map: M key, or View/Back on a controller ----
  useEffect(() => {
    if (hud.state !== 'PLAYING' || settingsOpen) return;
    const toggleMap = () => {
      setMapOpen((m) => {
        playUiSound(m ? 'back' : 'tab');
        return !m;
      });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'KeyM' && !e.repeat && !settingsOpen) toggleMap();
    };
    window.addEventListener('keydown', onKey);
    let raf = 0;
    const initTelemetry = engineRef.current?.getGamepadTelemetry();
    let prevBack = Boolean(initTelemetry?.connected && initTelemetry.buttons.back);
    const poll = () => {
      const t = engineRef.current?.getGamepadTelemetry();
      const back = Boolean(t?.connected && t.buttons.back);
      if (back && !prevBack) toggleMap();
      prevBack = back;
      raf = requestAnimationFrame(poll);
    };
    raf = requestAnimationFrame(poll);
    return () => {
      window.removeEventListener('keydown', onKey);
      cancelAnimationFrame(raf);
    };
  }, [hud.state, settingsOpen]);

  const closeSettings = useCallback(() => {
    playUiSound('back');
    setSettingsOpen(false);
  }, []);

  // ---- Esc closes settings ----
  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeSettings();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [settingsOpen, closeSettings]);

  const openSettings = (tab: SettingsTab = 'gameplay') => {
    if (document.pointerLockElement) document.exitPointerLock();
    setSettingsTab(tab);
    setSettingsOpen(true);
  };

  const e = engineRef;
  const loading = hud.isLoading;
  const showTitle = !loading && hud.state === 'START' && !settingsOpen;
  const showPause = !loading && hud.state === 'PAUSED' && !settingsOpen;
  const showDeath = !loading && hud.state === 'GAMEOVER' && !settingsOpen;

  return (
    <div className="relative w-screen h-dvh overflow-hidden bg-black select-none">
      <div ref={canvasMountRef} className="fixed inset-0 w-full h-full z-0" />

      {!loading && hud.state === 'PLAYING' && (
        <Hud
          hud={hud}
          showMinimap={settings.showMinimap && !mapOpen}
          showDamageNumbers={settings.showDamageNumbers}
          showFps={settings.showFps}
        />
      )}
      {!loading && hud.state === 'PLAYING' && hud.touchActive && !mapOpen && !settingsOpen && !touchEditorOpen && (
        <TouchHud
          engine={e}
          hud={hud}
          settings={settings}
          onPause={() => e.current?.pauseGame()}
          onToggleMap={() => setMapOpen((m) => !m)}
        />
      )}
      {!loading && mapOpen && hud.state === 'PLAYING' && (
        <MapOverlay
          hud={hud}
          onClose={() => {
            playUiSound('back');
            setMapOpen(false);
          }}
        />
      )}

      {showTitle && (
        <TitleScreen
          engine={e}
          enabled={showTitle}
          record={record}
          gamepadName={hud.gamepadConnected ? hud.gamepadName : null}
          onPlay={() => {
            if (isTouchDevice()) void enterFullscreen();
            e.current?.startGame();
          }}
          onSettings={() => openSettings('gameplay')}
          onControls={() => openSettings('controls')}
        />
      )}

      {showPause && (
        <PauseMenu
          engine={e}
          enabled={showPause}
          hud={hud}
          onResume={() => e.current?.resumeGame()}
          onSettings={() => openSettings('gameplay')}
          onRestart={() => e.current?.restartGame()}
          onQuit={() => e.current?.quitToMenu()}
        />
      )}

      {showDeath && (
        <DeathScreen
          engine={e}
          enabled={showDeath}
          hud={hud}
          isNewBest={isNewBest}
          onRespawn={() => e.current?.respawnPlayer()}
          onRestart={() => e.current?.restartGame()}
          onQuit={() => e.current?.quitToMenu()}
        />
      )}

      {settingsOpen && !touchEditorOpen && !loading && (
        <SettingsMenu
          engine={e}
          enabled={settingsOpen && !touchEditorOpen}
          tab={settingsTab}
          onTab={setSettingsTab}
          settings={settings}
          onChange={updateSettings}
          activeQuality={hud.quality}
          gamepadName={hud.gamepadConnected ? hud.gamepadName : null}
          gamepadLayout={hud.gamepadConnected ? hud.gamepadLayout : null}
          onEditTouchLayout={() => setTouchEditorOpen(true)}
          onClose={closeSettings}
        />
      )}

      {touchEditorOpen && !loading && (
        <TouchLayoutEditor
          layout={settings.touchLayout}
          scale={settings.touchScale}
          opacity={settings.touchOpacity}
          showLeftFire={settings.touchShowLeftFire}
          onSave={(nextLayout: TouchHudLayout) => {
            updateSettings({ ...settings, touchLayout: nextLayout });
            setTouchEditorOpen(false);
          }}
          onCancel={() => setTouchEditorOpen(false)}
        />
      )}

      {loading && <LoadingScreen progress={hud.loadProgress} detail={hud.loadDetail} />}
    </div>
  );
}
