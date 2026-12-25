import {
  getActiveAircraftConfig,
  getActiveMapModule,
  getActiveSamTurretConfig,
} from '../mods/registry';
import type { Aircraft, Airfield, Team } from '../core/types';
import { t } from '../i18n';
import { isEnemySpottedByFriendly } from './hudOverlay';

const TEAM_COLOR: Record<Team, string> = {
  0: '#3333ff',
  1: '#ff3333',
};

const MAP_RES = 960; // Internal square canvas resolution (crisp at scoreboard-sized card)

/**
 * Toggleable full-battlefield tactical map ([M]).
 * - Normal match: shows all living allies, all visually spotted enemies (within 8.5 km of any alive ally), and all 4 airfields.
 * - Spectator mode: shows all living aircraft on both teams plus all 4 airfields.
 */
export class MapOverlayUI {
  private overlay = document.getElementById('map-overlay')!;
  private canvas = document.getElementById('map-canvas') as HTMLCanvasElement;
  private ctx = this.canvas.getContext('2d')!;
  private titleEl = document.getElementById('map-title')!;
  private legendEl = document.getElementById('map-legend')!;
  private terrainCache: HTMLCanvasElement;
  private open = false;

  constructor() {
    this.canvas.width = MAP_RES;
    this.canvas.height = MAP_RES;
    this.terrainCache = getActiveMapModule().bakeTacticalMap(256);
    this.refreshLanguage();
  }

  public rebuildTerrainCache(): void {
    this.terrainCache = getActiveMapModule().bakeTacticalMap(256);
  }

  public isVisible(): boolean {
    return this.open;
  }

  public setVisible(visible: boolean): void {
    this.open = visible;
    this.overlay.classList.toggle('hidden', !visible);
  }

  public toggle(): boolean {
    this.setVisible(!this.open);
    return this.open;
  }

  public refreshLanguage(): void {
    this.titleEl.textContent = t('map.title');
    this.legendEl.innerHTML =
      `<span class="map-lg-item"><i class="map-dot blue"></i>${t('map.legendBlue')}</span>` +
      `<span class="map-lg-item"><i class="map-dot red"></i>${t('map.legendRed')}</span>` +
      `<span class="map-lg-item"><i class="map-sq"></i>${t('map.legendAirfield')}</span>` +
      `<span class="map-lg-item"><i class="map-ring"></i>${t('map.legendSam')}</span>`;
  }

  private worldToMap(x: number, z: number): { mx: number; my: number } {
    const half = getActiveMapModule().config.mapHalfSize;
    const span = half * 2;
    return {
      mx: ((x + half) / span) * MAP_RES,
      my: ((z + half) / span) * MAP_RES,
    };
  }

  private distToPx(meters: number): number {
    return (meters / (getActiveMapModule().config.mapHalfSize * 2)) * MAP_RES;
  }

  public draw(
    subject: Aircraft,
    ownAircraft: Aircraft,
    aircraft: readonly Aircraft[],
    allAirfields: readonly Airfield[],
    spectatorMode: boolean
  ): void {
    if (!this.open) return;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, MAP_RES, MAP_RES);

    // 1. Pre-baked terrain background
    ctx.drawImage(this.terrainCache, 0, 0, MAP_RES, MAP_RES);

