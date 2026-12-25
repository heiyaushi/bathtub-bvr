import { RAD2DEG, wrapAngle } from '../core/math';
import type { Aircraft } from '../core/types';
import { t } from '../i18n';

/**
 * Bottom-left circular RWR (Radar Warning Receiver) — Fluorescent Green on Dark Black CRT style.
 * Highlights 3-9 notch reference lines (90° left/right), actual nose heading, autopilot target heading,
 * and renders SEARCH, MSL, and SAM threats.
 */
export class RWRDisplay {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
  }

  public draw(subject: Aircraft, timeSec: number): void {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const maxR = w * 0.44;

    ctx.clearRect(0, 0, w, h);

    // Concentric fluorescent green rings
    ctx.strokeStyle = 'rgba(34, 255, 102, 0.30)';
    ctx.lineWidth = 1;
    for (const frac of [0.33, 0.66, 1.0]) {
      ctx.beginPath();
      ctx.arc(cx, cy, maxR * frac, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 3-9 Notch reference axis (horizontal 90° left & right)
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(57, 255, 136, 0.48)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(cx - maxR, cy);
    ctx.lineTo(cx + maxR, cy);
    ctx.stroke();
    ctx.restore();

    // Actual Nose Heading Line (实际机头指向 — 12 o'clock boresight ray + top lubber arrow)
    ctx.strokeStyle = 'rgba(56, 242, 255, 0.62)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 8);
    ctx.lineTo(cx, cy - maxR);
    ctx.stroke();

    // Clock ticks
    ctx.strokeStyle = 'rgba(34, 255, 102, 0.68)';
    for (let k = 0; k < 12; k++) {
      const a = (k * Math.PI) / 6;
      const inner = k % 3 === 0 ? maxR - 8 : maxR - 4;
      ctx.beginPath();
      ctx.moveTo(cx + Math.sin(a) * inner, cy - Math.cos(a) * inner);
      ctx.lineTo(cx + Math.sin(a) * maxR, cy - Math.cos(a) * maxR);
      ctx.stroke();
    }

    // Actual Nose Heading lubber pointer at 12 o'clock (cyan-green)
    ctx.fillStyle = '#38f2ff';
    ctx.strokeStyle = '#040e09';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, cy - maxR - 5);
    ctx.lineTo(cx - 4.5, cy - maxR + 3);
    ctx.lineTo(cx + 4.5, cy - maxR + 3);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Autopilot Target Heading (飞控目标航向 — amber dashed ray + outer triangle bug around full 360°)
    const relCmd = wrapAngle(subject.targetHeading - subject.heading);
    const cmdX = cx + Math.sin(relCmd) * maxR;
    const cmdY = cy - Math.cos(relCmd) * maxR;

    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.90)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cmdX, cmdY);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.translate(cmdX, cmdY);
    ctx.rotate(relCmd);
    ctx.fillStyle = '#facc15';
    ctx.strokeStyle = '#040e09';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, -6);
    ctx.lineTo(-4.5, 3);
    ctx.lineTo(4.5, 3);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Label 3-9 notch zones & compact heading readout near top
    let hdgDeg = Math.round(((subject.heading * RAD2DEG) % 360 + 360) % 360);
    if (hdgDeg === 360) hdgDeg = 0;

    ctx.fillStyle = '#39ff88';
    ctx.font = 'bold 10px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('9', cx - maxR + 12, cy - 4);
    ctx.fillText('3', cx + maxR - 12, cy - 4);

    ctx.fillStyle = '#38f2ff';
    ctx.font = 'bold 9px monospace';
    ctx.fillText(`${hdgDeg.toString().padStart(3, '0')}°`, cx, cy - maxR + 14);

    // Ownship directional nose chevron in center (shows actual nose pointing straight up)
    ctx.fillStyle = '#38f2ff';
    ctx.strokeStyle = '#040e09';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 7);
    ctx.lineTo(cx - 5, cy + 4.5);
    ctx.lineTo(cx, cy + 2);
    ctx.lineTo(cx + 5, cy + 4.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    const flash = Math.sin(timeSec * 22) > 0;

    // Plot RWR contacts in 3 layers:
    // 0: passive SEARCH dots, 1: enemy airborne radar lock (dashed line + R), 2: urgent MSL/SAM (solid line)
    const contacts = subject.rwrContacts;
    let hasRadarLock = false;
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < contacts.length; i++) {
        const c = contacts[i];
        const isUrgent = c.type === 'MSL' || c.type === 'SAM';
        const isLock = !isUrgent && Boolean(c.isRadarLock);
        if (isLock) hasRadarLock = true;

        const layer = isUrgent ? 2 : isLock ? 1 : 0;
        if (layer !== pass) continue;

        const rFrac = isUrgent
          ? 0.28 + (1 - c.signalStrength) * 0.56
          : isLock
          ? 0.50 + (1 - c.signalStrength) * 0.36
          : 0.72 + (1 - c.signalStrength) * 0.22;
        const r = maxR * rFrac;
        const px = cx + Math.sin(c.bearingRad) * r;
        const py = cy - Math.cos(c.bearingRad) * r;

        if (layer === 0) {
          ctx.fillStyle = '#22ff66';
          ctx.beginPath();
          ctx.arc(px, py, 2.8, 0, Math.PI * 2);
          ctx.fill();
        } else if (layer === 1) {
          // Enemy airborne radar lock: fluorescent green dashed line from center to emitter
          const col = '#39ff88';
          ctx.save();
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = 'rgba(57, 255, 136, 0.9)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(px, py);
          ctx.stroke();
          ctx.restore();

          ctx.fillStyle = '#040e09';
          ctx.beginPath();
          ctx.arc(px, py, 6.8, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = col;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(px, py, 6.8, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = col;
          ctx.font = 'bold 9px monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('R', px, py + 0.5);
        } else {
          const col = c.type === 'SAM' ? '#ffb020' : flash ? '#ff3b4e' : '#ff9ca6';
          ctx.strokeStyle = col;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(px, py);
          ctx.stroke();

          ctx.fillStyle = '#040e09';
          ctx.beginPath();
          ctx.arc(px, py, 8.5, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = col;
          ctx.lineWidth = 1.7;
          ctx.beginPath();
          ctx.arc(px, py, 8.5, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = col;
          ctx.font = 'bold 10px monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(c.type === 'SAM' ? 'S' : 'M', px, py + 0.5);
        }
      }
    }

    ctx.textBaseline = 'alphabetic';
    if (subject.hasMissileWarning) {
      ctx.fillStyle = flash ? '#ff3b4e' : '#ff9ca6';
      ctx.font = 'bold 11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(t('rwr.mslLock'), cx, h - 10);
    } else if (subject.hasSamWarning) {
      ctx.fillStyle = '#ffb020';
      ctx.font = 'bold 11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(t('rwr.samLock'), cx, h - 10);
    } else if (hasRadarLock) {
      ctx.fillStyle = '#39ff88';
      ctx.font = 'bold 11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(t('rwr.rdrLock'), cx, h - 10);
    }
  }
}
