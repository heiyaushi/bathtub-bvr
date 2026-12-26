import * as THREE from 'three';
import {
  ARM1D_PITBULL_RANGE,
  VISUAL_SPOT_RANGE,
} from '../core/constants';
import { clamp, forwardFromAngles, lerp, lerpAngle, vec3 } from '../core/math';
import type { Aircraft, Airfield, Missile } from '../core/types';
import { t as i18nT } from '../i18n';
import { getAircraftConfigById } from '../mods/registry';
import { canIrs1mSeekerLockTarget } from '../sim/missilePhysics';

const _proj = new THREE.Vector3();
const _camA = new THREE.Vector3();
const _camB = new THREE.Vector3();
const _clipA = new THREE.Vector3();
const _clipB = new THREE.Vector3();
const _fwd = vec3();

export const RETICLE_RADIUS_PX = 28;
export const RETICLE_LOCK_RADIUS_PX = 46;

export interface HudTrackScreenPos {
  targetId: number;
  isMissile: boolean;
  sx: number;
  sy: number;
}

export interface HudReticleState {
  showReticle: boolean;
  irs1mActive: boolean;
  irHoldingRmb: boolean;
  irTargetId: number;
}

/**
 * Pure helper: find the on-screen HUD track closest to `(cx, cy)` within `maxRadiusPx`.
 */
export function findTrackNearScreenPoint(
  tracks: readonly HudTrackScreenPos[],
  cx: number,
  cy: number,
  maxRadiusPx = RETICLE_LOCK_RADIUS_PX
): { targetId: number; isMissile: boolean } | null {
  let best: HudTrackScreenPos | null = null;
  let bestDistSq = maxRadiusPx * maxRadiusPx;
  for (let i = 0; i < tracks.length; i++) {
    const tr = tracks[i];
    const dx = tr.sx - cx;
    const dy = tr.sy - cy;
    const dSq = dx * dx + dy * dy;
    if (dSq <= bestDistSq) {
      bestDistSq = dSq;
      best = tr;
    }
  }
  return best ? { targetId: best.targetId, isMissile: best.isMissile } : null;
}

/**
 * Pure helper: true if an enemy aircraft is within `rangeMeters` (default 8.5 km)
 * of ANY alive friendly aircraft (including the camera subject).
 */
export function isEnemySpottedByFriendly(
  enemy: Aircraft,
  aircraft: readonly Aircraft[],
  friendlyTeam: 0 | 1,
  rangeMeters = VISUAL_SPOT_RANGE
): boolean {
  if (enemy.team === friendlyTeam || enemy.lifeState !== 'ALIVE') return false;
  const maxDistSq = rangeMeters * rangeMeters;
  for (let i = 0; i < aircraft.length; i++) {
    const ally = aircraft[i];
    if (ally.team !== friendlyTeam || ally.lifeState !== 'ALIVE') continue;
    const dx = enemy.pos.x - ally.pos.x;
    const dy = enemy.pos.y - ally.pos.y;
    const dz = enemy.pos.z - ally.pos.z;
    if (dx * dx + dy * dy + dz * dz <= maxDistSq) {
      return true;
    }
  }
  return false;
}

/**
 * Full-screen 2D Tactical HUD projected from 3D world space —
 * Clean frameless avionics style (no dark backing pills or dark outline halos).
 * Radar boxes appear for TWS tracks; enemies within 8.5 km of any friendly also
 * force-display their callsign ID & tail number even outside radar coverage.
 */
