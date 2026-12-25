import * as THREE from 'three';

/**
 * Crisp procedural DeepSeek whale logo texture (transparent background, white outline so it pops on both team colors).
 */
export function createDeepSeekLogoTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 256);

  ctx.save();
  ctx.translate(128, 128);

  const traceWhale = () => {
    ctx.beginPath();
    ctx.moveTo(-88, 6);
    ctx.bezierCurveTo(-86, -42, -46, -68, 2, -62);
    ctx.bezierCurveTo(34, -58, 52, -36, 62, -16);
    ctx.bezierCurveTo(72, -34, 86, -46, 102, -48);
    ctx.bezierCurveTo(96, -24, 94, -10, 90, 0);
    ctx.bezierCurveTo(100, 12, 104, 28, 100, 44);
    ctx.bezierCurveTo(84, 38, 70, 26, 60, 14);
    ctx.bezierCurveTo(44, 52, 4, 68, -38, 58);
    ctx.bezierCurveTo(-68, 50, -89, 32, -88, 6);
    ctx.closePath();
  };

  traceWhale();
  ctx.lineJoin = 'round';
  ctx.lineWidth = 10;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.stroke();

  const grad = ctx.createLinearGradient(-88, -60, 100, 56);
  grad.addColorStop(0, '#4d6bfe');
  grad.addColorStop(0.55, '#3b5bff');
  grad.addColorStop(1, '#2563eb');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.ellipse(-28, -82, 7, 13, -0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(-8, -86, 6, 11, 0.25, 0, Math.PI * 2);
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(-22, 16);
  ctx.quadraticCurveTo(4, 36, 26, 24);
  ctx.quadraticCurveTo(8, 10, -22, 16);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(-50, -6, 8.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#0f172a';
  ctx.beginPath();
  ctx.arc(-52, -6, 4.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();

  ctx.font = 'bold 28px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.strokeText('DEEPSEEK', 128, 226);
  ctx.fillStyle = '#ffffff';
  ctx.fillText('DEEPSEEK', 128, 226);

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 2;
  return tex;
}
