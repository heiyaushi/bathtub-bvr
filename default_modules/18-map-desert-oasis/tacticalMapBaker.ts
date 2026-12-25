import mapConfig from './config.json';
import { getDesertOasisTerrainHeight, getOasisLakeRadius } from './terrain';

export function bakeDesertOasisTacticalMap(res = 256): HTMLCanvasElement {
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
      const distC = Math.hypot(x, z);
      const lakeR = getOasisLakeRadius(x, z);
      const h = getDesertOasisTerrainHeight(x, z);

      let r: number;
      let g: number;
      let b: number;
      if (distC < lakeR) {
        const edge = distC / lakeR;
        r = Math.round(28 + (62 - 28) * edge);
        g = Math.round(134 + (192 - 134) * edge);
        b = Math.round(168 + (182 - 168) * edge);
      } else if (distC < lakeR + 5000) {
        const t = (distC - lakeR) / 5000;
        r = Math.round(78 + (214 - 78) * t);
        g = Math.round(142 + (184 - 142) * t);
        b = Math.round(76 + (128 - 76) * t);
      } else if (h < 180) {
        const t = Math.max(0, Math.min(1, h / 180));
        r = Math.round(202 + (232 - 202) * t);
        g = Math.round(168 + (196 - 168) * t);
        b = Math.round(112 + (142 - 112) * t);
      } else {
        const t = Math.min(1, (h - 180) / 240);
        r = Math.round(212 + (168 - 212) * t);
        g = Math.round(162 + (116 - 162) * t);
        b = Math.round(110 + (78 - 110) * t);
      }

      const idx = (py * res + px) * 4;
      data[idx] = Math.round(r * 0.78);
      data[idx + 1] = Math.round(g * 0.78);
      data[idx + 2] = Math.round(b * 0.78);
      data[idx + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return off;
}
