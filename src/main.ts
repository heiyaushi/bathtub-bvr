import './style.css';
import {
  AI_CANCEL_HOLD_DURATION,
  RTB_CANCEL_HOLD_DURATION,
  RTB_HOLD_DURATION,
  SCORE_KILL,
  SCORE_MISSILE_INTERCEPT,
  TAKEOVER_HOLD_DURATION,
} from './core/constants';
import { clamp, wrapAngle } from './core/math';
import { syncCallsignPoolFromMods } from './core/names';
import {
  loadSavedSettings,
  sanitizeAiDisabledStrategies,
  sanitizeAiStrategyOrder,
  sanitizeAircraftType,
  saveSettings,
} from './core/settingsStorage';
import type { AircraftType, CustomMatchConfig, CustomTeamSize, Language, PlayerLoadout } from './core/types';
import { applyStaticI18n, getAircraftLabel, setLanguage, t } from './i18n';
import { InputManager } from './input/inputManager';
import {
  getActiveReplayContribution,
  getActiveWikiContribution,
  getAircraftConfigById,
  getAllAircraftEntries,
  getAllMapModules,
  isRegisteredAircraftType,
  setActiveMapId,
} from './mods/registry';
import type { ReplayController, ReplayResult, WikiController } from './mods/types';
import { AircraftMeshManager } from './render/aircraftMesh';
import { CameraController } from './render/cameraController';
import { InstancedEffectsManager } from './render/instancedEffects';
import { SceneManager } from './render/sceneManager';
import { TrailSystem } from './render/trailSystem';
import { cancelRTB, engageRTB, toggleRTBAirfield } from './sim/flightPhysics';
import { canIrs1mSeekerLockTarget } from './sim/missilePhysics';
import {
  cycleMechanicalRadarMode,
  cycleRadarTarget,
  MECH_RADAR_AZ_SLEW_RATE,
  MECH_RADAR_EL_SLEW_RATE,
  slewMechanicalRadar,
} from './sim/radar';
import { SimulationWorld } from './sim/world';
import { TacticalAudio } from './ui/audio';
import { AiOrderMenuUI } from './ui/aiOrderMenu';
import { CustomMatchMenuUI } from './ui/customMatchMenu';
import { initHalftoneButtons } from './ui/halftoneButtons';
import { HudOverlay } from './ui/hudOverlay';
import { MapOverlayUI } from './ui/mapOverlay';
import { ModManagerMenuUI } from './ui/modManagerMenu';
import { PauseMenuUI } from './ui/pauseMenu';
import { RadarDisplay } from './ui/radarDisplay';
import { RWRDisplay } from './ui/rwrDisplay';
import { ScoreboardUI } from './ui/scoreboard';
import { StatusBarsUI } from './ui/statusBars';

class MissileRushApp {
  private world: SimulationWorld;
  private sceneMgr: SceneManager;
  private aircraftMeshes: AircraftMeshManager;
  private instEffects: InstancedEffectsManager;
  private trails: TrailSystem;
  private camCtrl: CameraController;

  private hud: HudOverlay;
  private mapUi: MapOverlayUI;
  private radarUi: RadarDisplay;
  private rwrUi: RWRDisplay;
  private statusUi: StatusBarsUI;
  private scoreboardUi: ScoreboardUI;
  private pauseUi: PauseMenuUI;
  private customUi: CustomMatchMenuUI;
  private aiOrderUi: AiOrderMenuUI;
  private modManagerUi: ModManagerMenuUI;
  private wikiUi: WikiController | null = null;
  private replayUi: ReplayController | null = null;
  private audio: TacticalAudio;
  private input: InputManager;

  private appEl = document.getElementById('app')!;
  private startOverlay = document.getElementById('start-overlay')!;
  private startBtn16 = document.getElementById('btn-start')!;
  private startBtn32 = document.getElementById('btn-start-32')!;
  private startCustomBtn = document.getElementById('btn-start-custom')!;
  private startAiGuideBtn = document.getElementById('btn-start-ai-guide')!;
  private startModsBtn = document.getElementById('btn-start-mods')!;
  private startOptionsBtn = document.getElementById('btn-start-options')!;
  private langToggleBtn = document.getElementById('btn-lang-toggle')!;
  private aiGuideOverlay = document.getElementById('ai-guide-overlay')!;
  private closeAiGuideBtn = document.getElementById('btn-close-ai-guide')!;

  private started = false;
  private paused = false;
  private silentPaused = false;
  private uiHidden = false;
  private aiGuideOpen = false;
  private accumulator = 0;
  private lastFrameTime = performance.now();
  private lastRenderTime = performance.now();
  private smoothFps = 60;
  private endScreenShown = false;
  private needsIdleRender = true;
  private victoryDelayRemaining = 0;
  private spectatorGameSpeed = 1;
  private lastHoveredButton: Element | null = null;
  private victoryDelayActive = false;
  private readonly VICTORY_BANNER_DURATION = 5.0;
  private playerIrTargetId = -1;
  private loadoutSelects: HTMLSelectElement[] = [];
  private aircraftSelects: HTMLSelectElement[] = [];