export class HudOverlay {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private width = 1;
  private height = 1;
  private lastTrackPositions: HudTrackScreenPos[] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.resize();
  }

  public resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = Math.floor(this.width * dpr);
    this.canvas.height = Math.floor(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private projectPoint(
    camera: THREE.PerspectiveCamera,
    x: number,
    y: number,
    z: number
  ): { sx: number; sy: number; inFront: boolean } {
    _proj.set(x, y, z).project(camera);
    const inFront = _proj.z < 1.0 && _proj.z > -1.0;
    return {
      sx: (_proj.x * 0.5 + 0.5) * this.width,
      sy: (-_proj.y * 0.5 + 0.5) * this.height,
      inFront,
    };
  }

  /**
   * Draw clean HUD text with no background box or dark outline.
   */
  private drawTagText(
    text: string,
    x: number,
    y: number,
    color = '#39ff88',
    align: CanvasTextAlign = 'left'
  ): void {
    const ctx = this.ctx;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(text, x, y);
  }

  public findTrackNearCenter(
    maxRadiusPx = RETICLE_LOCK_RADIUS_PX
  ): { targetId: number; isMissile: boolean } | null {
    return findTrackNearScreenPoint(
      this.lastTrackPositions,
      this.width * 0.5,
      this.height * 0.5,
      maxRadiusPx
    );
  }

  /**
   * Find the IR-lockable enemy aircraft closest to the center white circle reticle.
   * Works even when the target is 3-9 notching radar (pure passive IR LOS + ±75° aircraft gimbal).
   */
  public findIrTargetNearCenter(
    camera: THREE.PerspectiveCamera,
    subject: Aircraft,
    aircraft: readonly Aircraft[],
    alpha: number,
    maxRadiusPx = 54
  ): number {
    const cx = this.width * 0.5;
    const cy = this.height * 0.5;
    let bestId = -1;
    let bestDistSq = maxRadiusPx * maxRadiusPx;

    for (let i = 0; i < aircraft.length; i++) {
      const enemy = aircraft[i];
      if (enemy.team === subject.team) continue;
      if (!canIrs1mSeekerLockTarget(subject, enemy)) continue;

      const ex = lerp(enemy.prevPos.x, enemy.pos.x, alpha);
      const ey = lerp(enemy.prevPos.y, enemy.pos.y, alpha);
      const ez = lerp(enemy.prevPos.z, enemy.pos.z, alpha);
      const p = this.projectPoint(camera, ex, ey, ez);
      if (!p.inFront) continue;

      const dx = p.sx - cx;
      const dy = p.sy - cy;
      const dSq = dx * dx + dy * dy;
      if (dSq <= bestDistSq) {
        bestDistSq = dSq;
        bestId = enemy.id;
      }
    }
    return bestId;
  }

  public draw(
    camera: THREE.PerspectiveCamera,
    subject: Aircraft,
    aircraft: Aircraft[],
    missiles: Missile[],
    friendlyAirfields: readonly Airfield[],
    alpha: number,
    isSpectatorMode = false,
    reticleState?: HudReticleState
  ): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    this.lastTrackPositions.length = 0;

    if (subject.lifeState === 'DEAD') return;

    const friendlyColor = subject.team === 0 ? '#3333ff' : '#ff3333';
    const enemyColor = subject.team === 0 ? '#ff3333' : '#3333ff';

    const sxOwn = lerp(subject.prevPos.x, subject.pos.x, alpha);
    const syOwn = lerp(subject.prevPos.y, subject.pos.y, alpha);
    const szOwn = lerp(subject.prevPos.z, subject.pos.z, alpha);

    // 0. Radar Scan Boundary Edges projected onto 3D HUD (150°×150° AESA or steerable 50°×10° Mechanical)
    if (subject.lifeState === 'ALIVE') {
      const iHdg = lerpAngle(subject.prevHeading, subject.heading, alpha);
      const iPitch = lerp(subject.prevPitch, subject.pitch, alpha);
      const rCfg = getAircraftConfigById(subject.aircraftType).radar;
      const isMechHud = rCfg.type === 'MECHANICAL';
      const hudMechMode = isMechHud ? (subject.radarMode ?? 'MANUAL') : 'MANUAL';
      const halfAzRad = (rCfg.halfAzDeg * Math.PI) / 180;
      const halfElRad = (rCfg.halfElDeg * Math.PI) / 180;
      const scanAz = isMechHud ? subject.radarScanAzRad || 0 : 0;
      const scanEl = isMechHud ? subject.radarScanElRad || 0 : 0;
      const scanColor =
        hudMechMode === 'STT'
          ? 'rgba(251, 191, 36, 0.85)'
          : hudMechMode === 'TWS_AUTO'
          ? 'rgba(56, 242, 255, 0.78)'
          : 'rgba(34, 255, 102, 0.72)';
      this.drawRadarScanBoundary(
        camera,
        sxOwn,
        syOwn,
        szOwn,
        iHdg,
        iPitch,
        halfAzRad,
        halfElRad,
        scanAz,
        scanEl,
        scanColor
      );
    }

    // 1. Nose Boresight & Desired Autopilot Heading/Pitch Indicator
    if (subject.lifeState === 'ALIVE') {
      forwardFromAngles(subject.heading, subject.pitch, _fwd);
      const noseP = this.projectPoint(
        camera,
        sxOwn + _fwd.x * 2000,
        syOwn + _fwd.y * 2000,
        szOwn + _fwd.z * 2000
      );
      if (noseP.inFront) {
        ctx.strokeStyle = '#22ff66';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(noseP.sx - 12, noseP.sy);
        ctx.lineTo(noseP.sx - 4, noseP.sy);
        ctx.moveTo(noseP.sx + 4, noseP.sy);
        ctx.lineTo(noseP.sx + 12, noseP.sy);
        ctx.moveTo(noseP.sx, noseP.sy - 8);
        ctx.lineTo(noseP.sx, noseP.sy - 3);
        ctx.stroke();
      }

      // Autopilot target direction ring (amber/gold matching radar CMD bug!)
      forwardFromAngles(subject.targetHeading, subject.targetPitch, _fwd);
      const aimP = this.projectPoint(
        camera,
        sxOwn + _fwd.x * 2000,
        syOwn + _fwd.y * 2000,
        szOwn + _fwd.z * 2000
      );
      if (aimP.inFront) {
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(aimP.sx, aimP.sy, 8.5, 0, Math.PI * 2);
        ctx.stroke();

        if (noseP.inFront && Math.hypot(aimP.sx - noseP.sx, aimP.sy - noseP.sy) > 14) {
          ctx.strokeStyle = 'rgba(250, 204, 21, 0.6)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(noseP.sx, noseP.sy);
          ctx.lineTo(aimP.sx, aimP.sy);
          ctx.stroke();
        }
      }
    }

    // 2. Friendly Airfield Markers (Forward unprotected strip & Rear Main SAM base)
    for (let a = 0; a < friendlyAirfields.length; a++) {
      const af = friendlyAirfields[a];
      const afP = this.projectPoint(
        camera,
        af.center.x,
        af.center.y + 80,
        af.center.z
      );
      if (afP.inFront && afP.sx > 0 && afP.sx < this.width && afP.sy > 0 && afP.sy < this.height) {
        const distKm = Math.hypot(af.center.x - sxOwn, af.center.z - szOwn) / 1000;
        const isActiveRtbTarget = subject.rtbState !== 'NONE' && subject.rtbAirfield === af.kind;
        const accent = isActiveRtbTarget
          ? '#fde047'
          : af.kind === 'FORWARD'
          ? '#fbbf24'
          : friendlyColor;
        const r = isActiveRtbTarget ? 9 : 7;

        ctx.strokeStyle = accent;
        ctx.lineWidth = isActiveRtbTarget ? 2.4 : 1.6;
        ctx.beginPath();
        ctx.moveTo(afP.sx, afP.sy - r);
        ctx.lineTo(afP.sx + r, afP.sy);
        ctx.lineTo(afP.sx, afP.sy + r);
        ctx.lineTo(afP.sx - r, afP.sy);
        ctx.closePath();
        ctx.stroke();

        ctx.font = 'bold 10px monospace';
        const baseTag = af.kind === 'FORWARD' ? i18nT('common.airfields.forwardShort') : i18nT('common.airfields.mainShort');
        const rtbMark = isActiveRtbTarget ? ` ${i18nT('hud.rtbMark')}` : '';
        this.drawTagText(`${baseTag} ${distKm.toFixed(1)}km${rtbMark}`, afP.sx, afP.sy - 12, accent, 'center');
      }
    }

    // 3. Friendly IFF Markers (always show chevron; de-overlap ID labels nearest-first so formations stay legible)
    const allyCandidates: Array<{
      sx: number;
      sy: number;
      dKm: number;
      label: string;
    }> = [];
    for (let i = 0; i < aircraft.length; i++) {
      const ac = aircraft[i];
      if (ac.id === subject.id || ac.team !== subject.team || ac.lifeState !== 'ALIVE') continue;
      const fx = lerp(ac.prevPos.x, ac.pos.x, alpha);
      const fy = lerp(ac.prevPos.y, ac.pos.y, alpha);
      const fz = lerp(ac.prevPos.z, ac.pos.z, alpha);
      const p = this.projectPoint(camera, fx, fy, fz);
      if (!p.inFront || p.sx < 10 || p.sx > this.width - 10 || p.sy < 10 || p.sy > this.height - 10) {
        continue;
      }
      const dKm = Math.hypot(fx - sxOwn, fy - syOwn, fz - szOwn) / 1000;
      ctx.strokeStyle = friendlyColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(p.sx - 5, p.sy - 7);
      ctx.lineTo(p.sx, p.sy - 2);
      ctx.lineTo(p.sx + 5, p.sy - 7);
      ctx.stroke();

      if (dKm < 28) {
        allyCandidates.push({
          sx: p.sx,
          sy: p.sy,
          dKm,
          label: `${ac.callsign} #${ac.tailNumber} ${dKm.toFixed(1)}km`,
        });
      }
    }

    if (allyCandidates.length > 0) {
      allyCandidates.sort((a, b) => a.dKm - b.dKm);
      ctx.font = 'bold 10px monospace';
      const drawnAllyBoxes: Array<{ minX: number; maxX: number; minY: number; maxY: number }> = [];
      const padX = 10;
      const boxH = 16;
      for (let i = 0; i < allyCandidates.length; i++) {
        const c = allyCandidates[i];
        const labelW = ctx.measureText(c.label).width;
        const minX = c.sx - labelW * 0.5 - padX;
        const maxX = c.sx + labelW * 0.5 + padX;
        const ly = c.sy - 11;
        const minY = ly - boxH;
        const maxY = ly + 4;

        let overlaps = false;
        for (let b = 0; b < drawnAllyBoxes.length; b++) {
          const prev = drawnAllyBoxes[b];
          if (maxX > prev.minX && minX < prev.maxX && maxY > prev.minY && minY < prev.maxY) {
            overlaps = true;
            break;
          }
        }
        if (overlaps) continue;

        drawnAllyBoxes.push({ minX, maxX, minY, maxY });
        this.drawTagText(c.label, c.sx, ly, friendlyColor, 'center');
      }
    }

    // 4. Own Fired Missiles Status Markers (DL / IOG / ACT / CHF)
    const activeMissilesByKey = new Map<string, Missile>();
    for (let m = 0; m < missiles.length; m++) {
      const msl = missiles[m];
      if (!msl.active || msl.shooterId !== subject.id) continue;
      if (msl.targetId >= 0) {
        activeMissilesByKey.set(`${msl.targetIsMissile ? 'M' : 'A'}:${msl.targetId}`, msl);
      }
      const mx = lerp(msl.prevPos.x, msl.pos.x, alpha);
      const my = lerp(msl.prevPos.y, msl.pos.y, alpha);
      const mz = lerp(msl.prevPos.z, msl.pos.z, alpha);
      const p = this.projectPoint(camera, mx, my, mz);
      if (!p.inFront || p.sx < 10 || p.sx > this.width - 10 || p.sy < 10 || p.sy > this.height - 10) {
        continue;
      }

      const tag =
        msl.guidance === 'ACTIVE'
          ? 'ACT'
          : msl.guidance === 'IR_LOCK'
          ? 'IR'
          : msl.guidance === 'FLARE_SEDUCED'
          ? 'FLR'
          : msl.guidance === 'DATALINK'
          ? 'DL'
          : msl.guidance === 'CHAFF_SEDUCED'
          ? 'CHF'
          : 'IOG';
      const col =
        msl.guidance === 'ACTIVE'
          ? '#ff4757'
          : msl.guidance === 'IR_LOCK'
          ? '#fb923c'
          : msl.guidance === 'FLARE_SEDUCED'
          ? '#fbbf24'
          : msl.guidance === 'DATALINK'
          ? '#38f2ff'
          : msl.guidance === 'CHAFF_SEDUCED'
          ? '#ffb020'
          : '#94a3b8';

      ctx.strokeStyle = col;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(p.sx, p.sy - 5);
      ctx.lineTo(p.sx + 5, p.sy);
      ctx.lineTo(p.sx, p.sy + 5);
      ctx.lineTo(p.sx - 5, p.sy);
      ctx.closePath();
      ctx.stroke();

      ctx.font = 'bold 9px monospace';
      this.drawTagText(tag, p.sx, p.sy - 8, col, 'center');
    }

    // 5. AESA TWS Radar Target Boxes (Enemy Aircraft + Tracked Enemy Missiles when enabled)
    const trackedEnemyIds = new Set<number>();
    const drawnLabelBoxes: Array<{ x: number; y: number }> = [];
    for (let t = 0; t < subject.tracks.length; t++) {
      const tr = subject.tracks[t];
      const tgtAc = tr.isMissile ? null : aircraft[tr.targetId];
      if (!tr.isMissile && !tgtAc) continue;
      if (!tr.isMissile && tgtAc) trackedEnemyIds.add(tgtAc.id);

      const isSelected =
        tr.targetId === subject.selectedTargetId &&
        tr.isMissile === subject.selectedTargetIsMissile;
      const isMem = tr.memoryTimer > 0;
      const isSpotted =
        !tr.isMissile && tgtAc !== null
          ? isEnemySpottedByFriendly(tgtAc, aircraft, subject.team)
          : false;
      const p = this.projectPoint(camera, tr.x, tr.y, tr.z);

      const onScreen =
        p.inFront && p.sx >= 24 && p.sx <= this.width - 24 && p.sy >= 24 && p.sy <= this.height - 24;

      if (!onScreen) {
        if (isSelected) {
          this.drawOffscreenIndicator(p.sx, p.sy, p.inFront, tr.dist);
        }
        continue;
      }

      // Record on-screen HUD position for arrow-key spatial target selection
      this.lastTrackPositions.push({
        targetId: tr.targetId,
        isMissile: tr.isMissile,
        sx: p.sx,
        sy: p.sy,
      });

      const isSttBox =
        isSelected &&
        getAircraftConfigById(subject.aircraftType).radar.type === 'MECHANICAL' &&
        subject.radarMode === 'STT';
      const boxColor = isSttBox
        ? '#fbbf24'
        : tr.isMissile
        ? isSelected
          ? '#fde047'
          : '#fb923c'
        : isSelected
        ? '#55ff99'
        : isMem
        ? '#facc15'
        : '#22ff66';

      const half = isSelected ? 16 : tr.isMissile ? 8 : 10;

      ctx.save();
      if (isMem) ctx.setLineDash([4, 3]);
      if (isSelected) {
        const c = 6;
        ctx.strokeStyle = boxColor;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(p.sx - half, p.sy - half + c);
        ctx.lineTo(p.sx - half, p.sy - half);
        ctx.lineTo(p.sx - half + c, p.sy - half);

        ctx.moveTo(p.sx + half - c, p.sy - half);
        ctx.lineTo(p.sx + half, p.sy - half);
        ctx.lineTo(p.sx + half, p.sy - half + c);

        ctx.moveTo(p.sx + half, p.sy + half - c);
        ctx.lineTo(p.sx + half, p.sy + half);
        ctx.lineTo(p.sx + half - c, p.sy + half);

        ctx.moveTo(p.sx - half + c, p.sy + half);
        ctx.lineTo(p.sx - half, p.sy + half);
        ctx.lineTo(p.sx - half, p.sy + half - c);
        ctx.stroke();
      } else if (tr.isMissile) {
        // Distinct diamond marker for radar-tracked enemy missiles!
        ctx.strokeStyle = boxColor;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(p.sx, p.sy - half);
        ctx.lineTo(p.sx + half, p.sy);
        ctx.lineTo(p.sx, p.sy + half);
        ctx.lineTo(p.sx - half, p.sy);
        ctx.closePath();
        ctx.stroke();
      } else {
        ctx.strokeStyle = boxColor;
        ctx.lineWidth = 1.4;
        ctx.strokeRect(p.sx - half, p.sy - half, half * 2, half * 2);
      }
      ctx.restore();

      const dKm = (tr.dist / 1000).toFixed(1);
      ctx.font = isSelected ? 'bold 11px monospace' : 'bold 10px monospace';

      const tx = p.sx + half + 6;
      const topLabelY = Math.max(12, p.sy - half - (isSelected ? 5 : 4));
      let overlaps = false;
      if (!isSelected && !isSpotted) {
        for (let lb = 0; lb < drawnLabelBoxes.length; lb++) {
          const prev = drawnLabelBoxes[lb];
          if (Math.abs(prev.x - p.sx) < 76 && Math.abs(prev.y - topLabelY) < 16) {
            overlaps = true;
            break;
          }
        }
      }

      if (isSelected || isSpotted || !overlaps) {
        drawnLabelBoxes.push({ x: p.sx, y: topLabelY });
        const headText = tr.isMissile
          ? isSelected
            ? i18nT('hud.enemyArm1d')
            : 'MSL'
          : isSelected || isSpotted
          ? `${tgtAc!.callsign} #${tgtAc!.tailNumber}`
          : `#${tgtAc!.tailNumber}`;
        // Enemy ID & tail number centered directly above the green radar box
        this.drawTagText(headText, p.sx, topLabelY, enemyColor, 'center');
        // Range telemetry to the right of the radar box
        this.drawTagText(`${dKm}km`, tx, p.sy - 2, boxColor, 'left');
      }

      if (isSelected) {
        const vcSign = tr.closingSpeed >= 0 ? '+' : '';
        ctx.font = 'bold 10px monospace';
        const sttSuffix = isSttBox ? '  [STT]' : '';
        this.drawTagText(
          `ALT ${(tr.y / 1000).toFixed(1)}k  Vc ${vcSign}${Math.round(tr.closingSpeed)}${sttSuffix}`,
          tx,
          p.sy + 12,
          boxColor,
          'left'
        );

        const ownMsl = activeMissilesByKey.get(`${tr.isMissile ? 'M' : 'A'}:${tr.targetId}`);
        if (ownMsl) {
          const mDist = Math.hypot(
            tr.x - ownMsl.pos.x,
            tr.y - ownMsl.pos.y,
            tr.z - ownMsl.pos.z
          );
          const pitStr =
            ownMsl.guidance === 'ACTIVE'
              ? `PITBULL ${(mDist / 1000).toFixed(1)}km`
              : ownMsl.guidance === 'DATALINK'
              ? ownMsl.hasTriggeredPitbull
                ? `DL ASSIST ${(mDist / 1000).toFixed(1)}km`
                : `DL · PIT IN ${Math.max(0, (mDist - ARM1D_PITBULL_RANGE) / 1000).toFixed(1)}km`
              : `IOG (NO DL)`;
          this.drawTagText(
            pitStr,
            tx,
            p.sy + 26,
            ownMsl.guidance === 'ACTIVE' ? '#ff4757' : '#38f2ff',
            'left'
          );
        } else if (tr.dist <= (tr.isMissile ? 38000 : 52000) && !isMem) {
          const fireHint = isSpectatorMode
            ? tr.isMissile
              ? 'INTERCEPT'
              : 'IN RANGE'
            : tr.isMissile
            ? 'INTERCEPT [SPACE]'
            : 'IN RANGE [SPACE]';
          this.drawTagText(
            fireHint,
            tx,
            p.sy + 26,
            tr.isMissile ? '#fde047' : '#39ff88',
            'left'
          );
        }
      } else if (isMem && !overlaps) {
        this.drawTagText('MEM', tx, p.sy + 11, '#facc15', 'left');
      }
    }

    // 6. Friendly Proximity Visual Spot (force-show enemy ID & tail # within 8.5 km of ANY alive friendly,
    // even if outside the camera aircraft's AESA radar cone / range or notched/multipathing!)
    for (let i = 0; i < aircraft.length; i++) {
      const enemy = aircraft[i];
      if (enemy.team === subject.team || enemy.lifeState !== 'ALIVE') continue;
      if (trackedEnemyIds.has(enemy.id)) continue;
      if (!isEnemySpottedByFriendly(enemy, aircraft, subject.team)) continue;

      const ex = lerp(enemy.prevPos.x, enemy.pos.x, alpha);
      const ey = lerp(enemy.prevPos.y, enemy.pos.y, alpha);
      const ez = lerp(enemy.prevPos.z, enemy.pos.z, alpha);
      const p = this.projectPoint(camera, ex, ey, ez);
      if (!p.inFront || p.sx < 16 || p.sx > this.width - 16 || p.sy < 16 || p.sy > this.height - 16) {
        continue;
      }

      const dKm = (Math.hypot(ex - sxOwn, ey - syOwn, ez - szOwn) / 1000).toFixed(1);
      ctx.save();
      ctx.strokeStyle = enemyColor;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(p.sx - 6, p.sy - 8);
      ctx.lineTo(p.sx + 6, p.sy - 8);
      ctx.lineTo(p.sx, p.sy - 1);
      ctx.closePath();
      ctx.stroke();
      ctx.restore();

      ctx.font = 'bold 10px monospace';
      this.drawTagText(
        `${enemy.callsign} #${enemy.tailNumber} ${dKm}km`,
        p.sx,
        p.sy - 12,
        enemyColor,
        'center'
      );
    }

    // 7. Player View Center Semi-Transparent White Circle Reticle + IRS-1M IR Seeker Cueing
    if (reticleState?.showReticle) {
      const cx = this.width * 0.5;
      const cy = this.height * 0.5;

      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.52)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, RETICLE_RADIUS_PX, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = 'rgba(255, 255, 255, 0.68)';
      ctx.beginPath();
      ctx.arc(cx, cy, 1.8, 0, Math.PI * 2);
      ctx.fill();

      // IRS-1M IR seeker search ring when holding RMB
      if (reticleState.irs1mActive && reticleState.irHoldingRmb) {
        ctx.strokeStyle =
          reticleState.irTargetId >= 0 ? 'rgba(255, 107, 43, 0.92)' : 'rgba(251, 191, 36, 0.82)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.arc(cx, cy, RETICLE_RADIUS_PX + 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        if (reticleState.irTargetId < 0) {
          ctx.font = 'bold 10px monospace';
          this.drawTagText('IR SEEK', cx, cy + RETICLE_RADIUS_PX + 20, '#fbbf24', 'center');
        }
      }
      ctx.restore();

      // IRS-1M IR lock diamond/double-ring on the locked enemy aircraft
      if (
        reticleState.irs1mActive &&
        reticleState.irTargetId >= 0 &&
        reticleState.irTargetId < aircraft.length
      ) {
        const irTgt = aircraft[reticleState.irTargetId];
        if (irTgt && irTgt.lifeState === 'ALIVE') {
          const ix = lerp(irTgt.prevPos.x, irTgt.pos.x, alpha);
          const iy = lerp(irTgt.prevPos.y, irTgt.pos.y, alpha);
          const iz = lerp(irTgt.prevPos.z, irTgt.pos.z, alpha);
          const ip = this.projectPoint(camera, ix, iy, iz);
          if (ip.inFront) {
            ctx.save();
            ctx.strokeStyle = '#ff6b2b';
            ctx.lineWidth = 2.0;
            ctx.beginPath();
            ctx.arc(ip.sx, ip.sy, 18, 0, Math.PI * 2);
            ctx.stroke();
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.arc(ip.sx, ip.sy, 11, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();

            ctx.font = 'bold 10px monospace';
            this.drawTagText(
              i18nT('hud.irLockLabel'),
              ip.sx,
              ip.sy + 31,
              '#ff6b2b',
              'center'
            );
          }
        }
      }
    }
  }

  /**
   * Project the aircraft's 150°×150° (±75° Az × ±75° El) AESA radar gimbal edges onto the 2D HUD
   * using exact camera-space near-plane clipping so curves sweep smoothly when panning the camera.
   */
  private drawRadarScanBoundary(
    camera: THREE.PerspectiveCamera,
    ox: number,
    oy: number,
    oz: number,
    heading: number,
    pitch: number,
    halfAzRad: number,
    halfElRad: number,
    scanAz = 0,
    scanEl = 0,
    strokeColor = 'rgba(34, 255, 102, 0.72)'
  ): void {
    const ctx = this.ctx;
    const R = 30000;
    const nearZ = -10.0;
    const steps = 28;

    const maxPoleEl = Math.PI * 0.492;
    const azMin = scanAz - halfAzRad;
    const azMax = scanAz + halfAzRad;
    const rawElMin = scanEl - halfElRad;
    const rawElMax = scanEl + halfElRad;
    const elMin = Math.max(rawElMin, -maxPoleEl - pitch);
    const elMax = Math.min(rawElMax, maxPoleEl - pitch);
    if (elMax <= elMin + 0.01) return;

    const drawEdge = (sampleFn: (t: number) => { az: number; el: number }) => {
      const segs: number[] = [];

      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const { az, el } = sampleFn(t);
        const worldAz = heading + az;
        const worldEl = clamp(pitch + el, -maxPoleEl, maxPoleEl);
        forwardFromAngles(worldAz, worldEl, _fwd);
        _camB
          .set(ox + _fwd.x * R, oy + _fwd.y * R, oz + _fwd.z * R)
          .applyMatrix4(camera.matrixWorldInverse);

        if (k > 0) {
          if (_camA.z < nearZ || _camB.z < nearZ) {
            _clipA.copy(_camA);
            _clipB.copy(_camB);
            if (_clipA.z >= nearZ) {
              const frac = (nearZ - _camA.z) / (_camB.z - _camA.z);
              _clipA.lerpVectors(_camA, _camB, frac);
            } else if (_clipB.z >= nearZ) {
              const frac = (nearZ - _camA.z) / (_camB.z - _camA.z);
              _clipB.lerpVectors(_camA, _camB, frac);
            }

            _clipA.applyMatrix4(camera.projectionMatrix);
            _clipB.applyMatrix4(camera.projectionMatrix);

            const ax = (_clipA.x * 0.5 + 0.5) * this.width;
            const ay = (-_clipA.y * 0.5 + 0.5) * this.height;
            const bx = (_clipB.x * 0.5 + 0.5) * this.width;
            const by = (-_clipB.y * 0.5 + 0.5) * this.height;

            const offLeft = ax < -60 && bx < -60;
            const offRight = ax > this.width + 60 && bx > this.width + 60;
            const offTop = ay < -60 && by < -60;
            const offBottom = ay > this.height + 60 && by > this.height + 60;

            if (!offLeft && !offRight && !offTop && !offBottom) {
              segs.push(ax, ay, bx, by);
            }
          }
        }
        _camA.copy(_camB);
      }

      if (segs.length === 0) return;

      ctx.save();
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      for (let i = 0; i < segs.length; i += 4) {
        ctx.moveTo(segs[i], segs[i + 1]);
        ctx.lineTo(segs[i + 2], segs[i + 3]);
      }

      // Crisp radar scan boundary line (green manual/AESA, cyan TWS-A, amber STT)
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
    };

    // Left & Right Azimuth scan edges
    drawEdge((t) => ({ az: azMin, el: lerp(elMin, elMax, t) }));
    drawEdge((t) => ({ az: azMax, el: lerp(elMin, elMax, t) }));

    // Top & Bottom Elevation scan edges (only draw if not collapsed at pole)
    if (pitch + rawElMax < maxPoleEl - 0.02) {
      drawEdge((t) => ({ az: lerp(azMin, azMax, t), el: rawElMax }));
    }
    if (pitch + rawElMin > -maxPoleEl + 0.02) {
      drawEdge((t) => ({ az: lerp(azMin, azMax, t), el: rawElMin }));
    }
  }

  private drawOffscreenIndicator(sx: number, sy: number, inFront: boolean, dist: number): void {
    const cx = this.width * 0.5;
    const cy = this.height * 0.5;
    let dx = sx - cx;
    let dy = sy - cy;
    if (!inFront) {
      dx = -dx;
      dy = -dy;
    }
    const ang = Math.atan2(dy, dx);
    const pad = 54;
    const rx = cx - pad;
    const ry = cy - pad;
    const ix = cx + Math.cos(ang) * Math.min(rx, ry * 1.45);
    const iy = cy + Math.sin(ang) * Math.min(ry, rx * 0.85);

    const ctx = this.ctx;
    ctx.save();
    ctx.translate(ix, iy);
    ctx.rotate(ang);
    ctx.fillStyle = '#22ff66';
    ctx.beginPath();
    ctx.moveTo(10, 0);
    ctx.lineTo(-6, -6);
    ctx.lineTo(-6, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.font = 'bold 10px monospace';
    this.drawTagText(`${(dist / 1000).toFixed(0)}km`, ix, iy + 19, '#39ff88', 'center');
  }
}
