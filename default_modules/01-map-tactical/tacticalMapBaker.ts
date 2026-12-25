import mapConfig from './config.json';
import { getDefaultTerrainHeight } from './terrain';

/**
 * Pre-bake terrain elevation & river backdrop into an offscreen canvas so drawing
 * the tactical map every frame is nearly free.
 */
export function bakeDefaultTacticalMap(res = 256): HTMLCanvasElement {
  const off = document.createElement('canvas');
  off.width = res;
  off.height = res;
  const octx = off.getContext('2d')!;
  const img = octx.createImageData(res, res);
  const data = img.data;
  const half = mapConfig.mapHalfSize;
  const span = half * 2;

  for (let py = 0; py < res; py++) {
    const z = (py / (res - 1)) * span - half;
    for (let px = 0; px < res; px++) {
      const x = (px / (res - 1)) * span - half;
      const h = getDefaultTerrainHeight(x, z);
      const eastDry = Math.max(0, Math.min(1, (x + 5000) / 31000));

      let r: number;
      let g: number;
      let b: number;
      if (h <= 2.5 && Math.abs(x) < 18000) {
        r = 92;
        g = 148;
        b = 186;
      } else if (h < 260) {
        const tCol = eastDry * 0.65 + Math.max(0, Math.min(1, (h - 80) / 180)) * 0.35;
        r = Math.round(112 + (176 - 112) * tCol);
        g = Math.round(146 + (166 - 146) * tCol);
        b = Math.round(104 + (132 - 104) * tCol);
      } else if (h < 920) {
        const tCol = (h - 260) / 660;
        r = Math.round(156 + (142 - 156) * tCol);
        g = Math.round(148 + (138 - 148) * tCol);
        b = Math.round(132 + (134 - 132) * tCol);
      } else {
        const tCol = Math.min(1, (h - 920) / 480);
        r = Math.round(152 + (226 - 152) * tCol);
        g = Math.round(152 + (234 - 152) * tCol);
        b = Math.round(156 + (242 - 156) * tCol);
      }

      const idx = (py * res + px) * 4;
      data[idx] = Math.round(r * 0.66);
      data[idx + 1] = Math.round(g * 0.68);
      data[idx + 2] = Math.round(b * 0.72);
      data[idx + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return off;
}
