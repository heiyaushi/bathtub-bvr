interface HalftonePalette {
  dotColor: string;
}

const BUTTON_SELECTOR = '.primary-btn, .mega-btn, .custom-btn';
const GRID_STEP = 8;
const BASE_RADIUS = 1.15;
const MAX_RADIUS = 3.35;
const INFLUENCE_RADIUS = 72;

interface ButtonState {
  btn: HTMLButtonElement;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  dpr: number;
  targetX: number;
  targetY: number;
  curX: number;
  curY: number;
  targetStrength: number;
  curStrength: number;
  rafId: number;
  dotColor: string;
}

function getPalette(btn: HTMLButtonElement): HalftonePalette {
  if (btn.classList.contains('mega-btn')) {
    return { dotColor: 'rgba(127, 29, 29, 0.30)' };
  }
  if (btn.classList.contains('custom-btn')) {
    return { dotColor: 'rgba(49, 46, 129, 0.28)' };
  }
  return { dotColor: 'rgba(12, 74, 110, 0.28)' };
}

/**
 * Attach interactive proximity-growing halftone dot textures to all
 * `.primary-btn`, `.mega-btn`, and `.custom-btn` buttons using event delegation.
 * Only animates while a button is hovered or fading back to rest (zero idle CPU).
 */
export function initHalftoneButtons(): void {
  const states = new WeakMap<HTMLButtonElement, ButtonState>();

  const resizeCanvas = (st: ButtonState): void => {
    const rect = st.btn.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (st.width !== w || st.height !== h || st.dpr !== dpr) {
      st.width = w;
      st.height = h;
      st.dpr = dpr;
      st.canvas.width = Math.round(w * dpr);
      st.canvas.height = Math.round(h * dpr);
    }
  };

  const ensureState = (btn: HTMLButtonElement, initX: number, initY: number): ButtonState => {
    let st = states.get(btn);
    if (!st) {
      const canvas = document.createElement('canvas');
      canvas.className = 'halftone-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      const ctx = canvas.getContext('2d')!;
      st = {
        btn,
        canvas,
        ctx,
        width: 0,
        height: 0,
        dpr: 1,
        targetX: initX,
        targetY: initY,
        curX: initX,
        curY: initY,
        targetStrength: 0,
        curStrength: 0,
        rafId: 0,
        dotColor: getPalette(btn).dotColor,
      };
      states.set(btn, st);
    } else {
      st.dotColor = getPalette(btn).dotColor;
    }

    if (!st.canvas.isConnected) {
      // Insert before text nodes so the canvas stays strictly behind text
      btn.insertBefore(st.canvas, btn.firstChild);
    }
    return st;
  };

  const drawFrame = (st: ButtonState): void => {
    resizeCanvas(st);
    const { ctx, width, height, dpr, curX, curY, curStrength, dotColor } = st;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = dotColor;

    const invInf = 1 / INFLUENCE_RADIUS;
    const growRange = (MAX_RADIUS - BASE_RADIUS) * curStrength;
    const halfStep = GRID_STEP * 0.5;

    ctx.beginPath();
    let row = 0;
    for (let y = halfStep; y < height + GRID_STEP; y += GRID_STEP) {
      const xOffset = (row & 1) === 1 ? halfStep : 0;
      for (let x = halfStep + xOffset; x < width + GRID_STEP; x += GRID_STEP) {
        const dx = x - curX;
        const dy = y - curY;
        const dist = Math.hypot(dx, dy);
        let r = BASE_RADIUS;
        if (dist < INFLUENCE_RADIUS && growRange > 0.001) {
          const u = 1 - dist * invInf;
          // Smooth quadratic falloff: dots grow noticeably larger right under cursor
          r = BASE_RADIUS + growRange * u * u;
        }
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      row++;
    }
    ctx.fill();
  };

  const schedule = (st: ButtonState): void => {
    if (st.rafId !== 0) return;
    const tick = () => {
      st.rafId = 0;
      // If textContent wiped the canvas node, re-insert while animating
      if (!st.canvas.isConnected) {
        if (st.targetStrength > 0) {
          st.btn.insertBefore(st.canvas, st.btn.firstChild);
        } else {
          st.btn.classList.remove('halftone-live');
          return;
        }
      }

      st.curX += (st.targetX - st.curX) * 0.35;
      st.curY += (st.targetY - st.curY) * 0.35;
      st.curStrength += (st.targetStrength - st.curStrength) * 0.22;

      drawFrame(st);

      const distPos = Math.hypot(st.targetX - st.curX, st.targetY - st.curY);
      const distStr = Math.abs(st.targetStrength - st.curStrength);
      if (st.targetStrength === 0 && st.curStrength < 0.01) {
        st.curStrength = 0;
        st.btn.classList.remove('halftone-live');
        if (st.canvas.isConnected) st.canvas.remove();
        return;
      }
      if (distPos > 0.2 || distStr > 0.005 || st.targetStrength > 0) {
        st.rafId = requestAnimationFrame(tick);
      }
    };
    st.rafId = requestAnimationFrame(tick);
  };

  document.addEventListener(
    'pointerenter',
    (e) => {
      const target = e.target;
      if (!(target instanceof HTMLButtonElement) || !target.matches(BUTTON_SELECTOR)) return;
      const rect = target.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const st = ensureState(target, x, y);
      st.curX = x;
      st.curY = y;
      st.targetX = x;
      st.targetY = y;
      st.targetStrength = 1;
      target.classList.add('halftone-live');
      schedule(st);
    },
    true
  );

  document.addEventListener(
    'pointermove',
    (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const btn = target.closest<HTMLButtonElement>(BUTTON_SELECTOR);
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const st = ensureState(btn, x, y);
      st.targetX = x;
      st.targetY = y;
      st.targetStrength = 1;
      btn.classList.add('halftone-live');
      schedule(st);
    },
    true
  );

  document.addEventListener(
    'pointerleave',
    (e) => {
      const target = e.target;
      if (!(target instanceof HTMLButtonElement) || !target.matches(BUTTON_SELECTOR)) return;
      const st = states.get(target);
      if (!st) return;
      st.targetStrength = 0;
      schedule(st);
    },
    true
  );
}
