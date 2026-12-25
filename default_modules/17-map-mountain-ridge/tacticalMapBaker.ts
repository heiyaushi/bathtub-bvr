import mapConfig from './config.json';
import { getMountainRidgeTerrainHeight } from './terrain';

export function bakeMountainRidgeTacticalMap(res = 256): HTMLCanvasElement {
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
      const h = getMountainRidgeTerrainHeight(x, z);

      let r: number;
      let g: number;
      let b: number;
      if (h < 320) {
        const t = Math.max(0, Math.min(1, h / 320));
        r = Math.round(102 + (148 - 102) * t);
        g = Math.round(142 + (148 - 142) * t);
        b = Math.round(98 + (120 - 98) * t);
      } else if (h < 1200) {
        const t = (h - 320) / 880;
        r = Math.round(148 + (112 - 148) * t);
        g = Math.round(148 + (116 - 148) * t);
        b = Math.round(120 + (124 - 120) * t);
      } else if (h < 1950) {
        const t = (h - 1200) / 750;
        r = Math.round(112 + (88 - 112) * t);
        g = Math.round(116 + (94 - 116) * t);
        b = Math.round(124 + (108 - 124) * t);
      } else {
        const t = Math.min(1, (h - 1950) / 900);
        r = Math.round(165 + (242 - 165) * t);
        g = Math.round(176 + (246 - 176) * t);
        b = Math.round(190 + (252 - 190) * t);
      }

      const idx = (py * res + px) * 4;
      data[idx] = Math.round(r * 0.72);
      data[idx + 1] = Math.round(g * 0.74);
      data[idx + 2] = Math.round(b * 0.78);
      data[idx + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return off;
}