  constructor() {
    this.world = new SimulationWorld();
    Object.assign(this.world.settings, loadSavedSettings());
    setLanguage(this.world.settings.language);
    const wikiContrib = getActiveWikiContribution();
    if (wikiContrib) {
      this.startAiGuideBtn.dataset.i18n = wikiContrib.startButtonLabelKey ?? 'wiki.startBtn';
      this.wikiUi = wikiContrib.mount(document.getElementById('app')!);
    }
    const replayContrib = getActiveReplayContribution();
    if (replayContrib) {
      const startCardEl = this.startOverlay.querySelector('.start-card') as HTMLElement;
      this.replayUi = replayContrib.mount({
        appEl: this.appEl,
        startCardEl,
        onEnterReplay: (prepareWorld) => this.enterReplayMode(prepareWorld),
        onSeekClearedTrails: () => this.trails.clear(),
        onPauseChanged: (isReplayPaused) => {
          if (isReplayPaused) {
            this.audio.silenceLoops();
          }
        },
        onCameraSubjectSwitched: () => {
          this.camCtrl.resetBehindAircraft();
          this.audio.playTargetSwitch();
        },
      });
    }
    applyStaticI18n();
    initHalftoneButtons();

    const glCanvas = document.getElementById('gl-canvas') as HTMLCanvasElement;
    const hudCanvas = document.getElementById('hud-canvas') as HTMLCanvasElement;
    const radarCanvas = document.getElementById('radar-canvas') as HTMLCanvasElement;
    const rwrCanvas = document.getElementById('rwr-canvas') as HTMLCanvasElement;
    const radarScaleLabel = document.getElementById('radar-scale-label')!;
    const radarModeLabel = document.getElementById('radar-mode-label')!;
    const radarMslLabel = document.getElementById('radar-msl-label')!;

    this.sceneMgr = new SceneManager(glCanvas);
    this.sceneMgr.setEcoMode(this.world.settings.ecoMode);
    this.aircraftMeshes = new AircraftMeshManager(this.sceneMgr.scene, this.world.aircraft);
    this.instEffects = new InstancedEffectsManager(this.sceneMgr.scene, this.world.samTurrets);
    this.trails = new TrailSystem(this.sceneMgr.scene);
    this.trails.setEcoMode(this.world.settings.ecoMode);
    this.camCtrl = new CameraController();

    this.hud = new HudOverlay(hudCanvas);
    this.mapUi = new MapOverlayUI();
    this.radarUi = new RadarDisplay(radarCanvas, radarScaleLabel, radarModeLabel, radarMslLabel);
    this.radarUi.setMode(this.world.settings.radarMode);
    this.radarUi.setTrackMissiles(this.world.settings.radarTrackMissiles);
    this.rwrUi = new RWRDisplay(rwrCanvas);
    this.statusUi = new StatusBarsUI();
    this.audio = new TacticalAudio();
    this.audio.setVolume(this.world.settings.audioVolume);

    this.scoreboardUi = new ScoreboardUI(
      () => this.restartMatch(),
      () => this.returnToMainMenu()
    );
    this.customUi = new CustomMatchMenuUI({
      onStartCustom: (cfg) => {
        this.customUi.setVisible(false);
        this.startMatch(cfg.blue.teamSize, cfg);
      },
      onClose: () => this.customUi.setVisible(false),
      getPlayerLoadout: () => this.world.settings.playerLoadout,
      getPlayerAircraft: () => this.world.settings.playerAircraft,
      getPlayerCallsign: () => this.world.settings.playerCallsign,
    });
    this.aiOrderUi = new AiOrderMenuUI(
      this.world.settings.aiTakeoverOrder,
      this.world.settings.aiTakeoverDisabled,
      {
        onOrderChanged: (nextOrder, nextDisabled) => {
          this.world.settings.aiTakeoverOrder = nextOrder;
          this.world.settings.aiTakeoverDisabled = nextDisabled;
          saveSettings(this.world.settings);
        },
        onClose: () => this.aiOrderUi.setVisible(false),
      }
    );
    this.modManagerUi = new ModManagerMenuUI({
      onModsChanged: () => this.handleModsChanged(),
      onClose: () => this.modManagerUi.setVisible(false),
    });
    this.pauseUi = new PauseMenuUI(this.world.settings, {
      onResume: () => this.setPaused(false),
      onRestart: () => this.restartMatch(),
      onMainMenu: () => this.returnToMainMenu(),
      onOpenAiGuide: () => this.setAiGuideOpen(true),
      onOpenAiOrder: () =>
        this.aiOrderUi.setVisible(
          true,
          this.world.settings.aiTakeoverOrder,
          this.world.settings.aiTakeoverDisabled
        ),
      onSettingsChanged: (s) => {
        if (!this.started && !this.world.spectatorMode && this.world.aircraft[0]?.isPlayer) {
          this.world.aircraft[0].callsign = s.playerCallsign;
        }
        this.sceneMgr.setEcoMode(s.ecoMode);
        this.trails.setEcoMode(s.ecoMode);
        this.audio.setVolume(s.audioVolume);
        this.radarUi.setMode(s.radarMode);
        this.radarUi.setTrackMissiles(s.radarTrackMissiles);
        saveSettings(s);
      },
      onSettingsImported: (s) => {
        this.applyLanguage(s.language);
        this.syncAircraftAndLoadoutButtons();
        this.customUi.refreshPlayerSlot();
        this.pauseUi.refreshLanguage();
      },
      onSpectatorSpeedChanged: (speed) => {
        this.spectatorGameSpeed = speed;
      },
    });

    this.input = new InputManager(glCanvas, {
      onCycleTarget: (dir) => this.handleCycleKey(dir),
      onFireTap: () => this.handleFireTap(),
      onRightClickDown: () => this.handleRightClickLock(),
      onSelectWeapon: (weapon) => this.handleSelectWeapon(weapon),
      onToggleRadarRange: () => this.radarUi.cycleRange(),
      onToggleRadarMode: () => {
        const next = this.world.settings.radarMode === 'B_SCOPE' ? 'PPI' : 'B_SCOPE';
        this.world.settings.radarMode = next;
        this.radarUi.setMode(next);
        saveSettings(this.world.settings);
        this.audio.playTargetSwitch();
      },
      onToggleRadarMissiles: () => {
        if (this.world.spectatorMode) return;
        this.world.settings.radarTrackMissiles = !this.world.settings.radarTrackMissiles;
        this.radarUi.setTrackMissiles(this.world.settings.radarTrackMissiles);
        saveSettings(this.world.settings);
        this.audio.playTargetSwitch();
      },
      onCycleMechRadarMode: () => {
        if (!this.started || this.paused || this.world.spectatorMode) return;
        const p = this.world.getPlayer();
        if (p.lifeState !== 'ALIVE' || this.world.playerAiControl || this.world.isSpectatingTeammate()) {
          return;
        }
        if (getAircraftConfigById(p.aircraftType).radar.type !== 'MECHANICAL') return;
        cycleMechanicalRadarMode(p);
        this.audio.playTargetSwitch();
      },
      onToggleMap: () => {
        if (!this.started || this.paused) return;
        this.mapUi.toggle();
        this.audio.playTargetSwitch();
      },
      onShortPressI: () => {
        if (this.world.spectatorMode) return;
        const p = this.world.getPlayer();
        if (p.lifeState !== 'ALIVE') return;
        this.world.cyclePlayerAiMode();
        this.audio.playTargetSwitch();
      },
      onTogglePause: () => {
        if (this.replayUi?.isHistoryOpen()) {
          this.replayUi.setHistoryOpen(false);
          return;
        }
        if (this.wikiUi?.isVisible()) {
          this.wikiUi.setVisible(false);
          return;
        }
        if (this.modManagerUi.isVisible()) {
          this.modManagerUi.setVisible(false);
          return;
        }
        if (this.aiOrderUi.isVisible()) {
          this.aiOrderUi.setVisible(false);
          return;
        }
        if (this.aiGuideOpen) {
          this.setAiGuideOpen(false);
          return;
        }
        if (this.customUi.isVisible()) {
          if (!this.customUi.handleEscape()) {
            this.customUi.setVisible(false);
          }
          return;
        }
        if (this.mapUi.isVisible()) {
          this.mapUi.setVisible(false);
          return;
        }
        if (this.started && !this.replayUi?.isReplaying() && this.world.winner !== null) return;
        if (this.silentPaused) {
          this.setSilentPaused(false);
          this.setPaused(true);
          return;
        }
        this.setPaused(!this.paused);
      },
      onToggleSilentPause: () => {
        if (!this.started || this.paused) return;
        if (this.replayUi?.isReplaying()) {
          this.replayUi.toggleReplayPause();
          return;
        }
        if (this.world.winner !== null) return;
        if (
          this.modManagerUi.isVisible() ||
          this.aiOrderUi.isVisible() ||
          this.aiGuideOpen ||
          this.wikiUi?.isVisible() ||
          this.replayUi?.isHistoryOpen() ||
          this.customUi.isVisible() ||
          this.mapUi.isVisible()
        ) {
          return;
        }
        this.setSilentPaused(!this.silentPaused);
      },
      onToggleHideUi: () => {
        if (!this.started) return;
        this.setUiHidden(!this.uiHidden);
      },
      onToggleControlHint: () => {
        if (!this.started || this.paused) return;
        this.statusUi.toggleControlHint();
      },
      onPointerLockLost: () => {
        if (this.started && !this.paused && this.world.winner === null) {
          this.setPaused(true);
        }
      },
      onShortPressJ: () => {
        if (this.world.spectatorMode) return;
        const p = this.world.getPlayer();
        if (p.lifeState === 'ALIVE' && (p.rtbState === 'EN_ROUTE' || p.rtbState === 'APPROACH')) {
          toggleRTBAirfield(p);
          this.audio.playTargetSwitch();
        }
      },
      onPressU: () => {
        if (this.world.spectatorMode) return;
        const p = this.world.getPlayer();
        if (p.lifeState === 'ALIVE' && this.world.returnToPlayerCamera()) {
          this.camCtrl.resetBehindAircraft();
          this.audio.playTargetSwitch();
        }
      },
      onSwitchSpectateTeam: () => {
        if (this.world.switchSpectateTeam()) {
          this.camCtrl.resetBehindAircraft();
          if (this.replayUi?.isReplaying()) {
            this.replayUi.seekReplayBy(0);
          }
          this.audio.playTargetSwitch();
        }
      },
      onReplaySeek: (deltaSec) => {
        if (this.started && !this.paused && this.replayUi?.isReplaying()) {
          this.replayUi.seekReplayBy(deltaSec);
        }
      },
      onMouseMove: (dx, dy) => {
        this.camCtrl.addMouseDelta(dx, dy, this.world.settings.mouseSensitivity);
      },
    });

    // Wire audio, camera shake, and battle recording hooks
    this.world.callbacks = {
      onMissileFired: (msl, shooter) => {
        this.replayUi?.onMissileFired(this.world, msl, shooter);
        const subj = this.world.getCameraSubject();
        if (shooter && shooter.id === subj.id) {
          this.audio.playMissileLaunch(0, false);
          this.camCtrl.addShake(0.32);
        } else {
          const dist = Math.hypot(
            msl.pos.x - subj.pos.x,
            msl.pos.y - subj.pos.y,
            msl.pos.z - subj.pos.z
          );
          if (dist < 5500) {
            this.audio.playMissileLaunch(dist, msl.kind === 'SAM');
          }
        }
      },
      onMissileEnded: (msl, pos, exploded, scale, isKill) => {
        this.replayUi?.onMissileEnded(this.world, msl, pos, exploded, scale, isKill);
      },
      onExplosion: (pos, isKill, scale) => {
        this.replayUi?.onExplosion(this.world, pos, scale ?? (isKill ? 55 : 28), isKill);
        const subj = this.world.getCameraSubject();
        const dist = Math.hypot(
          pos.x - subj.pos.x,
          pos.y - subj.pos.y,
          pos.z - subj.pos.z
        );
        this.audio.playExplosion(dist, isKill);
        if (dist < 1200) {
          this.camCtrl.addShake(isKill ? 1.5 : 0.7);
        }
      },
      onChaffDispensed: (ac) => {
        this.replayUi?.onChaffDispensed(this.world, ac);
        const subj = this.world.getCameraSubject();
        if (ac.id === subj.id) {
          this.audio.playChaff();
        }
      },
      onPlayerHit: () => {
        this.camCtrl.addShake(1.3);
      },
      onAircraftDamaged: (victim, shooterId, weaponName, airframeDmg, engineDmg, killed, pos) => {
        this.replayUi?.onAircraftDamaged(
          this.world,
          victim,
          shooterId,
          weaponName,
          airframeDmg,
          engineDmg,
          killed,
          pos
        );
      },
      onAircraftRespawn: (ac) => {
        this.replayUi?.onAircraftRespawn(this.world, ac);
      },
      onAirfieldStopped: (ac) => {
        this.replayUi?.onAirfieldStopped(this.world, ac);
      },
      onAircraftHit: (shooter, victim, weaponName, _airframeDmg, _engineDmg, points) => {
        if (shooter.team === victim.team) return;
        const subj = this.world.getCameraSubject();
        if (shooter.id === this.world.playerId || shooter.id === subj.id) {
          this.statusUi.triggerHitBanner(
            `${victim.callsign} #${victim.tailNumber}`,
            weaponName,
            points
          );
        }
      },
      onAircraftKilled: (killer, victim, weaponName) => {
        if (!killer || killer.team === victim.team) return;
        const subj = this.world.getCameraSubject();
        if (killer.id === this.world.playerId || killer.id === subj.id) {
          this.statusUi.triggerKillBanner(
            `${victim.callsign} #${victim.tailNumber}`,
            weaponName,
            SCORE_KILL,
            false
          );
          this.audio.playKillDing(false);
        }
      },
      onMissileIntercepted: (shooter, victimTeam) => {
        this.replayUi?.onMissileIntercepted(this.world, shooter, victimTeam);
        const subj = this.world.getCameraSubject();
        if (shooter.id === this.world.playerId || shooter.id === subj.id) {
          this.statusUi.triggerKillBanner(
            t('hud.enemyArm1dLong'),
            'INTERCEPT',
            SCORE_MISSILE_INTERCEPT,
            true
          );
          this.audio.playKillDing(true);
        }
      },
    };

    this.startBtn16.addEventListener('click', () => this.startMatch(16));
    this.startBtn32.addEventListener('click', () => this.startMatch(32));
    this.startCustomBtn.addEventListener('click', () => this.customUi.setVisible(true));
    this.startAiGuideBtn.addEventListener('click', () => {
      if (this.wikiUi) {
        this.wikiUi.setVisible(true);
      } else {
        this.setAiGuideOpen(true);
      }
    });
    this.startModsBtn.addEventListener('click', () => this.modManagerUi.setVisible(true));
    this.startOptionsBtn.addEventListener('click', () => this.setPaused(true));
    this.aircraftSelects = Array.from(
      document.querySelectorAll<HTMLSelectElement>('.player-aircraft-select')
    );
    this.aircraftSelects.forEach((sel) => {
      sel.addEventListener('change', () => {
        const raw = sel.value;
        if (isRegisteredAircraftType(raw)) {
          this.setPlayerAircraft(raw);
        }
      });
    });
    this.loadoutSelects = Array.from(
      document.querySelectorAll<HTMLSelectElement>('.player-loadout-select')
    );
    this.loadoutSelects.forEach((sel) => {
      sel.addEventListener('change', () => {
        const raw = sel.value;
        if (raw === '10xARM1D' || raw === '8xARM1D_2xIRS1M') {
          this.setPlayerLoadout(raw);
        }
      });
    });
    this.syncAircraftAndLoadoutButtons();
    this.langToggleBtn.addEventListener('click', () => {
      const next: Language = this.world.settings.language === 'zh' ? 'en' : 'zh';
      this.applyLanguage(next);
    });
    this.closeAiGuideBtn.addEventListener('click', () => this.setAiGuideOpen(false));
    this.aiGuideOverlay.addEventListener('click', (e) => {
      if (e.target === this.aiGuideOverlay) this.setAiGuideOpen(false);
    });

    window.addEventListener('resize', () => {
      this.sceneMgr.resize();
      this.hud.resize();
      this.needsIdleRender = true;
    });

    this.bindButtonAudio();

    // Synchronize active NPC callsigns from loaded modules (Mod 13 + optional Ext1)
    syncCallsignPoolFromMods();
    if (!this.started) {
      this.world.resetMatch();
    }

    // Expose debug handle for inspection / automated browser verification
    (window as unknown as { __MISSILE_RUSH__: MissileRushApp }).__MISSILE_RUSH__ = this;

    this.loop(performance.now());
  }

