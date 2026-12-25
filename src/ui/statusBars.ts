import {
  AI_CANCEL_HOLD_DURATION,
  ENGINE_OFF_THRESHOLD,
  ENGINE_WEP_THRESHOLD,
  JET_MISSILE_CAPACITY,
  RTB_CANCEL_HOLD_DURATION,
  RTB_HOLD_DURATION,
  TAKEOVER_HOLD_DURATION,
} from '../core/constants';
import { RAD2DEG } from '../core/math';
import { getStrategyLabel, t } from '../i18n';
import type { Aircraft, KillFeedEntry } from '../core/types';

function formatWeaponName(weapon: string): string {
  if (weapon === 'ARM-1D') return t('weapons.arm1d');
  if (weapon === 'IRS-1M') return t('weapons.irs1m');
  return weapon;
}

export class StatusBarsUI {
  private blueTeamLabelEl = document.getElementById('blue-team-label')!;
  private redTeamLabelEl = document.getElementById('red-team-label')!;
  private blueAliveEl = document.getElementById('blue-alive')!;
  private redAliveEl = document.getElementById('red-alive')!;
  private timerEl = document.getElementById('match-timer')!;
  private phaseEl = document.getElementById('match-phase')!;

  private panelHeaderEl = document.querySelector('#top-left-panel .panel-header') as HTMLElement;
  private callsignEl = document.getElementById('player-callsign')!;
  private tailEl = document.getElementById('player-tail')!;
  private weaponRowArm1dEl = document.getElementById('weapon-row-arm1d')!;
  private missileCountEl = document.getElementById('missile-count')!;
  private missilePipsEl = document.getElementById('missile-pips')!;
  private weaponRowIrs1mEl = document.getElementById('weapon-row-irs1m')!;
  private irs1mCountEl = document.getElementById('irs1m-count')!;
  private irs1mPipsEl = document.getElementById('irs1m-pips')!;
  private machEl = document.getElementById('tel-mach')!;
  private iasEl = document.getElementById('tel-ias')!;
  private altEl = document.getElementById('tel-alt')!;
  private gEl = document.getElementById('tel-g')!;
  private hdgEl = document.getElementById('tel-hdg')!;
  private thrEl = document.getElementById('tel-thr')!;

  private hpAfEl = document.getElementById('hp-airframe')!;
  private hpAfTxtEl = document.getElementById('hp-airframe-txt')!;
  private hpEngEl = document.getElementById('hp-engine')!;
  private hpEngTxtEl = document.getElementById('hp-engine-txt')!;

  private chaffCountEl = document.getElementById('chaff-count')!;
  private chaffBadgeEl = document.getElementById('chaff-badge')!;

  private killBannerEl = document.getElementById('kill-banner')!;
  private killTitleEl = document.getElementById('kill-banner-title')!;
  private killSubEl = document.getElementById('kill-banner-sub')!;
  private warningEl = document.getElementById('warning-banner')!;
  private holdBoxEl = document.getElementById('hold-progress-box')!;
  private holdLabelEl = document.getElementById('hold-progress-label')!;
  private holdFillEl = document.getElementById('hold-progress-fill')!;
  private rtbBoxEl = document.getElementById('rtb-status-box')!;
  private specBannerEl = document.getElementById('spectator-banner')!;
  private specTitleEl = document.getElementById('spectator-title')!;
  private specSubEl = document.getElementById('spectator-sub')!;
  private victoryBannerEl = document.getElementById('victory-banner')!;
  private victoryTitleEl = document.getElementById('victory-banner-title')!;
  private victorySubEl = document.getElementById('victory-banner-sub')!;

  private perfEl = document.getElementById('perf-readout')!;
  private killfeedEl = document.getElementById('killfeed')!;
  private controlHintEl = document.getElementById('control-hint')!;

  private pipElems: HTMLDivElement[] = [];
  private irs1mPipElems: HTMLDivElement[] = [];
  private lastKillfeedHash = '';
  private lastSpectatorHint: 'NORMAL' | 'SPECTATOR' | 'REPLAY' | null = null;
  private lastHintExpanded: boolean | null = null;
  private controlHintExpanded = false;
  private controlHintInnerEl: HTMLSpanElement;
  private killBannerExpiresAt = 0;
  private killBannerMode: 'NONE' | 'KILL' | 'INTERCEPT' | 'HIT' = 'NONE';
  private killStreakCount = 0;

