import * as THREE from 'three';

/**
 * Crisp procedural Gemini 4-point sparkle logo texture (transparent background, signature blue-purple-pink gradient).
 */
export function createGeminiLogoTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 256);

  ctx.save();
  ctx.translate(128, 114);

  const r = 84;
  const traceStar = () => {
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.quadraticCurveTo(0, 0, r, 0);
    ctx.quadraticCurveTo(0, 0, 0, r);
    ctx.quadraticCurveTo(0, 0, -r, 0);
    ctx.quadraticCurveTo(0, 0, 0, -r);
    ctx.closePath();
  };

  traceStar();
  ctx.lineJoin = 'round';
  ctx.lineWidth = 9;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.stroke();

  const grad = ctx.createLinearGradient(-r, -r, r, r);
  grad.addColorStop(0, '#4285f4');
  grad.addColorStop(0.45, '#6366f1');
  grad.addColorStop(0.75, '#9b72cb');
  grad.addColorStop(1, '#f472b6');
  ctx.fillStyle = grad;
  ctx.fill();

  const core = ctx.createRadialGradient(0, 0, 2, 0, 0, 32);
  core.addColorStop(0, 'rgba(255, 255, 255, 0.9)');
  core.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = core;
  ctx.fill();

  ctx.restore();

  ctx.font = 'bold 30px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.strokeText('GEMINI', 128, 224);
  ctx.fillStyle = '#ffffff';
  ctx.fillText('GEMINI', 128, 224);

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 2;
  return tex;
}