  private findEnabledButton(target: EventTarget | null): Element | null {
    if (!(target instanceof Element)) return null;
    const btn = target.closest('button, [role="button"]');
    if (!btn) return null;
    if (btn instanceof HTMLButtonElement && btn.disabled) return null;
    if (btn.getAttribute('aria-disabled') === 'true') return null;
    return btn;
  }

  private bindButtonAudio(): void {
    document.addEventListener(
      'pointerover',
      (e: PointerEvent) => {
        const btn = this.findEnabledButton(e.target);
        if (!btn) return;
        if (btn === this.lastHoveredButton) return;
        this.lastHoveredButton = btn;
        this.audio.playButtonHover();
      },
      true
    );

    document.addEventListener(
      'pointerout',
      (e: PointerEvent) => {
        if (!this.lastHoveredButton) return;
        const related = e.relatedTarget instanceof Element ? e.relatedTarget : null;
        if (!related || !this.lastHoveredButton.contains(related)) {
          this.lastHoveredButton = null;
        }
      },
      true
    );

    document.addEventListener(
      'pointerdown',
      (e: PointerEvent) => {
        if (e.button !== 0) return;
        const btn = this.findEnabledButton(e.target);
        if (!btn) return;
        this.audio.playButtonClick();
      },
      true
    );
  }