  constructor() {
    this.missilePipsEl.innerHTML = '';
    for (let i = 0; i < JET_MISSILE_CAPACITY; i++) {
      const pip = document.createElement('div');
      pip.className = 'missile-pip';
      this.missilePipsEl.appendChild(pip);
      this.pipElems.push(pip);
    }
    this.irs1mPipsEl.innerHTML = '';
    for (let i = 0; i < 2; i++) {
      const pip = document.createElement('div');
      pip.className = 'missile-pip irs1m-pip';
      this.irs1mPipsEl.appendChild(pip);
      this.irs1mPipElems.push(pip);
    }
    this.controlHintEl.removeAttribute('data-i18n');
    this.controlHintInnerEl = document.createElement('span');
    this.controlHintInnerEl.className = 'control-hint-inner';
    this.controlHintEl.textContent = '';
    this.controlHintEl.appendChild(this.controlHintInnerEl);
    this.applyControlHintState('NORMAL');
  }

  public setControlHintExpanded(expanded: boolean): void {
    this.controlHintExpanded = expanded;
    this.lastHintExpanded = null;
    this.applyControlHintState(this.lastSpectatorHint ?? 'NORMAL');
  }

  public toggleControlHint(): boolean {
    this.setControlHintExpanded(!this.controlHintExpanded);
    return this.controlHintExpanded;
  }

  private applyControlHintState(mode: 'NORMAL' | 'SPECTATOR' | 'REPLAY'): void {
    if (this.controlHintInnerEl.parentElement !== this.controlHintEl) {
      this.controlHintEl.textContent = '';
      this.controlHintEl.appendChild(this.controlHintInnerEl);
    }
    this.controlHintEl.classList.toggle('expanded', this.controlHintExpanded);
    this.controlHintEl.classList.toggle('collapsed', !this.controlHintExpanded);
    this.controlHintInnerEl.textContent = this.controlHintExpanded
      ? mode === 'REPLAY'
        ? t('replay.controlHint')
        : mode === 'SPECTATOR'
        ? t('hud.spectatorHint')
        : t('hud.controlHint')
      : t('hud.controlHintCollapsed');
  }

  public refreshLanguage(): void {
    const prevMode = this.lastSpectatorHint ?? 'NORMAL';
    this.lastSpectatorHint = null;
    this.lastHintExpanded = null;
    this.lastKillfeedHash = '';
    this.applyControlHintState(prevMode);
  }

  public triggerHitBanner(
    victimLabel: string,
    weapon: string,
    points = 0
  ): void {
    const now = performance.now();
    // Do not overwrite an active kill or intercept banner with a lower-priority hit banner
    if (
      now < this.killBannerExpiresAt &&
      (this.killBannerMode === 'KILL' || this.killBannerMode === 'INTERCEPT')
    ) {
      return;
    }

    this.killTitleEl.textContent = points > 0 ? t('alerts.severeHitTitle') : t('alerts.hitTitle');
    const wpn = formatWeaponName(weapon);
    this.killSubEl.textContent =
      points > 0 ? `${victimLabel}  [${wpn}]  +${points}` : `${victimLabel}  [${wpn}]`;
    this.killBannerEl.classList.remove('intercept');
    this.killBannerEl.classList.add('hit');
    this.killBannerMode = 'HIT';
    this.killBannerExpiresAt = now + 2200;

    this.killBannerEl.classList.remove('hidden');
    this.killBannerEl.style.animation = 'none';
    void this.killBannerEl.offsetWidth;
    this.killBannerEl.style.animation = '';
  }

  public triggerKillBanner(
    victimLabel: string,
    weapon: string,
    points: number,
    isIntercept = false
  ): void {
    const now = performance.now();
    this.killBannerEl.classList.remove('hit');
    if (!isIntercept) {
      if (now < this.killBannerExpiresAt && this.killBannerMode === 'KILL') {
        this.killStreakCount += 1;
      } else {
        this.killStreakCount = 1;
      }
      const streakSuffix = this.killStreakCount > 1 ? ` ×${this.killStreakCount}` : '';
      this.killTitleEl.textContent = t('alerts.killTitle', { streak: streakSuffix });
      this.killBannerEl.classList.remove('intercept');
      this.killBannerMode = 'KILL';
    } else {
      this.killTitleEl.textContent = t('alerts.interceptTitle');
      this.killBannerEl.classList.add('intercept');
      this.killBannerMode = 'INTERCEPT';
    }

    this.killSubEl.textContent = `${victimLabel}  [${formatWeaponName(weapon)}]  +${points}`;
    this.killBannerExpiresAt = now + 3400;

    // Retrigger crisp pop-in animation cleanly
    this.killBannerEl.classList.remove('hidden');
    this.killBannerEl.style.animation = 'none';
    void this.killBannerEl.offsetWidth;
    this.killBannerEl.style.animation = '';
  }