    // 2. Tactical 20 km coordinate grid
    ctx.save();
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.20)';
    ctx.lineWidth = 1;
    ctx.font = 'bold 10px monospace';
    ctx.fillStyle = 'rgba(226, 232, 240, 0.58)';
    for (let km = -80; km <= 80; km += 20) {
      const p = this.worldToMap(km * 1000, km * 1000);
      ctx.beginPath();
      ctx.moveTo(p.mx, 0);
      ctx.lineTo(p.mx, MAP_RES);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(0, p.my);
      ctx.lineTo(MAP_RES, p.my);
      ctx.stroke();

      if (km !== 0) {
        ctx.textAlign = 'center';
        ctx.fillText(`${km > 0 ? '+' : ''}${km}`, p.mx, 13);
        ctx.textAlign = 'left';
        ctx.fillText(`${km > 0 ? '+' : ''}${km}`, 4, p.my - 3);
      }
    }

    // Center axes (X=0, Z=0)
    const center = this.worldToMap(0, 0);
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.35)';
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(center.mx, 0);
    ctx.lineTo(center.mx, MAP_RES);
    ctx.moveTo(0, center.my);
    ctx.lineTo(MAP_RES, center.my);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Compass labels
    ctx.save();
    ctx.font = 'bold 12px monospace';
    ctx.fillStyle = 'rgba(248, 250, 252, 0.85)';
    ctx.textAlign = 'center';
    ctx.fillText('N', center.mx, 27);
    ctx.fillText('S', center.mx, MAP_RES - 8);
    ctx.textAlign = 'left';
    ctx.fillText('W', 8, center.my + 4);
    ctx.textAlign = 'right';
    ctx.fillText('E', MAP_RES - 8, center.my + 4);
    ctx.restore();

    // 3. All 4 airfields (SAM radar 12 km & fire 8 km rings for MAIN airfields)
    for (let i = 0; i < allAirfields.length; i++) {
      const af = allAirfields[i];
      const p = this.worldToMap(af.center.x, af.center.z);
      const col = TEAM_COLOR[af.team];
      const isRtbTarget =
        !spectatorMode &&
        ownAircraft.lifeState === 'ALIVE' &&
        ownAircraft.rtbState !== 'NONE' &&
        ownAircraft.team === af.team &&
        ownAircraft.rtbAirfield === af.kind;

      if (af.hasSam) {
        const samCfg = getActiveSamTurretConfig();
        const radarR = this.distToPx(samCfg.radarRange);
        const fireR = this.distToPx(samCfg.fireRange);
        ctx.save();
        ctx.strokeStyle = af.team === 0 ? 'rgba(99, 102, 241, 0.45)' : 'rgba(248, 113, 113, 0.45)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(p.mx, p.my, radarR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.fillStyle = af.team === 0 ? 'rgba(51, 51, 255, 0.08)' : 'rgba(255, 51, 51, 0.08)';
        ctx.strokeStyle = af.team === 0 ? 'rgba(99, 102, 241, 0.72)' : 'rgba(248, 113, 113, 0.72)';
        ctx.beginPath();
        ctx.arc(p.mx, p.my, fireR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // Runway rectangle
      ctx.save();
      ctx.translate(p.mx, p.my);
      ctx.rotate(af.runwayHeading);
      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = isRtbTarget ? '#fde047' : col;
      ctx.lineWidth = isRtbTarget ? 2.4 : 1.8;
      ctx.fillRect(-5, -13, 10, 26);
      ctx.strokeRect(-5, -13, 10, 26);
      ctx.restore();

      const tag = af.kind === 'FORWARD' ? t('common.airfields.forwardShort') : t('common.airfields.mainShort');
      const label = isRtbTarget ? `${tag} ${t('hud.rtbMark')}` : tag;
      ctx.save();
      ctx.font = 'bold 10px monospace';
      ctx.textAlign = 'center';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.strokeText(label, p.mx, p.my + 25);
      ctx.fillStyle = isRtbTarget ? '#fde047' : '#f8fafc';
      ctx.fillText(label, p.mx, p.my + 25);
      ctx.restore();
    }

    // 4. Subtle visual spot radius around active camera subject (when not spectating everyone)
    const visualSpotRange = getActiveAircraftConfig().radar.visualSpotRange;
    if (!spectatorMode && subject.lifeState === 'ALIVE') {
      const sp = this.worldToMap(subject.pos.x, subject.pos.z);
      ctx.save();
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.42)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.arc(sp.mx, sp.my, this.distToPx(visualSpotRange), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 5. Aircraft markers (all living allies + visually spotted enemies; spectator shows ALL)
    const friendlyTeam: Team = subject.team;
    for (let i = 0; i < aircraft.length; i++) {
      const ac = aircraft[i];
      if (ac.lifeState !== 'ALIVE') continue;

      if (!spectatorMode && ac.team !== friendlyTeam) {
        if (!isEnemySpottedByFriendly(ac, aircraft, friendlyTeam, visualSpotRange)) {
          continue;
        }
      }

      const p = this.worldToMap(ac.pos.x, ac.pos.z);
      const isFocused = ac.id === subject.id;
      const isEnemy = !spectatorMode && ac.team !== friendlyTeam;
      const fill = TEAM_COLOR[ac.team];

      // Focus highlight ring for player / camera subject
      if (isFocused) {
        ctx.save();
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.mx, p.my, 11, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Directional chevron rotated by heading (0 = North/-Z = -PI/2 on canvas)
      ctx.save();
      ctx.translate(p.mx, p.my);
      ctx.rotate(ac.heading);
      ctx.beginPath();
      ctx.moveTo(0, -8.5);
      ctx.lineTo(5.8, 6.5);
      ctx.lineTo(0, 3.2);
      ctx.lineTo(-5.8, 6.5);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = isFocused ? 1.8 : 1.2;
      ctx.strokeStyle = isFocused ? '#fde047' : '#ffffff';
      ctx.stroke();
      ctx.restore();

      // Label: focused, spotted enemy, or player shows full tail # / callsign; others show compact tail #
      const label = isFocused
        ? `${ac.callsign} #${ac.tailNumber}`
        : isEnemy
        ? `${ac.callsign} #${ac.tailNumber}`
        : `#${ac.tailNumber}`;
      ctx.save();
      ctx.font = isFocused || isEnemy ? 'bold 10px monospace' : 'bold 9px monospace';
      ctx.textAlign = 'center';
      ctx.lineWidth = 2.8;
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.strokeText(label, p.mx, p.my - 11);
      ctx.fillStyle = isFocused ? '#fde047' : isEnemy ? '#fecaca' : '#e0e7ff';
      ctx.fillText(label, p.mx, p.my - 11);
      ctx.restore();
    }
  }
}