  private handleModsChanged(): void {
    syncCallsignPoolFromMods();
    this.world.settings.playerAircraft = sanitizeAircraftType(
      this.world.settings.playerAircraft,
      'FIGHTER_1'
    );
    this.world.settings.aiTakeoverOrder = sanitizeAiStrategyOrder(
      this.world.settings.aiTakeoverOrder
    );
    this.world.settings.aiTakeoverDisabled = sanitizeAiDisabledStrategies(
      this.world.settings.aiTakeoverDisabled
    );
    applyStaticI18n();
    this.syncAircraftAndLoadoutButtons();
    this.radarUi.refreshLabels();
    this.customUi.refreshLanguage();
    this.aiOrderUi.setOrder(
      this.world.settings.aiTakeoverOrder,
      this.world.settings.aiTakeoverDisabled
    );
    this.aiOrderUi.refreshLanguage();
    this.modManagerUi.refreshLanguage();
    this.wikiUi?.refreshData();
    this.replayUi?.refreshLanguage();
    this.pauseUi.refreshLanguage();
    this.statusUi.refreshLanguage();
    this.scoreboardUi.refreshLanguage();
    this.mapUi.rebuildTerrainCache();
    this.mapUi.refreshLanguage();
    this.instEffects.rebuildModdedModels(this.world.samTurrets);
    if (!this.started) {
      this.world.resetMatch();
      this.aircraftMeshes.rebuild(this.world.aircraft);
      this.needsIdleRender = true;
    }
  }

  private applyLanguage(lang: Language): void {
    this.world.settings.language = lang;
    setLanguage(lang);
    applyStaticI18n();
    this.radarUi.refreshLabels();
    this.customUi.refreshLanguage();
    this.aiOrderUi.refreshLanguage();
    this.modManagerUi.refreshLanguage();
    this.wikiUi?.refreshLanguage();
    this.replayUi?.refreshLanguage();
    this.pauseUi.refreshLanguage();
    this.statusUi.refreshLanguage();
    this.scoreboardUi.refreshLanguage();
    this.mapUi.refreshLanguage();
    this.syncAircraftAndLoadoutButtons();
    saveSettings(this.world.settings);
  }

  private setAiGuideOpen(open: boolean): void {
    this.aiGuideOpen = open;
    this.aiGuideOverlay.classList.toggle('hidden', !open);
  }

  private setUiHidden(hidden: boolean): void {
    this.uiHidden = hidden;
    this.appEl.classList.toggle('ui-hidden', hidden);
  }

  private setSilentPaused(silentPaused: boolean): void {
    if (this.silentPaused === silentPaused) return;
    this.silentPaused = silentPaused;
    this.input.setEnabled(this.started && !this.paused && !this.silentPaused);
    this.input.setCameraLookOnly(this.started && !this.paused && this.silentPaused);
    if (silentPaused) {
      this.audio.silenceLoops();
    } else if (this.started && !this.paused) {
      this.lastFrameTime = performance.now();
      this.input.requestPointerLock();
    }
  }

