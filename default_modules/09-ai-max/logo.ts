import * as THREE from 'three';

/**
 * Crisp procedural MAX apex chevron-crown emblem (gold-amber-cyan fusion gradient).
 */
export function createMaxLogoTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 256);

  ctx.save();
  ctx.translate(128, 112);

  const traceEmblem = () => {
    ctx.beginPath();
    ctx.moveTo(0, -86);
    ctx.lineTo(30, -24);
    ctx.lineTo(84, -44);
    ctx.lineTo(54, 24);
    ctx.lineTo(74, 68);
    ctx.lineTo(0, 42);
    ctx.lineTo(-74, 68);
    ctx.lineTo(-54, 24);
    ctx.lineTo(-84, -44);
    ctx.lineTo(-30, -24);
    ctx.closePath();
  };

  traceEmblem();
  ctx.lineJoin = 'round';
  ctx.lineWidth = 10;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.stroke();

  const grad = ctx.createLinearGradient(-84, -86, 84, 72);
  grad.addColorStop(0, '#fbbf24');
  grad.addColorStop(0.5, '#f59e0b');
  grad.addColorStop(1, '#38bdf8');
  ctx.fillStyle = grad;
  ctx.fill();

  const core = ctx.createRadialGradient(0, -8, 4, 0, -8, 42);
  core.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
  core.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = core;
  ctx.fill();

  ctx.restore();

  ctx.font = 'bold 34px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 5;
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.78)';
  ctx.strokeText('MAX', 128, 224);
  ctx.fillStyle = '#fef08a';
  ctx.fillText('MAX', 128, 224);

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 2;
  return tex;
}