  public showVictoryBanner(teamName: string, team: 0 | 1, remainingSec: number): void {
    const wasHidden = this.victoryBannerEl.classList.contains('hidden');
    this.victoryBannerEl.classList.toggle('team-blue', team === 0);
    this.victoryBannerEl.classList.toggle('team-red', team === 1);
    this.victoryTitleEl.textContent = t('alerts.teamVictoryTitle', { team: teamName });
    this.victorySubEl.textContent = t('alerts.teamVictorySub', {
      secs: Math.max(1, Math.ceil(remainingSec)),
    });
    if (wasHidden) {
      this.victoryBannerEl.classList.remove('hidden');
      this.victoryBannerEl.style.animation = 'none';
      void this.victoryBannerEl.offsetWidth;
      this.victoryBannerEl.style.animation = '';
    }
  }

  public hideVictoryBanner(): void {
    this.victoryBannerEl.classList.add('hidden');
    this.victoryBannerEl.classList.remove('team-blue', 'team-red');
  }

  public clearKillBanner(): void {
    this.killBannerExpiresAt = 0;
    this.killBannerMode = 'NONE';
    this.killStreakCount = 0;
    this.killBannerEl.classList.add('hidden');
    this.killBannerEl.classList.remove('intercept', 'hit');
  }

  public update(params: {
    subject: Aircraft;
    ownAircraft?: Aircraft;
    isSpectating: boolean;
    isSpectatorMode?: boolean;
    isReplayMode?: boolean;
    isAutopilotSpectating?: boolean;
    isDying: boolean;
    playerAiControl: boolean;
    playerAiWarmup: number;
    blueAlive: number;
    redAlive: number;
    teamNames?: readonly [string, string];
    simTime: number;
    jHoldTime: number;
    iHoldTime: number;
    spaceHoldTime: number;
    killFeed: KillFeedEntry[];
    fps: number;
    simMs: number;
  }): void {
    const {
      subject,
      ownAircraft = subject,
      isSpectating,
      isSpectatorMode = false,
      isReplayMode = false,
      isAutopilotSpectating = false,
      isDying,
      playerAiControl,
      playerAiWarmup,
      blueAlive,
      redAlive,
      teamNames = ['BLUE', 'RED'],
      simTime,
      jHoldTime,
      iHoldTime,
      spaceHoldTime,
      killFeed,
      fps,
      simMs,
    } = params;

    // Top-center
    this.blueTeamLabelEl.textContent = teamNames[0] === 'BLUE' ? t('common.blue') : teamNames[0];
    this.redTeamLabelEl.textContent = teamNames[1] === 'RED' ? t('common.red') : teamNames[1];
    this.blueAliveEl.textContent = String(blueAlive);
    this.redAliveEl.textContent = String(redAlive);
    const mins = Math.floor(simTime / 60);
    const secs = Math.floor(simTime % 60);
    this.timerEl.textContent = `${mins < 10 ? '0' : ''}${mins}:${secs < 10 ? '0' : ''}${secs}`;
    this.phaseEl.textContent =
      simTime < 15 ? t('hud.phaseClosing') : blueAlive + redAlive <= 10 ? t('hud.phaseEndgame') : t('hud.phaseMid');

    // Update bottom control hint when toggling between replay/spectator/normal or collapsed/expanded
    const hintMode: 'NORMAL' | 'SPECTATOR' | 'REPLAY' = isReplayMode
      ? 'REPLAY'
      : isSpectatorMode
      ? 'SPECTATOR'
      : 'NORMAL';
    if (
      this.lastSpectatorHint !== hintMode ||
      this.lastHintExpanded !== this.controlHintExpanded
    ) {
      this.lastSpectatorHint = hintMode;
      this.lastHintExpanded = this.controlHintExpanded;
      this.applyControlHintState(hintMode);
    }

    // Top-left panel
    this.panelHeaderEl.style.color = subject.team === 0 ? '#3333ff' : '#ff3333';
    this.callsignEl.textContent = subject.callsign;
    this.tailEl.textContent = `#${subject.tailNumber}`;
    const max120 = subject.maxArm1d || JET_MISSILE_CAPACITY;
    this.missileCountEl.textContent = `${subject.missilesLeft} / ${max120}`;
    this.missilePipsEl.style.gridTemplateColumns = `repeat(${max120}, 1fr)`;
    for (let i = 0; i < this.pipElems.length; i++) {
      this.pipElems[i].style.display = i < max120 ? '' : 'none';
      this.pipElems[i].classList.toggle('spent', i >= subject.missilesLeft);
    }

    const hasIrs1m = subject.maxIrs1m > 0;
    this.weaponRowIrs1mEl.classList.toggle('hidden', !hasIrs1m);
    this.irs1mPipsEl.classList.toggle('hidden', !hasIrs1m);
    this.weaponRowArm1dEl.classList.toggle(
      'active-weapon',
      !hasIrs1m || subject.activeWeapon === 'ARM1D'
    );
    if (hasIrs1m) {
      this.weaponRowIrs1mEl.classList.toggle('active-weapon', subject.activeWeapon === 'IRS1M');
      this.irs1mCountEl.textContent = `${subject.irs1mLeft} / ${subject.maxIrs1m}`;
      this.irs1mPipsEl.style.gridTemplateColumns = `repeat(${subject.maxIrs1m}, 1fr)`;
      for (let i = 0; i < this.irs1mPipElems.length; i++) {
        this.irs1mPipElems[i].style.display = i < subject.maxIrs1m ? '' : 'none';
        this.irs1mPipElems[i].classList.toggle('spent', i >= subject.irs1mLeft);
      }
    }

    this.machEl.textContent = subject.mach.toFixed(2);
    this.iasEl.textContent = `${Math.round(subject.ias)}`;
    this.altEl.textContent = `${Math.round(subject.pos.y)}m`;
    this.gEl.textContent = subject.currentG.toFixed(1);

    let hdgDeg = Math.round(((subject.heading * RAD2DEG) % 360 + 360) % 360);
    if (hdgDeg === 360) hdgDeg = 0;
    this.hdgEl.textContent = `${hdgDeg.toString().padStart(3, '0')}°`;
    const isOff = subject.throttle <= ENGINE_OFF_THRESHOLD;
    const isWep = subject.throttle >= ENGINE_WEP_THRESHOLD;
    this.thrEl.textContent = isOff
      ? t('hud.thrOff')
      : isWep
      ? t('hud.thrWep')
      : `${Math.round(subject.throttle * 100)}%`;
    // Highlight throttle in bright warning yellow/red if running a damaged engine (and double-drain on WEP!)
    if (subject.engineHp > 0 && subject.engineHp < 100 && !isOff) {
      this.thrEl.style.color = isWep ? '#ff6b78' : '#fde047';
    } else {
      this.thrEl.style.color = isOff ? '#cbd5e1' : '#ffffff';
    }

    // Modular HP bars
    const afPct = Math.round(subject.airframeHp);
    const engPct = Math.round(subject.engineHp);
    this.hpAfEl.style.width = `${afPct}%`;
    this.hpAfEl.style.backgroundColor = hpColor(afPct);
    this.hpAfTxtEl.textContent = `${afPct}%`;

    this.hpEngEl.style.width = `${engPct}%`;
    this.hpEngEl.style.backgroundColor = hpColor(engPct);
    this.hpEngTxtEl.textContent = `${engPct}%`;

    // Chaff / Flare countermeasure indicator
    this.chaffCountEl.textContent = `${subject.chaffLeft} / ${subject.flaresLeft}`;
    if (subject.chaffLeft <= 0 && subject.flaresLeft <= 0) {
      this.chaffBadgeEl.textContent = t('hud.chaffEmpty');
      this.chaffBadgeEl.className = 'badge empty';
    } else if (subject.chaffActiveTimer > 0.1) {
      this.chaffBadgeEl.textContent = t('hud.chaffDispense');
      this.chaffBadgeEl.className = 'badge active';
    } else {
      this.chaffBadgeEl.textContent = t('hud.chaffAuto');
      this.chaffBadgeEl.className = 'badge standby';
    }

    // Auto-hide upper-center kill banner once timer expires
    if (this.killBannerExpiresAt > 0 && performance.now() >= this.killBannerExpiresAt) {
      this.clearKillBanner();
    }

    // Center Warnings
    const isStalling =
      !isSpectatorMode && !isSpectating && !isDying && subject.rtbState === 'NONE' && subject.ias < 242;
    if (!isSpectatorMode && isDying) {
      this.warningEl.classList.remove('hidden');
      this.warningEl.textContent = t('alerts.destroyed');
    } else if (!isSpectatorMode && !isSpectating && subject.hasMissileWarning) {
      this.warningEl.classList.remove('hidden');
      this.warningEl.textContent = t('alerts.missileLock');
    } else if (!isSpectatorMode && !isSpectating && subject.hasSamWarning) {
      this.warningEl.classList.remove('hidden');
      this.warningEl.textContent = t('alerts.samLaunch');
    } else if (isStalling) {
      this.warningEl.classList.remove('hidden');
      this.warningEl.textContent = t('alerts.stall');
    } else {
      this.warningEl.classList.add('hidden');
    }

    // Hold Progress Bar (use ownAircraft so holding I/J to cancel still shows progress while viewing a teammate!)
    if (isSpectatorMode) {
      this.holdBoxEl.classList.add('hidden');
    } else if (!isSpectating && !isDying && jHoldTime > 0.05 && ownAircraft.rtbState === 'NONE') {
      const pct = Math.min(100, (jHoldTime / RTB_HOLD_DURATION) * 100);
      this.holdBoxEl.classList.remove('hidden');
      this.holdLabelEl.textContent = t('alerts.holdRtbStart', {
        time: (RTB_HOLD_DURATION - jHoldTime).toFixed(1),
      });
      this.holdFillEl.style.width = `${pct}%`;
    } else if (
      !isSpectating &&
      !isDying &&
      jHoldTime > 0.14 &&
      (ownAircraft.rtbState === 'EN_ROUTE' || ownAircraft.rtbState === 'APPROACH')
    ) {
      const pct = Math.min(100, (jHoldTime / RTB_CANCEL_HOLD_DURATION) * 100);
      this.holdBoxEl.classList.remove('hidden');
      this.holdLabelEl.textContent = t('alerts.holdRtbCancel', {
        time: Math.max(0, RTB_CANCEL_HOLD_DURATION - jHoldTime).toFixed(1),
      });
      this.holdFillEl.style.width = `${pct}%`;
    } else if (
      !isSpectating &&
      !isDying &&
      playerAiControl &&
      iHoldTime > 0.14
    ) {
      const pct = Math.min(100, (iHoldTime / AI_CANCEL_HOLD_DURATION) * 100);
      this.holdBoxEl.classList.remove('hidden');
      this.holdLabelEl.textContent = t('alerts.holdAiCancel', {
        time: Math.max(0, AI_CANCEL_HOLD_DURATION - iHoldTime).toFixed(1),
      });
      this.holdFillEl.style.width = `${pct}%`;
    } else if (isSpectating && subject.lifeState === 'ALIVE' && spaceHoldTime > 0.05) {
      const pct = Math.min(100, (spaceHoldTime / TAKEOVER_HOLD_DURATION) * 100);
      this.holdBoxEl.classList.remove('hidden');
      this.holdLabelEl.textContent = t('alerts.holdTakeover', {
        callsign: subject.callsign,
        tail: subject.tailNumber,
      });
      this.holdFillEl.style.width = `${pct}%`;
    } else {
      this.holdBoxEl.classList.add('hidden');
    }

    // RTB / AI Autopilot Status Box (always reflects player's own aircraft state)
    if (isSpectatorMode) {
      this.rtbBoxEl.classList.add('hidden');
    } else if (!isSpectating && !isDying && ownAircraft.rtbState !== 'NONE') {
      this.rtbBoxEl.classList.remove('hidden');
      const aiPrefix = playerAiControl ? `[AI: ${getStrategyLabel(ownAircraft.strategy)}] ` : '';
      const afName =
        ownAircraft.rtbAirfield === 'FORWARD'
          ? t('common.airfields.forward')
          : t('common.airfields.main');
      if (ownAircraft.rtbState === 'EN_ROUTE') {
        this.rtbBoxEl.textContent = t('alerts.rtbEnRoute', { prefix: aiPrefix, airfield: afName });
      } else if (ownAircraft.rtbState === 'APPROACH') {
        this.rtbBoxEl.textContent = t('alerts.rtbApproach', { prefix: aiPrefix, airfield: afName });
      } else if (ownAircraft.rtbState === 'ROLLOUT') {
        this.rtbBoxEl.textContent = t('alerts.rtbRollout', {
          prefix: aiPrefix,
          airfield: afName,
          speed: Math.round(ownAircraft.speed * 3.6),
        });
      } else if (ownAircraft.rtbState === 'REARMING') {
        this.rtbBoxEl.textContent = t('alerts.rtbRearming', {
          prefix: aiPrefix,
          airfield: afName,
          time: Math.max(0, ownAircraft.rtbTimer).toFixed(1),
        });
      }
    } else if (!isSpectating && !isDying && playerAiControl) {
      this.rtbBoxEl.classList.remove('hidden');
      const strategy = getStrategyLabel(ownAircraft.strategy);
      if (playerAiWarmup > 0.01) {
        this.rtbBoxEl.textContent = t('alerts.aiWarmup', {
          strategy,
          time: playerAiWarmup.toFixed(1),
        });
      } else {
        this.rtbBoxEl.textContent = t('alerts.aiActive', { strategy });
      }
    } else {
      this.rtbBoxEl.classList.add('hidden');
    }

    // Spectator / Replay Banner
    if (isSpectatorMode) {
      this.specBannerEl.classList.remove('hidden');
      this.specTitleEl.style.color = subject.team === 0 ? '#3333ff' : '#ff3333';
      this.specTitleEl.textContent = t(isReplayMode ? 'replay.bannerTitle' : 'alerts.specModeTitle', {
        team:
          subject.team === 0 && teamNames[0] === 'BLUE'
            ? t('common.blue')
            : subject.team === 1 && teamNames[1] === 'RED'
            ? t('common.red')
            : teamNames[subject.team],
        callsign: subject.callsign,
        tail: subject.tailNumber,
        strategy: getStrategyLabel(subject.strategy),
        missiles: subject.missilesLeft + subject.irs1mLeft,
      });
      this.specSubEl.textContent = t(isReplayMode ? 'replay.bannerSub' : 'alerts.specModeSub');
    } else if (isSpectating) {
      this.specBannerEl.classList.remove('hidden');
      this.specTitleEl.style.color = '#3333ff';
      this.specTitleEl.textContent = t('alerts.specTitle', {
        callsign: subject.callsign,
        tail: subject.tailNumber,
        missiles: subject.missilesLeft + subject.irs1mLeft,
      });
      this.specSubEl.textContent =
        subject.lifeState === 'ALIVE'
          ? t('alerts.specSubAlive')
          : t('alerts.specSubEmpty', {
              team: teamNames[0] === 'BLUE' ? t('common.blue') : teamNames[0],
            });
    } else if (isAutopilotSpectating) {
      this.specBannerEl.classList.remove('hidden');
      this.specTitleEl.style.color = '#3333ff';
      this.specTitleEl.textContent = t('alerts.autoSpecTitle', {
        callsign: subject.callsign,
        tail: subject.tailNumber,
        missiles: subject.missilesLeft + subject.irs1mLeft,
      });
      this.specSubEl.textContent = t('alerts.autoSpecSub');
    } else {
      this.specBannerEl.classList.add('hidden');
    }

    // Perf telemetry
    this.perfEl.textContent = `${Math.round(fps)} FPS | SIM ${simMs.toFixed(2)} ms`;

    // Killfeed DOM update only when changed (oldest at top, newest at bottom)
    const hash = killFeed.map((k) => `${k.time.toFixed(1)}:${k.victimName}`).join('|');
    if (hash !== this.lastKillfeedHash) {
      this.lastKillfeedHash = hash;
      this.killfeedEl.innerHTML = [...killFeed]
        .reverse()
        .map((k) => {
          const kCls = k.killerTeam === 0 ? 'kf-blue' : k.killerTeam === 1 ? 'kf-red' : '';
          const vCls = k.victimTeam === 0 ? 'kf-blue' : 'kf-red';
          const victimName =
            k.weapon === 'INTERCEPT' ? t('hud.interceptVictim') : k.victimName;
          return `<div class="kf-entry"><span class="${kCls}">${escapeHtml(k.killerName)}</span><span class="kf-wpn">[${escapeHtml(formatWeaponName(k.weapon))}]</span><span class="${vCls}">${escapeHtml(victimName)}</span></div>`;
        })
        .join('');
    }
  }
}

function hpColor(pct: number): string {
  if (pct >= 70) return '#34d399';
  if (pct >= 35) return '#fbbf24';
  return '#f43f5e';
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