  private setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.silentPaused = false;
    }
    if (!paused) {
      this.aiOrderUi.setVisible(false);
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    }
    const isReplaying = Boolean(this.replayUi?.isReplaying());
    this.pauseUi.setVisible(paused, !this.started, isReplaying, this.world.spectatorMode);
    this.input.setEnabled(this.started && !paused && !this.silentPaused);
    this.input.setCameraLookOnly(false);
    if (paused) {
      this.mapUi.setVisible(false);
      this.input.releasePointerLock();
      this.audio.silenceLoops();
    } else if (this.started) {
      this.lastFrameTime = performance.now();
      if (!isReplaying) {
        this.input.requestPointerLock();
      }
    }
  }

  private applyMatchMap(mapId?: string): void {
    const maps = getAllMapModules();
    if (maps.length === 0) return;
    if (!mapId || mapId === 'RANDOM') {
      const picked = maps[Math.floor(Math.random() * maps.length)];
      setActiveMapId(picked.id);
      return;
    }
    if (!setActiveMapId(mapId)) {
      setActiveMapId(maps[0].id);
    }
  }

  private enterReplayMode(prepareWorld: (world: SimulationWorld) => void): void {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    this.audio.unlock();
    this.customUi.setVisible(false);
    this.replayUi?.setHistoryOpen(false);
    this.world.resetMatch();
    prepareWorld(this.world);
    this.sceneMgr.rebuildMap();
    this.instEffects.rebuildModdedModels(this.world.samTurrets);
    this.mapUi.rebuildTerrainCache();
    this.aircraftMeshes.rebuild(this.world.aircraft);
    this.trails.clear();
    this.camCtrl.resetBehindAircraft();
    this.endScreenShown = false;
    this.victoryDelayActive = false;
    this.victoryDelayRemaining = 0;
    this.statusUi.hideVictoryBanner();
    this.statusUi.clearKillBanner();
    this.statusUi.setControlHintExpanded(false);
    this.mapUi.setVisible(false);
    this.scoreboardUi.setVisible(false, null, this.world.aircraft, 0);
    this.spectatorGameSpeed = 1;
    this.pauseUi.setSpectatorSpeed(1);
    this.paused = false;
    this.silentPaused = false;
    this.pauseUi.setVisible(false);
    this.started = true;
    this.startOverlay.classList.add('hidden');
    // Keep cursor unlocked in replay so user can click/scrub the top progress bar & drag-orbit camera
    this.input.setPointerLockAllowed(false);
    this.input.setCameraLookOnly(false);
    this.input.setEnabled(true);
    this.lastFrameTime = performance.now();
  }

  private startMatch(teamSize: CustomTeamSize, customConfig: CustomMatchConfig | null = null): void {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    this.audio.unlock();
    this.replayUi?.stopReplay();
    this.replayUi?.setHistoryOpen(false);
    this.customUi.setVisible(false);
    this.applyMatchMap(customConfig ? customConfig.mapId : 'RANDOM');
    this.world.resetMatch(teamSize, customConfig);
    this.sceneMgr.rebuildMap();
    this.instEffects.rebuildModdedModels(this.world.samTurrets);
    this.mapUi.rebuildTerrainCache();
    this.aircraftMeshes.rebuild(this.world.aircraft);
    this.trails.clear();
    this.camCtrl.resetBehindAircraft();
    this.endScreenShown = false;
    this.victoryDelayActive = false;
    this.victoryDelayRemaining = 0;
    this.statusUi.hideVictoryBanner();
    this.statusUi.clearKillBanner();
    this.statusUi.setControlHintExpanded(false);
    this.mapUi.setVisible(false);
    this.scoreboardUi.setVisible(false, null, this.world.aircraft, 0);
    this.spectatorGameSpeed = 1;
    this.pauseUi.setSpectatorSpeed(1);
    this.paused = false;
    this.silentPaused = false;
    this.input.setPointerLockAllowed(true);
    this.input.setCameraLookOnly(false);
    this.pauseUi.setVisible(false);
    this.started = true;
    this.startOverlay.classList.add('hidden');
    this.input.setEnabled(true);
    this.input.requestPointerLock();
    this.replayUi?.onMatchStart(this.world);
    this.lastFrameTime = performance.now();
  }

  private restartMatch(): void {
    if (this.replayUi?.isReplaying()) {
      this.replayUi.restartReplay();
      this.setPaused(false);
      return;
    }
    // If restarting before battle summary is shown, finalize recording as ABORTED_RESTART ("未完重开")
    if (this.started && !this.endScreenShown && this.replayUi?.isRecording()) {
      void this.replayUi.finalizeRecording(this.world, 'ABORTED_RESTART');
    }
    if (this.world.customConfig) {
      this.startMatch(this.world.customConfig.blue.teamSize, this.world.customConfig);
    } else {
      this.startMatch(this.world.teamSize);
    }
  }

  private returnToMainMenu(): void {
    const wasReplaying = Boolean(this.replayUi?.isReplaying());
    if (wasReplaying) {
      this.replayUi?.stopReplay();
    } else if (this.started && !this.endScreenShown && this.replayUi?.isRecording()) {
      // Exiting before battle summary is shown -> save as ABORTED_EXIT ("未完退出")
      void this.replayUi.finalizeRecording(this.world, 'ABORTED_EXIT');
    }
    this.started = false;
    this.paused = false;
    this.silentPaused = false;
    this.spectatorGameSpeed = 1;
    this.pauseUi.setSpectatorSpeed(1);
    this.input.setPointerLockAllowed(true);
    this.input.setCameraLookOnly(false);
    this.setUiHidden(false);
    this.statusUi.setControlHintExpanded(false);
    this.endScreenShown = false;
    this.victoryDelayActive = false;
    this.victoryDelayRemaining = 0;
    this.statusUi.hideVictoryBanner();
    this.statusUi.clearKillBanner();
    this.pauseUi.setVisible(false);
    this.scoreboardUi.setVisible(false, null, this.world.aircraft, 0);
    this.startOverlay.classList.remove('hidden');
    this.input.releasePointerLock();
    this.input.setEnabled(false);
    this.audio.silenceLoops();
    this.needsIdleRender = true;
    syncCallsignPoolFromMods();
    if (wasReplaying) {
      this.world.resetMatch();
      this.aircraftMeshes.rebuild(this.world.aircraft);
      this.trails.clear();
    }
  }

  private handleCycleKey(dir: -1 | 1): void {
    if (this.world.spectatorMode) {
      this.world.cycleSpectate(dir);
      if (this.replayUi?.isReplaying()) {
        this.replayUi.seekReplayBy(0);
      }
      this.audio.playTargetSwitch();
      return;
    }
    const p = this.world.getPlayer();
    if (p.lifeState === 'DEAD' || this.world.isPlayerUnderAutopilot()) {
      this.world.cycleSpectate(dir);
      this.audio.playTargetSwitch();
    } else if (p.lifeState === 'ALIVE') {
      cycleRadarTarget(p, dir);
      this.audio.playTargetSwitch();
    }
  }

  private setPlayerAircraft(aircraft: AircraftType): void {
    this.world.settings.playerAircraft = aircraft;
    saveSettings(this.world.settings);
    this.syncAircraftAndLoadoutButtons();
    this.customUi.refreshPlayerSlot();
  }

  private setPlayerLoadout(loadout: PlayerLoadout): void {
    this.world.settings.playerLoadout = loadout;
    saveSettings(this.world.settings);
    this.syncAircraftAndLoadoutButtons();
    this.customUi.refreshPlayerSlot();
  }

  private syncAircraftAndLoadoutButtons(): void {
    const entries = getAllAircraftEntries();
    const curAc = sanitizeAircraftType(this.world.settings.playerAircraft, 'FIGHTER_1');
    this.world.settings.playerAircraft = curAc;
    const curLo = this.world.settings.playerLoadout;
    const cap = getAircraftConfigById(curAc).missileCapacity;
    const mixedArm = Math.max(0, cap - 2);
    const fullLabel = t('start.loadoutFullDyn', { n: cap });
    const mixedLabel = t('start.loadoutMixedDyn', { arm: mixedArm, ir: 2 });

    for (let i = 0; i < this.aircraftSelects.length; i++) {
      const sel = this.aircraftSelects[i];
      sel.innerHTML = '';
      for (let j = 0; j < entries.length; j++) {
        const entry = entries[j];
        const opt = document.createElement('option');
        opt.value = entry.id;
        opt.textContent = getAircraftLabel(entry.id);
        sel.appendChild(opt);
      }
      sel.value = curAc;
    }
    for (let i = 0; i < this.loadoutSelects.length; i++) {
      const sel = this.loadoutSelects[i];
      for (let j = 0; j < sel.options.length; j++) {
        const opt = sel.options[j];
        if (opt.value === '10xARM1D') opt.textContent = fullLabel;
        else if (opt.value === '8xARM1D_2xIRS1M') opt.textContent = mixedLabel;
      }
      sel.value = curLo;
    }
  }

  private handleSelectWeapon(weapon: 'ARM1D' | 'IRS1M' | 'TOGGLE'): void {
    if (this.world.spectatorMode) return;
    const p = this.world.getPlayer();
    if (p.lifeState !== 'ALIVE' || p.maxIrs1m <= 0) return;

    let next = p.activeWeapon;
    if (weapon === 'TOGGLE') {
      next = p.activeWeapon === 'ARM1D' ? 'IRS1M' : 'ARM1D';
    } else {
      next = weapon;
    }
    if (next === 'IRS1M' && p.irs1mLeft <= 0) return;
    if (next === 'ARM1D' && p.missilesLeft <= 0) return;
    if (next !== p.activeWeapon) {
      p.activeWeapon = next;
      this.audio.playTargetSwitch();
    }
  }

  private handleRightClickLock(): void {
    if (this.world.spectatorMode) return;
    const p = this.world.getPlayer();
    if (p.lifeState !== 'ALIVE' || this.world.isSpectatingTeammate()) return;

    const hit = this.hud.findTrackNearCenter();
    if (hit) {
      if (
        p.selectedTargetId !== hit.targetId ||
        p.selectedTargetIsMissile !== hit.isMissile
      ) {
        p.selectedTargetId = hit.targetId;
        p.selectedTargetIsMissile = hit.isMissile;
        if (p.radarMode === 'STT') {
          p.radarMode = 'TWS_AUTO';
        }
        this.audio.playTargetSwitch();
      }
    }
  }

  private computePlayerIrTarget(alpha: number): number {
    if (this.world.spectatorMode) return -1;
    const p = this.world.getPlayer();
    if (
      p.lifeState !== 'ALIVE' ||
      p.rtbState !== 'NONE' ||
      p.activeWeapon !== 'IRS1M' ||
      p.irs1mLeft <= 0 ||
      this.world.isSpectatingTeammate()
    ) {
      return -1;
    }

    // Holding RMB before launch prioritizes locking an enemy inside the center white circle reticle
    // (works even when the enemy is 3-9 notching and radar has lost lock!)
    if (this.input.rightMouseHeld) {
      return this.hud.findIrTargetNearCenter(
        this.sceneMgr.camera,
        p,
        this.world.aircraft,
        alpha,
        54
      );
    }

    // Otherwise slave to current radar-locked enemy aircraft if IR-lockable
    if (p.selectedTargetId >= 0 && !p.selectedTargetIsMissile) {
      const radarTgt = this.world.aircraft[p.selectedTargetId];
      if (radarTgt && radarTgt.team !== p.team && canIrs1mSeekerLockTarget(p, radarTgt)) {
        return radarTgt.id;
      }
    }

    // Fallback: tight center-reticle bore-sight lock if no radar target is IR-lockable
    return this.hud.findIrTargetNearCenter(
      this.sceneMgr.camera,
      p,
      this.world.aircraft,
      alpha,
      34
    );
  }

  private handleFireTap(): void {
    if (this.replayUi?.isReplaying()) {
      this.replayUi.toggleReplayPause();
      return;
    }
    if (this.world.spectatorMode) return;
    const p = this.world.getPlayer();
    if (p.lifeState !== 'ALIVE' || p.rtbState !== 'NONE') return;
    if (this.world.isSpectatingTeammate()) return;

    if (p.activeWeapon === 'IRS1M' && p.irs1mLeft > 0) {
      const irId = this.computePlayerIrTarget(1);
      this.playerIrTargetId = irId;
      if (irId >= 0) {
        this.world.fireIRS1M(p, irId);
      }
      return;
    }

    if (p.selectedTargetId >= 0) {
      this.world.fireArm1d(p, p.selectedTargetId, p.selectedTargetIsMissile);
    }
  }

  private applyPlayerInput(dt: number): void {
    if (this.world.spectatorMode) {
      this.input.jHoldTime = 0;
      this.input.iHoldTime = 0;
      this.input.spaceHoldTime = 0;
      return;
    }
    const p = this.world.getPlayer();
    const keys = this.input.keys;

    if (p.lifeState === 'ALIVE') {
      // J key RTB controls:
      // - Hold J 3s when not in RTB -> engage RTB defaulting to Forward Airfield
      // - Short press J during RTB -> toggle Forward / Rear Main Airfield (handled on keyup)
      // - Hold J 1s during RTB -> cancel RTB
      if (keys.has('KeyJ') && !this.input.jActionConsumed) {
        if (p.rtbState === 'NONE') {
          this.input.jHoldTime += dt;
          if (this.input.jHoldTime >= RTB_HOLD_DURATION) {
            engageRTB(p, 'FORWARD');
            this.input.jHoldTime = 0;
            this.input.jActionConsumed = true;
            this.audio.playTargetSwitch();
          }
        } else if (p.rtbState === 'EN_ROUTE' || p.rtbState === 'APPROACH') {
          this.input.jHoldTime += dt;
          if (this.input.jHoldTime >= RTB_CANCEL_HOLD_DURATION) {
            cancelRTB(p);
            if (!this.world.playerAiControl) {
              this.world.returnToPlayerCamera();
            }
            this.input.jHoldTime = 0;
            this.input.jActionConsumed = true;
            this.audio.playTargetSwitch();
          }
        }
      } else if (!keys.has('KeyJ')) {
        this.input.jHoldTime = 0;
      }

      // Hold I for 1s while AI takeover is active -> cancel AI control immediately!
      if (keys.has('KeyI') && !this.input.iActionConsumed && this.world.playerAiControl) {
        this.input.iHoldTime += dt;
        if (this.input.iHoldTime >= AI_CANCEL_HOLD_DURATION) {
          this.world.cancelPlayerAiMode();
          this.input.iHoldTime = 0;
          this.input.iActionConsumed = true;
          this.audio.playTargetSwitch();
        }
      } else if (!keys.has('KeyI') || !this.world.playerAiControl) {
        this.input.iHoldTime = 0;
      }

      // Flight direction controls (ignored once RTB or AI autopilot has actively engaged past 1.5s warmup)
      if (p.rtbState === 'NONE' && !this.world.isPlayerAiEngaged()) {
        const pitchSign = this.world.settings.invertPitch ? -1 : 1;

        if (this.world.settings.holdToSteer) {
          // Hold-to-steer mode (default): turns/pitches ONLY while key is held;
          // releasing keys immediately locks targetHeading/targetPitch to current attitude!
          const yawDir = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
          if (yawDir !== 0) {
            p.targetHeading = wrapAngle(p.heading + yawDir * 0.6);
          } else {
            p.targetHeading = p.heading;
          }

          const pitchDir = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
          if (pitchDir !== 0) {
            p.targetPitch = clamp(p.pitch + pitchDir * pitchSign * 0.48, -1.25, 1.25);
          } else {
            p.targetPitch = clamp(p.pitch, -1.25, 1.25);
          }
        } else {
          // Classic autopilot target mode: keys advance targetHeading / targetPitch bug
          const yawRate = 1.05;   // ~60 deg/s target heading adjustment
          const pitchRate = 0.85; // ~49 deg/s target pitch adjustment

          if (keys.has('KeyA')) {
            p.targetHeading = wrapAngle(p.targetHeading - yawRate * dt);
          }
          if (keys.has('KeyD')) {
            p.targetHeading = wrapAngle(p.targetHeading + yawRate * dt);
          }
          if (keys.has('KeyW')) {
            p.targetPitch = clamp(p.targetPitch + pitchSign * pitchRate * dt, -1.25, 1.25);
          }
          if (keys.has('KeyS')) {
            p.targetPitch = clamp(p.targetPitch - pitchSign * pitchRate * dt, -1.25, 1.25);
          }
        }
        // Optional throttle adjustment (Shift = WEP, Ctrl = cut throttle all the way to 0% engine OFF)
        if (keys.has('ShiftLeft') || keys.has('ShiftRight')) {
          p.throttle = clamp(p.throttle + 0.85 * dt, 0.0, 1.0);
        }
        if (keys.has('ControlLeft') || keys.has('ControlRight')) {
          p.throttle = clamp(p.throttle - 0.85 * dt, 0.0, 1.0);
        }

        // Manual mechanical scanning radar steering via Arrow keys (Fighter 2: 50°×10° dish)
        // Pressing any Arrow key exits TWS_AUTO / STT back into MANUAL mode.
        if (getAircraftConfigById(p.aircraftType).radar.type === 'MECHANICAL') {
          const azDir = (keys.has('ArrowRight') ? 1 : 0) - (keys.has('ArrowLeft') ? 1 : 0);
          const elDir = (keys.has('ArrowUp') ? 1 : 0) - (keys.has('ArrowDown') ? 1 : 0);
          if (azDir !== 0 || elDir !== 0) {
            if (p.radarMode !== 'MANUAL') {
              p.radarMode = 'MANUAL';
            }
            slewMechanicalRadar(
              p,
              azDir * MECH_RADAR_AZ_SLEW_RATE * dt,
              elDir * MECH_RADAR_EL_SLEW_RATE * dt
            );
          }
        }
      }
    } else if (p.lifeState === 'DEAD') {
      // Spectating mode: Hold Space to take over the spectated living teammate!
      const spec = this.world.getCameraSubject();
      if (keys.has('Space') && spec.team === 0 && spec.lifeState === 'ALIVE') {
        this.input.spaceHoldTime += dt;
        if (this.input.spaceHoldTime >= TAKEOVER_HOLD_DURATION) {
          if (this.world.takeoverTeammate(spec.id)) {
            this.input.spaceHoldTime = 0;
            this.camCtrl.resetBehindAircraft();
            this.audio.playTargetSwitch();
          }
        }
      } else {
        this.input.spaceHoldTime = 0;
      }
    }
  }

  private loop = (now: number): void => {
    requestAnimationFrame(this.loop);

    // Optional 30 FPS cap for thin laptops in Pause Menu
    const minRenderMs = this.world.settings.fpsCap === 30 ? 31.5 : 0;
    if (minRenderMs > 0 && now - this.lastRenderTime < minRenderMs) {
      return;
    }

    const rawDt = Math.min(0.1, (now - this.lastFrameTime) / 1000);
    this.lastFrameTime = now;
    this.lastRenderTime = now;

    if (rawDt > 0.001) {
      this.smoothFps = this.smoothFps * 0.92 + (1 / rawDt) * 0.08;
    }

    const isReplaying = Boolean(this.replayUi?.isReplaying());
    const isIdleScreen = !this.started || this.endScreenShown;
    const activePlay = this.started && !this.paused && !this.silentPaused && !this.endScreenShown;
    const simHz = this.world.settings.simHz === 60 ? 60 : 30;
    const simDt = 1 / simHz;
    const maxSimSteps = simHz === 60 ? 6 : 3;

    if (activePlay && isReplaying && this.replayUi) {
      const replayRes = this.replayUi.stepReplay(this.world, rawDt, {
        onMissileFired: (pos, kind, shooterId) => {
          const subj = this.world.getCameraSubject();
          if (shooterId === subj.id) {
            this.audio.playMissileLaunch(0, false);
            this.camCtrl.addShake(0.28);
          } else {
            const dist = Math.hypot(
              pos.x - subj.pos.x,
              pos.y - subj.pos.y,
              pos.z - subj.pos.z
            );
            if (dist < 5500) {
              this.audio.playMissileLaunch(dist, kind === 'SAM');
            }
          }
        },
        onExplosion: (pos, isKill) => {
          const subj = this.world.getCameraSubject();
          const dist = Math.hypot(
            pos.x - subj.pos.x,
            pos.y - subj.pos.y,
            pos.z - subj.pos.z
          );
          this.audio.playExplosion(dist, isKill);
          if (dist < 1200) {
            this.camCtrl.addShake(isKill ? 1.4 : 0.65);
          }
        },
        onChaffDispensed: (acId) => {
          const subj = this.world.getCameraSubject();
          if (acId === subj.id) {
            this.audio.playChaff();
          }
        },
      });

      if (replayRes.advanced) {
        this.trails.update(this.world.aircraft, this.world.missiles, rawDt);
        const subj = this.world.getCameraSubject();
        const hasSearch = subj.rwrContacts.some((c) => c.type === 'SEARCH');
        this.audio.updateRWR(subj.hasMissileWarning || subj.hasSamWarning, hasSearch, rawDt);
        this.audio.updateEngine(subj, true, rawDt);
        this.audio.updateNearbyMissiles(subj, this.world.missiles, true);
      }
      if (replayRes.endedNow) {
        this.audio.silenceLoops();
      }
    } else if (activePlay) {
      this.applyPlayerInput(rawDt);

      const speedMul =
        !isReplaying && this.world.spectatorMode ? this.spectatorGameSpeed : 1;
      const effDt = rawDt * speedMul;
      const maxSimStepsEff = Math.ceil(maxSimSteps * Math.max(1, speedMul));

      // Fixed physics accumulator (60 Hz or 30 Hz per user setting; capped to prevent spiral of death)
      this.accumulator += effDt;
      let steps = 0;
      while (this.accumulator >= simDt && steps < maxSimStepsEff) {
        this.world.step(simDt);
        this.replayUi?.onSimTick(this.world);
        this.accumulator -= simDt;
        steps++;
      }

      this.trails.update(this.world.aircraft, this.world.missiles, effDt);

      // Update RWR, twin-engine/afterburner, and nearby missile flyby audio for current subject
      const subj = this.world.getCameraSubject();
      const hasSearch = subj.rwrContacts.some((c) => c.type === 'SEARCH');
      this.audio.updateRWR(subj.hasMissileWarning || subj.hasSamWarning, hasSearch, rawDt);
      this.audio.updateEngine(subj, true, rawDt);
      this.audio.updateNearbyMissiles(subj, this.world.missiles, true);

      // Display 5s center victory banner after one team is eliminated, then open scoreboard
      if (this.world.winner !== null && !this.endScreenShown) {
        if (!this.victoryDelayActive) {
          this.victoryDelayActive = true;
          this.victoryDelayRemaining = this.VICTORY_BANNER_DURATION;
        } else {
          this.victoryDelayRemaining = Math.max(0, this.victoryDelayRemaining - rawDt);
        }

        const winTeam = this.world.winner;
        const winName = this.world.teamNames[winTeam];
        if (this.victoryDelayRemaining > 0) {
          this.statusUi.showVictoryBanner(winName, winTeam, this.victoryDelayRemaining);
        } else {
          this.victoryDelayActive = false;
          this.endScreenShown = true;
          this.needsIdleRender = false;
          // Stop recording only once the battle summary (scoreboard) is shown
          if (this.replayUi?.isRecording()) {
            const aliveNow = this.world.getAliveCounts();
            const result: ReplayResult =
              aliveNow.blue === 0 && aliveNow.red === 0
                ? 'DRAW'
                : winTeam === 0
                ? 'BLUE_WIN'
                : 'RED_WIN';
            void this.replayUi.finalizeRecording(this.world, result);
          }
          this.statusUi.hideVictoryBanner();
          this.input.releasePointerLock();
          this.input.setEnabled(false);
          this.audio.silenceLoops();
          this.scoreboardUi.setVisible(
            true,
            winTeam,
            this.world.aircraft,
            this.world.simTime,
            this.world.playerAiControl,
            this.world.teamNames,
            this.world.spectatorMode
          );
        }
      }
    }

    // On the main menu or once the post-match scoreboard is shown, stop background animation and rendering
    // after drawing a single static frame (and re-render only if resized or rebuilt).
    if (isIdleScreen) {
      if (!this.needsIdleRender) {
        return;
      }
      this.needsIdleRender = false;
    }

    // Frame interpolation factor between simulation ticks (replay poses are already exact for currentTimeSec)
    const alpha = isReplaying ? 1 : clamp(this.accumulator / simDt, 0, 1);
    const timeSec = now * 0.001;
    const subject = this.world.getCameraSubject();
    const player = this.world.getPlayer();
    const isSpectatorMode = this.world.spectatorMode;
    const isSpectating = !isSpectatorMode && player.lifeState === 'DEAD';
    const isAutopilotSpectating =
      !isSpectatorMode && player.lifeState === 'ALIVE' && this.world.isSpectatingTeammate();
    const isDying = !isSpectatorMode && player.lifeState === 'DYING';

    // Sync camera first so aircraft distance LOD uses this frame's exact camera position
    const replayPausedOrbit = isReplaying && Boolean(this.replayUi?.isReplayPaused());
    const camDt = activePlay || this.silentPaused ? rawDt : 0;
    this.camCtrl.update(
      this.sceneMgr.camera,
      subject,
      alpha,
      camDt,
      this.silentPaused || replayPausedOrbit
    );
    // Sync 3D visuals
    this.aircraftMeshes.sync(
      this.world.aircraft,
      alpha,
      timeSec,
      this.world.playerAiControl,
      this.sceneMgr.camera.position
    );
    this.instEffects.sync(
      this.world.missiles,
      this.world.chaffPool,
      this.world.explosions,
      alpha,
      timeSec
    );
    this.sceneMgr.render();

    // Update IRS-1M IR seeker target and render 2D Tactical HUD
    const showReticle =
      !isSpectatorMode && !isSpectating && !isAutopilotSpectating && !isDying && player.lifeState === 'ALIVE';
    this.playerIrTargetId = showReticle ? this.computePlayerIrTarget(alpha) : -1;
    this.hud.draw(
      this.sceneMgr.camera,
      subject,
      this.world.aircraft,
      this.world.missiles,
      this.world.getTeamAirfields(subject.team),
      alpha,
      isSpectatorMode,
      {
        showReticle,
        irs1mActive: showReticle && player.activeWeapon === 'IRS1M' && player.irs1mLeft > 0,
        irHoldingRmb: this.input.rightMouseHeld,
        irTargetId: this.playerIrTargetId,
      }
    );
    this.radarUi.draw(subject, this.world.aircraft, this.world.missiles, timeSec);
    this.rwrUi.draw(subject, timeSec);
    if (this.mapUi.isVisible()) {
      this.mapUi.draw(
        subject,
        player,
        this.world.aircraft,
        [...this.world.airfields, ...this.world.forwardAirfields],
        isSpectatorMode
      );
    }

    const alive = this.world.getAliveCounts();
    this.statusUi.update({
      subject,
      ownAircraft: player,
      isSpectating,
      isSpectatorMode,
      isReplayMode: isReplaying,
      isAutopilotSpectating,
      isDying,
      playerAiControl: this.world.playerAiControl,
      playerAiWarmup: this.world.playerAiWarmupTimer,
      blueAlive: alive.blue,
      redAlive: alive.red,
      teamNames: this.world.teamNames,
      simTime: this.world.simTime,
      jHoldTime: this.input.jHoldTime,
      iHoldTime: this.input.iHoldTime,
      spaceHoldTime: this.input.spaceHoldTime,
      killFeed: this.world.killFeed,
      fps: this.smoothFps,
      simMs: this.world.lastStepMs,
    });

    // Hold-Tab scoreboard during active play
    if (this.world.winner === null) {
      this.scoreboardUi.setVisible(
        activePlay && this.input.tabHeld,
        null,
        this.world.aircraft,
        this.world.simTime,
        this.world.playerAiControl,
        this.world.teamNames,
        this.world.spectatorMode
      );
    }
  };
}

new MissileRushApp();
