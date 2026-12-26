import { clamp, RAD2DEG, wrapAngle } from '../core/math';
import type { Aircraft, Missile, RadarDisplayMode } from '../core/types';
import { t } from '../i18n';
import { getAircraftConfigById } from '../mods/registry';

/**
 * Bottom-right Frameless Enlarged AESA TWS Radar Display (310x260)
 * Fluorescent Green on Dark CRT Military Style — supports TWO live-switchable modes ([B] or ESC Menu):
 * 1) B_SCOPE (Default): Authentic War Thunder Square B-Scope (X = Azimuth -75°..+75°, Y = Range 0..max)
 * 2) PPI: Polar 150° (±75°) Fan Scope (unclipped)
 *
 * Both modes display:
 * - Autopilot target heading indicator (飞控目标方位 ▲ CMD)
 * - Own missiles: SOLID red line toward enemy when ACTIVE (Pitbull), DASHED cyan line when DATALINK
 */
export class RadarDisplay {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private scaleLabel: HTMLElement;
  private modeLabel: HTMLElement;
  private mslLabel: HTMLElement;
  public rangeOptionsKm = [80, 40, 20];
  public rangeIndex = 0;
  public mode: RadarDisplayMode = 'B_SCOPE';
  public trackMissiles = false;

  constructor(
    canvas: HTMLCanvasElement,
    scaleLabel: HTMLElement,
    modeLabel: HTMLElement,
    mslLabel: HTMLElement
  ) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.scaleLabel = scaleLabel;
    this.modeLabel = modeLabel;
    this.mslLabel = mslLabel;
    this.updateLabels();
  }

  public setMode(mode: RadarDisplayMode): void {
    this.mode = mode;
    this.updateLabels();
  }

  public setTrackMissiles(enabled: boolean): void {
    this.trackMissiles = enabled;
    this.updateLabels();
  }

  public cycleRange(): void {
    this.rangeIndex = (this.rangeIndex + 1) % this.rangeOptionsKm.length;
    this.updateLabels();
  }

  public getRangeMeters(): number {
    return this.rangeOptionsKm[this.rangeIndex] * 1000;
  }

  public refreshLabels(): void {
    this.updateLabels();
  }

  private updateLabels(): void {
    this.scaleLabel.textContent = `${this.rangeOptionsKm[this.rangeIndex]} KM [R]`;
    this.modeLabel.textContent = this.mode === 'B_SCOPE' ? t('radar.modeBScope') : t('radar.modePpi');
    this.mslLabel.textContent = this.trackMissiles ? t('radar.mslOn') : t('radar.mslOff');
    this.mslLabel.style.color = this.trackMissiles ? '#fde047' : '#39ff88';
  }

  private drawPillText(
    text: string,
    x: number,
    y: number,
    color: string,
    align: CanvasTextAlign = 'center'
  ): void {
    const ctx = this.ctx;
    const metrics = ctx.measureText(text);
    const padX = 4;
    const bw = metrics.width + padX * 2;
    const bh = 13;
    let bx = x - bw * 0.5;
    if (align === 'left') bx = x - padX;
    else if (align === 'right') bx = x - bw + padX;

    ctx.fillStyle = 'rgba(4, 14, 9, 0.84)';
    ctx.fillRect(bx, y - 10, bw, bh);
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(text, x, y);
  }

  public draw(subject: Aircraft, aircraft: Aircraft[], missiles: Missile[], timeSec: number): void {
    if (this.mode === 'B_SCOPE') {
      this.drawBScope(subject, aircraft, missiles, timeSec);
    } else {
      this.drawPPI(subject, aircraft, missiles, timeSec);
    }
  }

  /**
   * Authentic War Thunder Square B-Scope Radar:
   * Horizontal axis = Relative Azimuth (-75° left -> 0° center -> +75° right)
   * Vertical axis   = Range (0 km bottom -> maxRange top)
   */
  private drawBScope(
    subject: Aircraft,
    aircraft: Aircraft[],
    missiles: Missile[],
    timeSec: number
  ): void {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const maxRange = this.getRangeMeters();
    const maxRangeKm = this.rangeOptionsKm[this.rangeIndex];
    const rCfg = getAircraftConfigById(subject.aircraftType).radar;
    const isMech = rCfg.type === 'MECHANICAL';
    const scopeHalfAzDeg = rCfg.gimbalHalfAzDeg ?? rCfg.halfAzDeg;
    const scopeHalfElDeg = rCfg.gimbalHalfElDeg ?? rCfg.halfElDeg;
    const scopeHalfAzRad = (scopeHalfAzDeg * Math.PI) / 180;
    const scopeHalfElRad = (scopeHalfElDeg * Math.PI) / 180;
    const halfAzRad = (rCfg.halfAzDeg * Math.PI) / 180;
    const halfElRad = (rCfg.halfElDeg * Math.PI) / 180;
    const scanAz = isMech ? subject.radarScanAzRad || 0 : 0;
    const scanEl = isMech ? subject.radarScanElRad || 0 : 0;
    const mechMode = isMech ? (subject.radarMode ?? 'MANUAL') : 'MANUAL';
    const isStt = isMech && mechMode === 'STT';
    const isTwsAuto = isMech && mechMode === 'TWS_AUTO';

    ctx.clearRect(0, 0, w, h);

    // Square B-Scope plot area (with left elevation margin & top/bottom WT labels, NO heavy outer frame)
    const left = 46;
    const top = 26;
    const plotW = 216;
    const plotH = 204;
    const right = left + plotW;
    const bottom = top + plotH;
    const midX = left + plotW * 0.5;
    const midY = top + plotH * 0.5;

    // 1. Translucent dark-green War Thunder CRT glass backing (no outer border box!)
    ctx.fillStyle = isMech ? 'rgba(3, 14, 7, 0.84)' : 'rgba(4, 22, 11, 0.82)';
    ctx.fillRect(left, top, plotW, plotH);

    // 2. Active scan zone & sweep band (AESA full width vs Mechanical steerable 50° window)
    let sweepLeft = left;
    let sweepRight = right;
    if (isMech) {
      const azMinNorm = clamp((scanAz - halfAzRad) / scopeHalfAzRad, -1, 1);
      const azMaxNorm = clamp((scanAz + halfAzRad) / scopeHalfAzRad, -1, 1);
      sweepLeft = midX + azMinNorm * (plotW * 0.5);
      sweepRight = midX + azMaxNorm * (plotW * 0.5);

      // Highlighted active 50° mechanical scan sector
      ctx.fillStyle = isStt
        ? 'rgba(66, 46, 8, 0.34)'
        : isTwsAuto
        ? 'rgba(8, 44, 52, 0.44)'
        : 'rgba(12, 48, 24, 0.45)';
      ctx.fillRect(sweepLeft, top, Math.max(2, sweepRight - sweepLeft), plotH);

      // Vertical boundary lines of the active mechanical scan sector
      ctx.strokeStyle = isStt
        ? 'rgba(251, 191, 36, 0.85)'
        : isTwsAuto
        ? 'rgba(56, 242, 255, 0.85)'
        : 'rgba(57, 255, 136, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(sweepLeft, top);
      ctx.lineTo(sweepLeft, bottom);
      ctx.moveTo(sweepRight, top);
      ctx.lineTo(sweepRight, bottom);
      ctx.stroke();
    }

    const sweepPeriod = Math.max(0.25, rCfg.updateInterval || 0.72);
    const sweepPhase = isMech
      ? (timeSec / sweepPeriod) % 2
      : Math.sin(timeSec * 4.4) * 0.5 + 0.5;
    const sweepFrac = isMech
      ? sweepPhase <= 1
        ? sweepPhase
        : 2 - sweepPhase
      : sweepPhase;
    const sweepX = sweepLeft + sweepFrac * (sweepRight - sweepLeft);
    const sweepGrad = ctx.createLinearGradient(sweepX - 10, 0, sweepX + 10, 0);
    sweepGrad.addColorStop(0, 'rgba(34, 255, 102, 0)');
    sweepGrad.addColorStop(0.5, isMech ? 'rgba(57, 255, 136, 0.34)' : 'rgba(34, 255, 102, 0.24)');
    sweepGrad.addColorStop(1, 'rgba(34, 255, 102, 0)');
    ctx.fillStyle = sweepGrad;
    ctx.fillRect(
      Math.max(sweepLeft, sweepX - 10),
      top,
      Math.min(20, Math.max(2, sweepRight - Math.max(sweepLeft, sweepX - 10))),
      plotH
    );

    // 3. Horizontal range grid lines (25%, 50%, 75%) & vertical azimuth dividers
    ctx.strokeStyle = 'rgba(34, 255, 102, 0.28)';
    ctx.lineWidth = 1;
    for (let k = 1; k <= 3; k++) {
      const y = bottom - (plotH * k) / 4;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.stroke();
    }
    // Vertical center & ±37.5° lines
    for (const frac of [0.25, 0.5, 0.75]) {
      const x = left + plotW * frac;
      ctx.strokeStyle = frac === 0.5 ? 'rgba(34, 255, 102, 0.36)' : 'rgba(34, 255, 102, 0.18)';
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
      ctx.stroke();
    }

    // 16km Pitbull horizontal reference line
    if (16000 <= maxRange) {
      const pitY = bottom - (16000 / maxRange) * plotH;
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.58)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(left, pitY);
      ctx.lineTo(right, pitY);
      ctx.stroke();
      ctx.restore();
    }

    // 4. Left-side Elevation Scale (+75° / 0° / -75°) matching WT B-Scope!
    ctx.font = 'bold 9px monospace';
    ctx.strokeStyle = '#22ff66';
    ctx.lineWidth = 1.3;
    const elTicks: Array<{ label: string; y: number }> = [
      { label: '+75°', y: top + 12 },
      { label: '  0°', y: midY },
      { label: '-75°', y: bottom - 12 },
    ];
    for (const tk of elTicks) {
      ctx.beginPath();
      ctx.moveTo(left - 7, tk.y);
      ctx.lineTo(left, tk.y);
      ctx.stroke();
      this.drawPillText(tk.label, left - 10, tk.y + 3, '#39ff88', 'right');
    }

    // Mechanical 10° elevation scan zone bracket on left elevation scale
    if (isMech) {
      const elTopNorm = clamp((scanEl + halfElRad) / scopeHalfElRad, -1, 1);
      const elBotNorm = clamp((scanEl - halfElRad) / scopeHalfElRad, -1, 1);
      const yTop = midY - elTopNorm * (plotH * 0.44);
      const yBot = midY - elBotNorm * (plotH * 0.44);
      ctx.fillStyle = 'rgba(57, 255, 136, 0.32)';
      ctx.fillRect(left - 8, yTop, 7, Math.max(4, yBot - yTop));
      ctx.strokeStyle = '#39ff88';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(left - 8, yTop, 7, Math.max(4, yBot - yTop));
    }

    // Selected target elevation caret on left scale
    let selectedTrack = null;
    for (let t = 0; t < subject.tracks.length; t++) {
      if (
        subject.tracks[t].targetId === subject.selectedTargetId &&
        subject.tracks[t].isMissile === subject.selectedTargetIsMissile
      ) {
        selectedTrack = subject.tracks[t];
        break;
      }
    }
    if (selectedTrack) {
      const elNorm = clamp(selectedTrack.elRad / scopeHalfElRad, -1, 1);
      const elY = midY - elNorm * (plotH * 0.44);
      ctx.strokeStyle = '#55ff99';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(left - 11, elY - 3);
      ctx.lineTo(left - 2, elY - 3);
      ctx.moveTo(left - 11, elY + 3);
      ctx.lineTo(left - 2, elY + 3);
      ctx.stroke();
    }

    // Helper: project world XZ into B-Scope (azimuth -> X, distance -> Y)
    const projectB = (
      wx: number,
      wz: number
    ): { px: number; py: number; dist: number; az: number; inCone: boolean } => {
      const dx = wx - subject.pos.x;
      const dz = wz - subject.pos.z;
      const dist = Math.hypot(dx, dz);
      const worldAz = Math.atan2(dx, -dz);
      const relAz = wrapAngle(worldAz - subject.heading);
      const inCone = Math.abs(relAz) <= scopeHalfAzRad;
      const azNorm = clamp(relAz / scopeHalfAzRad, -1, 1);
      const rNorm = clamp(dist / maxRange, 0, 1);
      const px = midX + azNorm * (plotW * 0.5);
      const py = bottom - rNorm * plotH;
      return { px, py, dist, az: relAz, inCone };
    };

    // 5. Autopilot Target Heading (飞控目标方位) vertical dashed line + top amber triangle bug!
    const relCmd = wrapAngle(subject.targetHeading - subject.heading);
    const cmdClamped = clamp(relCmd / scopeHalfAzRad, -1, 1);
    const cmdX = midX + cmdClamped * (plotW * 0.5);
    const cmdOutOfCone = Math.abs(relCmd) > scopeHalfAzRad;

    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.88)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cmdX, top);
    ctx.lineTo(cmdX, bottom);
    ctx.stroke();
    ctx.restore();

    // Amber heading bug at top edge of B-Scope
    ctx.fillStyle = '#facc15';
    ctx.strokeStyle = '#040e09';
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (cmdOutOfCone) {
      const dir = relCmd > 0 ? 1 : -1;
      ctx.moveTo(cmdX + dir * 6, top + 6);
      ctx.lineTo(cmdX - dir * 3, top + 1);
      ctx.lineTo(cmdX - dir * 3, top + 11);
    } else {
      ctx.moveTo(cmdX, top + 7);
      ctx.lineTo(cmdX - 5, top - 1);
      ctx.lineTo(cmdX + 5, top - 1);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // 6. Friendly aircraft dots inside B-Scope
    for (let i = 0; i < aircraft.length; i++) {
      const ac = aircraft[i];
      if (ac.id === subject.id || ac.team !== subject.team || ac.lifeState !== 'ALIVE') continue;
      const p = projectB(ac.pos.x, ac.pos.z);
      if (!p.inCone || p.dist > maxRange) continue;
      ctx.fillStyle = subject.team === 0 ? '#3333ff' : '#ff4d4f';
      ctx.beginPath();
      ctx.arc(p.px, p.py, 2.3, 0, Math.PI * 2);
      ctx.fill();
    }

    // 7. Own Fired Missiles (SOLID red for ACTIVE, DASHED cyan for DATALINK)
    for (let m = 0; m < missiles.length; m++) {
      const msl = missiles[m];
      if (!msl.active || msl.shooterId !== subject.id) continue;
      const mp = projectB(msl.pos.x, msl.pos.z);
      if (!mp.inCone && mp.dist > maxRange) continue;

      let tx: number | null = null;
      let tz: number | null = null;
      if (msl.guidance === 'ACTIVE') {
        if (msl.targetIsMissile && msl.targetId >= 0 && msl.targetId < missiles.length) {
          const tgtM = missiles[msl.targetId];
          tx = tgtM.pos.x;
          tz = tgtM.pos.z;
        } else if (!msl.targetIsMissile && msl.targetId >= 0 && msl.targetId < aircraft.length) {
          const tgt = aircraft[msl.targetId];
          tx = tgt.pos.x;
          tz = tgt.pos.z;
        }
      } else if (msl.guidance === 'DATALINK' || msl.guidance === 'IOG') {
        tx = msl.lastKnownPos.x + msl.lastKnownVel.x * msl.timeSinceUpdate;
        tz = msl.lastKnownPos.z + msl.lastKnownVel.z * msl.timeSinceUpdate;
      }

      if (tx !== null && tz !== null) {
        const tp = projectB(tx, tz);
        if (msl.guidance === 'ACTIVE') {
          ctx.save();
          ctx.setLineDash([]);
          ctx.strokeStyle = '#ff4757';
          ctx.lineWidth = 2.0;
          ctx.beginPath();
          ctx.moveTo(mp.px, mp.py);
          ctx.lineTo(tp.px, tp.py);
          ctx.stroke();
          ctx.restore();
        } else if (msl.guidance === 'DATALINK') {
          ctx.save();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = 'rgba(56, 242, 255, 0.45)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(midX, bottom);
          ctx.lineTo(mp.px, mp.py);
          ctx.stroke();

          ctx.strokeStyle = '#38f2ff';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(mp.px, mp.py);
          ctx.lineTo(tp.px, tp.py);
          ctx.stroke();
          ctx.restore();
        } else {
          ctx.save();
          ctx.setLineDash([2, 3]);
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.65)';
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(mp.px, mp.py);
          ctx.lineTo(mp.px + (tp.px - mp.px) * 0.25, mp.py + (tp.py - mp.py) * 0.25);
          ctx.stroke();
          ctx.restore();
        }
      }

      ctx.fillStyle =
        msl.guidance === 'ACTIVE'
          ? '#ff4757'
          : msl.guidance === 'DATALINK'
          ? '#38f2ff'
          : '#94a3b8';
      ctx.beginPath();
      ctx.arc(mp.px, mp.py, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // 8. AESA TWS Enemy Tracks (Aircraft = ● green, Enemy Missiles = ◆ amber/orange!)
    for (let t = 0; t < subject.tracks.length; t++) {
      const tr = subject.tracks[t];
      if (tr.dist > maxRange) continue;
      const p = projectB(tr.x, tr.z);
      const isSelected =
        tr.targetId === subject.selectedTargetId &&
        tr.isMissile === subject.selectedTargetIsMissile;
      const isMem = tr.memoryTimer > 0;
      const col = tr.isMissile
        ? isSelected
          ? '#fde047'
          : '#fb923c'
        : isSelected
        ? '#7dffb3'
        : isMem
        ? '#facc15'
        : '#22ff66';

      // Velocity vector tail
      const speedH = Math.hypot(tr.vx, tr.vz);
      if (speedH > 20) {
        const tgtWorldHdg = Math.atan2(tr.vx, -tr.vz);
        const relVecAng = wrapAngle(tgtWorldHdg - subject.heading);
        const vecLen = Math.min(15, (speedH / 600) * 13);
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(p.px, p.py);
        ctx.lineTo(p.px + Math.sin(relVecAng) * vecLen, p.py - Math.cos(relVecAng) * vecLen);
        ctx.stroke();
      }

      ctx.fillStyle = col;
      if (tr.isMissile) {
        // Distinct diamond blip for enemy missile tracks
        const r = isSelected ? 4.2 : 3.2;
        ctx.beginPath();
        ctx.moveTo(p.px, p.py - r);
        ctx.lineTo(p.px + r, p.py);
        ctx.lineTo(p.px, p.py + r);
        ctx.lineTo(p.px - r, p.py);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(p.px, p.py, isSelected ? 4.2 : 3.2, 0, Math.PI * 2);
        ctx.fill();
      }

      if (isSelected) {
        if (isStt) {
          // Dedicated STT lock beam line from bottom center to locked target
          ctx.save();
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(midX, bottom);
          ctx.lineTo(p.px, p.py);
          ctx.stroke();
          ctx.restore();
        }
        ctx.strokeStyle = isStt ? '#fbbf24' : tr.isMissile ? '#fde047' : isTwsAuto ? '#38f2ff' : '#55ff99';
        ctx.lineWidth = isStt ? 2.2 : 1.8;
        ctx.beginPath();
        ctx.moveTo(p.px - 9, p.py - 7);
        ctx.lineTo(p.px - 9, p.py + 7);
        ctx.moveTo(p.px + 9, p.py - 7);
        ctx.lineTo(p.px + 9, p.py + 7);
        ctx.stroke();
      }
    }

    // 9. War Thunder B-Scope Labels (top header, corner azimuths, bottom 0 km & missile legend)
    let cmdDeg = Math.round(((subject.targetHeading * RAD2DEG) % 360 + 360) % 360);
    if (cmdDeg === 360) cmdDeg = 0;

    ctx.font = 'bold 10px monospace';
    const fovText = isMech
      ? `${Math.round(rCfg.halfAzDeg * 2)}°×${Math.round(rCfg.halfElDeg * 2)}°`
      : `${Math.round(rCfg.halfAzDeg * 2)}°×${Math.round(rCfg.halfElDeg * 2)}°`;
    this.drawPillText(fovText, left, 14, '#39ff88', 'left');
    if (isMech) {
      const azD = Math.round(scanAz * RAD2DEG);
      const elD = Math.round(scanEl * RAD2DEG);
      const azS = `${azD >= 0 ? '+' : ''}${azD}°`;
      const elS = `${elD >= 0 ? '+' : ''}${elD}°`;
      const modeTag = isStt ? 'STT LOCK' : isTwsAuto ? 'TWS-A' : 'MAN';
      const modeColor = isStt ? '#fbbf24' : isTwsAuto ? '#38f2ff' : '#7dffb3';
      const headerTxt = isStt
        ? `${modeTag} [C]`
        : `${modeTag} ${azS}/${elS} · ${subject.tracks.length} [C]`;
      this.drawPillText(headerTxt, midX, 14, modeColor, 'center');
    } else {
      this.drawPillText(`TWS ${subject.tracks.length}  ▲${cmdDeg.toString().padStart(3, '0')}°`, midX, 14, '#facc15', 'center');
    }
    this.drawPillText(`${maxRangeKm} km`, right, 14, '#39ff88', 'right');

    // Inside top corners: -75° / +75°
    ctx.font = 'bold 9px monospace';
    ctx.fillStyle = '#39ff88';
    ctx.textAlign = 'left';
    ctx.fillText('-75°', left + 4, top + 12);
    ctx.textAlign = 'right';
    ctx.fillText('+75°', right - 4, top + 12);

    // Bottom right: 0 km, plus compact missile line legend
    this.drawPillText('━━ ACT', left + 22, h - 6, '#ff4757', 'center');
    this.drawPillText('╌╌ DL', midX, h - 6, '#38f2ff', 'center');
    this.drawPillText('0 km', right, h - 6, '#39ff88', 'right');
  }

  /**
   * Unclipped Polar 150° (±75°) PPI Fan Radar Scope.
   */
  private drawPPI(
    subject: Aircraft,
    aircraft: Aircraft[],
    missiles: Missile[],
    timeSec: number
  ): void {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const maxRange = this.getRangeMeters();
    const rCfg = getAircraftConfigById(subject.aircraftType).radar;
    const isMech = rCfg.type === 'MECHANICAL';
    const scopeHalfAzRad = ((rCfg.gimbalHalfAzDeg ?? rCfg.halfAzDeg) * Math.PI) / 180;
    const scopeHalfElRad = ((rCfg.gimbalHalfElDeg ?? rCfg.halfElDeg) * Math.PI) / 180;
    const halfAzRad = (rCfg.halfAzDeg * Math.PI) / 180;
    const halfElRad = (rCfg.halfElDeg * Math.PI) / 180;
    const scanAz = isMech ? subject.radarScanAzRad || 0 : 0;
    const scanEl = isMech ? subject.radarScanElRad || 0 : 0;
    const mechModePpi = isMech ? (subject.radarMode ?? 'MANUAL') : 'MANUAL';
    const isSttPpi = isMech && mechModePpi === 'STT';
    const isTwsAutoPpi = isMech && mechModePpi === 'TWS_AUTO';

    ctx.clearRect(0, 0, w, h);

    const elRailX = 42;
    const fanLeft = elRailX + 6;
    const fanRight = w - 8;
    const ox = (fanLeft + fanRight) * 0.5;
    const oy = h * 0.78;
    const maxRadiusHoriz = ((fanRight - fanLeft) * 0.5 - 3) / Math.sin(scopeHalfAzRad);
    const maxRadiusVert = oy - 26;
    const radius = Math.min(maxRadiusHoriz, maxRadiusVert);

    const startAng = -Math.PI / 2 - scopeHalfAzRad;
    const endAng = -Math.PI / 2 + scopeHalfAzRad;

    // 1. Dark military CRT black-green fill inside the outer gimbal fan sector
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.arc(ox, oy, radius, startAng, endAng);
    ctx.closePath();
    ctx.fillStyle = isMech ? 'rgba(3, 14, 7, 0.84)' : 'rgba(4, 22, 11, 0.84)';
    ctx.fill();
    ctx.restore();

    // 1.5. Active 50° mechanical scan wedge highlight
    if (isMech) {
      const mStart = -Math.PI / 2 + scanAz - halfAzRad;
      const mEnd = -Math.PI / 2 + scanAz + halfAzRad;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.arc(ox, oy, radius, mStart, mEnd);
      ctx.closePath();
      ctx.fillStyle = isSttPpi
        ? 'rgba(66, 46, 8, 0.36)'
        : isTwsAutoPpi
        ? 'rgba(8, 44, 52, 0.48)'
        : 'rgba(14, 54, 28, 0.52)';
      ctx.fill();
      ctx.strokeStyle = isSttPpi
        ? 'rgba(251, 191, 36, 0.88)'
        : isTwsAutoPpi
        ? 'rgba(56, 242, 255, 0.88)'
        : 'rgba(57, 255, 136, 0.88)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(ox + Math.cos(mStart) * radius, oy + Math.sin(mStart) * radius);
      ctx.moveTo(ox, oy);
      ctx.lineTo(ox + Math.cos(mEnd) * radius, oy + Math.sin(mEnd) * radius);
      ctx.stroke();
      ctx.restore();
    }

    // 2. Fluorescent green range arcs (25%, 50%, 75%, 100%)
    ctx.strokeStyle = 'rgba(34, 255, 102, 0.28)';
    ctx.lineWidth = 1;
    for (let k = 1; k <= 4; k++) {
      const r = (radius * k) / 4;
      ctx.beginPath();
      ctx.arc(ox, oy, r, startAng, endAng);
      ctx.stroke();
    }

    // 16km Pitbull reference arc
    if (16000 <= maxRange) {
      const pitR = (16000 / maxRange) * radius;
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.55)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(ox, oy, pitR, startAng, endAng);
      ctx.stroke();
      ctx.restore();
    }

    // 3. Outer gimbal cone boundary rays & boresight line
    ctx.strokeStyle = isMech ? 'rgba(34, 255, 102, 0.42)' : 'rgba(34, 255, 102, 0.78)';
    ctx.lineWidth = isMech ? 1.1 : 1.5;
    for (const sign of [-1, 1]) {
      const ang = -Math.PI / 2 + sign * scopeHalfAzRad;
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(ox + Math.cos(ang) * radius, oy + Math.sin(ang) * radius);
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(34, 255, 102, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(ox, oy - radius);
    ctx.stroke();

    // Sweep beam (full cone for AESA, 0.75s mechanical bar inside 50° wedge for Mechanical)
    let sweepAz: number;
    if (isMech) {
      const period = Math.max(0.25, rCfg.updateInterval || 0.75);
      const phase = (timeSec / period) % 2;
      const frac = phase <= 1 ? phase : 2 - phase;
      sweepAz = scanAz + (frac * 2 - 1) * halfAzRad;
    } else {
      sweepAz = Math.sin(timeSec * 4.8) * scopeHalfAzRad;
    }
    const sweepAng = -Math.PI / 2 + sweepAz;
    ctx.strokeStyle = isMech ? 'rgba(57, 255, 136, 0.55)' : 'rgba(57, 255, 136, 0.36)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(ox + Math.cos(sweepAng) * radius, oy + Math.sin(sweepAng) * radius);
    ctx.stroke();

    // 3.5. Left-side Target Elevation Scale (+75° / 0° / -75°) & Selected Target Elevation Caret (matching B-Scope!)
    const elTop = Math.max(32, oy - radius);
    const elBottom = oy + 6;
    const elMidY = (elTop + elBottom) * 0.5;
    const elHalfSpan = (elBottom - elTop) * 0.5 - 6;

    ctx.strokeStyle = 'rgba(34, 255, 102, 0.45)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(elRailX, elTop);
    ctx.lineTo(elRailX, elBottom);
    ctx.stroke();

    ctx.font = 'bold 9px monospace';
    ctx.strokeStyle = '#22ff66';
    ctx.lineWidth = 1.3;
    const elTicks: Array<{ label: string; y: number }> = [
      { label: '+75°', y: elMidY - elHalfSpan },
      { label: '  0°', y: elMidY },
      { label: '-75°', y: elMidY + elHalfSpan },
    ];
    for (const tk of elTicks) {
      ctx.beginPath();
      ctx.moveTo(elRailX - 7, tk.y);
      ctx.lineTo(elRailX, tk.y);
      ctx.stroke();
      this.drawPillText(tk.label, elRailX - 10, tk.y + 3, '#39ff88', 'right');
    }

    // Mechanical 10° elevation scan zone bracket on PPI left elevation rail
    if (isMech) {
      const elTopNorm = clamp((scanEl + halfElRad) / scopeHalfElRad, -1, 1);
      const elBotNorm = clamp((scanEl - halfElRad) / scopeHalfElRad, -1, 1);
      const yTop = elMidY - elTopNorm * elHalfSpan;
      const yBot = elMidY - elBotNorm * elHalfSpan;
      ctx.fillStyle = 'rgba(57, 255, 136, 0.32)';
      ctx.fillRect(elRailX - 8, yTop, 7, Math.max(4, yBot - yTop));
      ctx.strokeStyle = '#39ff88';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(elRailX - 8, yTop, 7, Math.max(4, yBot - yTop));
    }

    let selectedTrack = null;
    for (let t = 0; t < subject.tracks.length; t++) {
      if (
        subject.tracks[t].targetId === subject.selectedTargetId &&
        subject.tracks[t].isMissile === subject.selectedTargetIsMissile
      ) {
        selectedTrack = subject.tracks[t];
        break;
      }
    }
    if (selectedTrack) {
      const elNorm = clamp(selectedTrack.elRad / scopeHalfElRad, -1, 1);
      const elY = elMidY - elNorm * elHalfSpan;
      ctx.strokeStyle = selectedTrack.isMissile ? '#fde047' : '#55ff99';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(elRailX - 11, elY - 3);
      ctx.lineTo(elRailX - 2, elY - 3);
      ctx.moveTo(elRailX - 11, elY + 3);
      ctx.lineTo(elRailX - 2, elY + 3);
      ctx.stroke();
    }

    // 4. Autopilot Target Heading Indicator (飞控目标方位)
    const relCmd = wrapAngle(subject.targetHeading - subject.heading);
    const cmdCanvasAng = -Math.PI / 2 + relCmd;
    const rayR =
      Math.abs(relCmd) <= scopeHalfAzRad + 0.15
        ? radius
        : Math.min(radius * 0.42, h - oy - 14);
    const bugX = ox + Math.cos(cmdCanvasAng) * rayR;
    const bugY = oy + Math.sin(cmdCanvasAng) * rayR;

    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.90)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(bugX, bugY);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.translate(bugX, bugY);
    ctx.rotate(cmdCanvasAng + Math.PI / 2);
    ctx.fillStyle = '#facc15';
    ctx.strokeStyle = '#040e09';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(-5, 3);
    ctx.lineTo(5, 3);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    const project = (
      wx: number,
      wz: number
    ): { px: number; py: number; dist: number; az: number; rPix: number } => {
      const dx = wx - subject.pos.x;
      const dz = wz - subject.pos.z;
      const dist = Math.hypot(dx, dz);
      const worldAz = Math.atan2(dx, -dz);
      const relAz = wrapAngle(worldAz - subject.heading);
      const rPix = (dist / maxRange) * radius;
      const px = ox + Math.sin(relAz) * rPix;
      const py = oy - Math.cos(relAz) * rPix;
      return { px, py, dist, az: relAz, rPix };
    };

    // 5. Friendly aircraft
    for (let i = 0; i < aircraft.length; i++) {
      const ac = aircraft[i];
      if (ac.id === subject.id || ac.team !== subject.team || ac.lifeState !== 'ALIVE') continue;
      const p = project(ac.pos.x, ac.pos.z);
      if (p.rPix > radius * 1.02 || p.px < 6 || p.px > w - 6 || p.py < 6 || p.py > h - 6) continue;
      ctx.fillStyle = subject.team === 0 ? '#3333ff' : '#ff4d4f';
      ctx.beginPath();
      ctx.arc(p.px, p.py, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // 6. Own Fired Missiles
    for (let m = 0; m < missiles.length; m++) {
      const msl = missiles[m];
      if (!msl.active || msl.shooterId !== subject.id) continue;
      const mp = project(msl.pos.x, msl.pos.z);
      if (mp.px < 4 || mp.px > w - 4 || mp.py < 4 || mp.py > h - 4) continue;

      let tx: number | null = null;
      let tz: number | null = null;
      if (msl.guidance === 'ACTIVE') {
        if (msl.targetIsMissile && msl.targetId >= 0 && msl.targetId < missiles.length) {
          const tgtM = missiles[msl.targetId];
          tx = tgtM.pos.x;
          tz = tgtM.pos.z;
        } else if (!msl.targetIsMissile && msl.targetId >= 0 && msl.targetId < aircraft.length) {
          const tgt = aircraft[msl.targetId];
          tx = tgt.pos.x;
          tz = tgt.pos.z;
        }
      } else if (msl.guidance === 'DATALINK' || msl.guidance === 'IOG') {
        tx = msl.lastKnownPos.x + msl.lastKnownVel.x * msl.timeSinceUpdate;
        tz = msl.lastKnownPos.z + msl.lastKnownVel.z * msl.timeSinceUpdate;
      }

      if (tx !== null && tz !== null) {
        const tp = project(tx, tz);
        const ldx = tp.px - mp.px;
        const ldy = tp.py - mp.py;
        const lLen = Math.hypot(ldx, ldy);
        let endX = tp.px;
        let endY = tp.py;
        if (lLen > 1 && (endX < 6 || endX > w - 6 || endY < 6 || endY > h - 6)) {
          const maxLen = Math.min(lLen, radius * 0.9);
          endX = mp.px + (ldx / lLen) * maxLen;
          endY = mp.py + (ldy / lLen) * maxLen;
        }

        if (msl.guidance === 'ACTIVE') {
          ctx.save();
          ctx.setLineDash([]);
          ctx.strokeStyle = '#ff4757';
          ctx.lineWidth = 2.0;
          ctx.beginPath();
          ctx.moveTo(mp.px, mp.py);
          ctx.lineTo(endX, endY);
          ctx.stroke();
          ctx.restore();
        } else if (msl.guidance === 'DATALINK') {
          ctx.save();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = 'rgba(56, 242, 255, 0.45)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(ox, oy);
          ctx.lineTo(mp.px, mp.py);
          ctx.stroke();

          ctx.strokeStyle = '#38f2ff';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(mp.px, mp.py);
          ctx.lineTo(endX, endY);
          ctx.stroke();
          ctx.restore();
        } else {
          ctx.save();
          ctx.setLineDash([2, 3]);
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.65)';
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(mp.px, mp.py);
          ctx.lineTo(
            mp.px + (lLen > 1 ? (ldx / lLen) * Math.min(lLen, 22) : 0),
            mp.py + (lLen > 1 ? (ldy / lLen) * Math.min(lLen, 22) : 0)
          );
          ctx.stroke();
          ctx.restore();
        }
      }

      ctx.fillStyle =
        msl.guidance === 'ACTIVE'
          ? '#ff4757'
          : msl.guidance === 'DATALINK'
          ? '#38f2ff'
          : '#94a3b8';
      ctx.beginPath();
      ctx.arc(mp.px, mp.py, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#040e09';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }

    // 7. AESA TWS Enemy Tracks (Aircraft = ■ green, Enemy Missiles = ◆ amber/orange)
    for (let t = 0; t < subject.tracks.length; t++) {
      const tr = subject.tracks[t];
      const p = project(tr.x, tr.z);
      if (p.rPix > radius * 1.03 || p.px < 6 || p.px > w - 6 || p.py < 6 || p.py > h - 6) continue;

      const isSelected =
        tr.targetId === subject.selectedTargetId &&
        tr.isMissile === subject.selectedTargetIsMissile;
      const isMem = tr.memoryTimer > 0;
      const col = tr.isMissile
        ? isSelected
          ? '#fde047'
          : '#fb923c'
        : isSelected
        ? '#a7ffcb'
        : isMem
        ? 'rgba(250, 204, 21, 0.78)'
        : '#22ff66';

      const speedH = Math.hypot(tr.vx, tr.vz);
      if (speedH > 20) {
        const tgtWorldHdg = Math.atan2(tr.vx, -tr.vz);
        const relVecAng = wrapAngle(tgtWorldHdg - subject.heading);
        const vecLen = Math.min(15, (speedH / 600) * 13);
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(p.px, p.py);
        ctx.lineTo(p.px + Math.sin(relVecAng) * vecLen, p.py - Math.cos(relVecAng) * vecLen);
        ctx.stroke();
      }

      ctx.fillStyle = col;
      if (tr.isMissile) {
        const r = isSelected ? 4.2 : 3.2;
        ctx.beginPath();
        ctx.moveTo(p.px, p.py - r);
        ctx.lineTo(p.px + r, p.py);
        ctx.lineTo(p.px, p.py + r);
        ctx.lineTo(p.px - r, p.py);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillRect(p.px - 3.2, p.py - 3.2, 6.4, 6.4);
      }

      if (isSelected) {
        if (isSttPpi) {
          ctx.save();
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(ox, oy);
          ctx.lineTo(p.px, p.py);
          ctx.stroke();
          ctx.restore();
        }
        ctx.strokeStyle = isSttPpi ? '#fbbf24' : tr.isMissile ? '#fde047' : isTwsAutoPpi ? '#38f2ff' : '#55ff99';
        ctx.lineWidth = isSttPpi ? 2.2 : 1.8;
        ctx.strokeRect(p.px - 7.5, p.py - 7.5, 15, 15);
      }
    }

    // 8. Ownship triangle
    ctx.fillStyle = '#39ff88';
    ctx.strokeStyle = '#040e09';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(ox, oy - 7);
    ctx.lineTo(ox - 5.5, oy + 4.5);
    ctx.lineTo(ox + 5.5, oy + 4.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // 9. Labels
    let cmdDeg = Math.round(((subject.targetHeading * RAD2DEG) % 360 + 360) % 360);
    if (cmdDeg === 360) cmdDeg = 0;

    ctx.font = 'bold 10px monospace';
    this.drawPillText(`TWS ${subject.tracks.length}`, 10, 15, '#39ff88', 'left');
    if (isMech) {
      const azD = Math.round(scanAz * RAD2DEG);
      const elD = Math.round(scanEl * RAD2DEG);
      const modeTag = isSttPpi ? 'STT LOCK' : isTwsAutoPpi ? 'TWS-A' : 'MAN';
      const modeColor = isSttPpi ? '#fbbf24' : isTwsAutoPpi ? '#38f2ff' : '#7dffb3';
      this.drawPillText(
        isSttPpi
          ? `${modeTag} [C]`
          : `${modeTag} ${azD >= 0 ? '+' : ''}${azD}°/${elD >= 0 ? '+' : ''}${elD}° [C]`,
        ox,
        15,
        modeColor,
        'center'
      );
      this.drawPillText(`${Math.round(rCfg.halfAzDeg * 2)}°×${Math.round(rCfg.halfElDeg * 2)}°`, w - 10, 15, '#39ff88', 'right');
    } else {
      this.drawPillText(`▲ CMD ${cmdDeg.toString().padStart(3, '0')}°`, ox, 15, '#facc15', 'center');
      this.drawPillText('±75°', w - 10, 15, '#39ff88', 'right');
    }

    ctx.font = 'bold 9px monospace';
    this.drawPillText(t('radar.legendActive'), ox - 52, h - 6, '#ff4757', 'center');
    this.drawPillText(t('radar.legendDatalink'), ox + 52, h - 6, '#38f2ff', 'center');
  }
}
