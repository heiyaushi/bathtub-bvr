import { AI_CANCEL_HOLD_DURATION, RTB_CANCEL_HOLD_DURATION } from '../core/constants';

export interface InputCallbacks {
  onCycleTarget: (dir: -1 | 1) => void;
  onFireTap: () => void;
  onRightClickDown?: () => void;
  onSelectWeapon?: (weapon: 'ARM1D' | 'IRS1M' | 'TOGGLE') => void;
  onToggleRadarRange: () => void;
  onToggleRadarMode: () => void;
  onToggleRadarMissiles: () => void;
  onCycleMechRadarMode?: () => void;
  onToggleMap: () => void;
  onShortPressI: () => void;
  onTogglePause: () => void;
  onToggleSilentPause?: () => void;
  onToggleHideUi?: () => void;
  onToggleControlHint?: () => void;
  onPointerLockLost?: () => void;
  onShortPressJ: () => void;
  onPressU: () => void;
  onSwitchSpectateTeam: () => void;
  onReplaySeek?: (deltaSec: number) => void;
  onMouseMove: (dx: number, dy: number) => void;
}

const ESC_UNLOCK_DEBOUNCE_MS = 250;
const ESC_RESUME_UNLOCK_GRACE_MS = 250;
const POINTER_LOCK_COOLDOWN_MS = 1350;
const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'range',
  'file',
  'color',
]);

export class InputManager {
  public keys = new Set<string>();
  public tabHeld = false;
  public jHoldTime = 0;
  public jActionConsumed = false;
  public iHoldTime = 0;
  public iActionConsumed = false;
  public spaceHoldTime = 0;
  public rightMouseHeld = false;
  public pointerLocked = false;
  private wantPointerLock = false;
  private suppressUnlockPause = false;
  private lockRequestInFlight = false;
  private handlingEscapeKey = false;
  private lastUserUnlockAt = -Infinity;
  private lastUnlockPauseAt = -Infinity;
  private lastEscapeResumeAt = -Infinity;
  private lastWheelSwitchAt = -Infinity;
  private retryLockTimer: ReturnType<typeof setTimeout> | null = null;
  private escapeLockTimer: ReturnType<typeof setTimeout> | null = null;
  private dragging = false;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private enabled = false;
  private cameraLookOnly = false;
  private pointerLockAllowed = true;
  private windowFocused = true;

  private canvas: HTMLCanvasElement;
  private cb: InputCallbacks;

  constructor(canvas: HTMLCanvasElement, cb: InputCallbacks) {
    this.canvas = canvas;
    this.cb = cb;

    window.addEventListener('keydown', this.onKeyDown, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('focus', this.onFocus);

    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    document.addEventListener('pointerlockerror', this.onPointerLockError);
    window.addEventListener('pointerdown', this.onWindowPointerAct);
    window.addEventListener('mousedown', this.onWindowPointerAct);
    window.addEventListener('click', this.onWindowPointerAct);
    window.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('wheel', this.onWheel, { passive: true });
    canvas.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onMouseMove);
  }

  public dispose(): void {
    this.clearTimers();
    window.removeEventListener('keydown', this.onKeyDown, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('focus', this.onFocus);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    document.removeEventListener('pointerlockerror', this.onPointerLockError);
    window.removeEventListener('pointerdown', this.onWindowPointerAct);
    window.removeEventListener('mousedown', this.onWindowPointerAct);
    window.removeEventListener('click', this.onWindowPointerAct);
    window.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('mousemove', this.onMouseMove);
  }

  public setPointerLockAllowed(allowed: boolean): void {
    this.pointerLockAllowed = allowed;
    if (!allowed) {
      this.releasePointerLock();
    }
  }

  public setCameraLookOnly(active: boolean): void {
    this.cameraLookOnly = active;
    if (active) {
      if (this.pointerLockAllowed) {
        this.wantPointerLock = true;
      }
    } else {
      this.dragging = false;
    }
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.wantPointerLock = false;
      this.clearTimers();
      this.keys.clear();
      this.tabHeld = false;
      this.jHoldTime = 0;
      this.jActionConsumed = false;
      this.iHoldTime = 0;
      this.iActionConsumed = false;
      this.spaceHoldTime = 0;
      this.rightMouseHeld = false;
      this.dragging = false;
    }
  }

  public requestPointerLock(): void {
    if (!this.pointerLockAllowed) return;
    this.wantPointerLock = true;
    if (this.handlingEscapeKey) {
      // Never call requestPointerLock() synchronously inside keydown('Escape'):
      // Firefox's system-group Escape handler runs right after our listener and immediately
      // exits the newly acquired lock, which would trigger onPointerLockLost and re-open the pause menu.
      this.lastEscapeResumeAt = performance.now();
      this.clearEscapeLockTimer();
      this.escapeLockTimer = setTimeout(() => {
        this.escapeLockTimer = null;
        this.tryAcquirePointerLock();
      }, 0);
      return;
    }
    this.tryAcquirePointerLock(true);
  }

  public releasePointerLock(): void {
    this.wantPointerLock = false;
    this.clearTimers();
    if (this.pointerLocked || document.pointerLockElement) {
      this.suppressUnlockPause = true;
      if (document.pointerLockElement && document.exitPointerLock) {
        document.exitPointerLock();
      }
    }
  }

  private clearEscapeLockTimer(): void {
    if (this.escapeLockTimer !== null) {
      clearTimeout(this.escapeLockTimer);
      this.escapeLockTimer = null;
    }
  }

  private clearRetryTimer(): void {
    if (this.retryLockTimer !== null) {
      clearTimeout(this.retryLockTimer);
      this.retryLockTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearRetryTimer();
    this.clearEscapeLockTimer();
  }

  private scheduleCooldownRetry(): void {
    const allowLook = this.enabled || this.cameraLookOnly;
    if (!this.wantPointerLock || !allowLook || this.tabHeld || this.pointerLocked) return;
    if (this.retryLockTimer !== null) return;
    const elapsed = performance.now() - this.lastUserUnlockAt;
    if (elapsed >= POINTER_LOCK_COOLDOWN_MS) return;
    const delay = Math.max(80, Math.ceil(POINTER_LOCK_COOLDOWN_MS - elapsed) + 40);
    this.retryLockTimer = setTimeout(() => {
      this.retryLockTimer = null;
      this.tryAcquirePointerLock();
    }, delay);
  }

  private tryAcquirePointerLock(force = false): void {
    const allowLook = this.enabled || this.cameraLookOnly;
    if (!this.wantPointerLock || !allowLook || this.tabHeld) return;
    if (document.pointerLockElement === this.canvas) {
      this.pointerLocked = true;
      this.lockRequestInFlight = false;
      this.clearRetryTimer();
      return;
    }
    if ((!force && this.lockRequestInFlight) || !this.canvas.requestPointerLock) return;

    this.lockRequestInFlight = true;
    try {
      const res = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (res && typeof res.then === 'function') {
        res.then(
          () => {
            this.lockRequestInFlight = false;
          },
          () => {
            this.lockRequestInFlight = false;
            this.scheduleCooldownRetry();
          }
        );
      } else {
        this.lockRequestInFlight = false;
      }
    } catch {
      this.lockRequestInFlight = false;
      this.scheduleCooldownRetry();
    }
  }

  private onPointerLockError = (): void => {
    this.lockRequestInFlight = false;
    this.scheduleCooldownRetry();
  };

  private onPointerLockChange = (): void => {
    const wasLocked = this.pointerLocked;
    this.pointerLocked = document.pointerLockElement === this.canvas;
    this.lockRequestInFlight = false;

    if (this.pointerLocked) {
      this.clearRetryTimer();
      this.suppressUnlockPause = false;
      // Guard against an async requestPointerLock() resolving after the game already paused or disabled input
      if (!this.wantPointerLock || (!this.enabled && !this.cameraLookOnly) || this.tabHeld) {
        if (document.exitPointerLock) {
          this.suppressUnlockPause = true;
          document.exitPointerLock();
        }
      }
      return;
    }

    if (wasLocked && !this.pointerLocked) {
      if (this.suppressUnlockPause) {
        this.suppressUnlockPause = false;
        // If resume happened while an earlier exitPointerLock() was still in-flight, re-acquire immediately
        if (this.wantPointerLock && (this.enabled || this.cameraLookOnly) && !this.tabHeld) {
          this.tryAcquirePointerLock();
        }
        return;
      }

      const now = performance.now();
      // If Firefox's Escape handling cancelled a lock right after resuming via Escape,
      // don't bounce the pause menu back open; keep wantPointerLock armed for the next gesture.
      if (now - this.lastEscapeResumeAt < ESC_RESUME_UNLOCK_GRACE_MS) {
        return;
      }

      this.lastUserUnlockAt = now;
      // Do not auto-pause when pointer lock is lost because the user switched tabs or apps
      // (page hidden or window unfocused); keep wantPointerLock armed so the next gesture reclaims it.
      if (
        document.hidden ||
        !this.windowFocused ||
        (typeof document.hasFocus === 'function' && !document.hasFocus())
      ) {
        return;
      }
      // Browser intercepts Escape to exit pointer lock (sometimes without firing keydown,
      // and sometimes firing both pointerlockchange and keydown('Escape')).
      // Auto-pause here and record timestamp so a duplicate keydown('Escape') won't immediately unpause.
      if (this.enabled && !this.tabHeld) {
        this.lastUnlockPauseAt = now;
        this.cb.onPointerLockLost?.();
      }
    } else if (this.suppressUnlockPause) {
      this.suppressUnlockPause = false;
      if (this.wantPointerLock && (this.enabled || this.cameraLookOnly) && !this.tabHeld) {
        this.tryAcquirePointerLock();
      }
    }
  };

  private onWindowPointerAct = (e: Event): void => {
    const allowLook = this.enabled || this.cameraLookOnly;
    if (!allowLook || !this.wantPointerLock || this.tabHeld || this.pointerLocked) return;
    if (
      e.target instanceof HTMLElement &&
      e.target.closest('button, input, select, textarea, a')
    ) {
      return;
    }
    this.tryAcquirePointerLock(true);
  };

  private onContextMenu = (e: MouseEvent): void => {
    if (this.enabled) {
      e.preventDefault();
    }
  };

  private onWheel = (): void => {
    if (!this.enabled) return;
    const now = performance.now();
    if (now - this.lastWheelSwitchAt < 120) return;
    this.lastWheelSwitchAt = now;
    this.cb.onSelectWeapon?.('TOGGLE');
  };

  private onMouseDown = (e: MouseEvent): void => {
    const allowLook = this.enabled || this.cameraLookOnly;
    if (!allowLook) return;
    if (e.button === 0) {
      this.requestPointerLock();
      this.dragging = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    } else if (e.button === 2 && this.enabled) {
      this.rightMouseHeld = true;
      this.cb.onRightClickDown?.();
    }
  };

  private onMouseUp = (e: MouseEvent): void => {
    if (e.button === 2) {
      this.rightMouseHeld = false;
    } else {
      this.dragging = false;
    }
  };

  private onMouseMove = (e: MouseEvent): void => {
    if (!this.enabled && !this.cameraLookOnly) return;
    if (this.pointerLocked) {
      this.cb.onMouseMove(e.movementX, e.movementY);
    } else if (this.dragging) {
      const dx = e.clientX - this.lastMouseX;
      const dy = e.clientY - this.lastMouseY;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      this.cb.onMouseMove(dx, dy);
    }
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.code === 'Escape' || e.key === 'Escape') {
      e.preventDefault();
      if (e.repeat) return;
      // Suppress duplicate Escape keydown dispatched alongside pointerlockchange on the same keypress
      if (performance.now() - this.lastUnlockPauseAt < ESC_UNLOCK_DEBOUNCE_MS) {
        return;
      }
      if (this.pointerLocked || document.pointerLockElement === this.canvas) {
        this.lastUserUnlockAt = performance.now();
      }
      this.handlingEscapeKey = true;
      try {
        this.cb.onTogglePause();
      } finally {
        this.handlingEscapeKey = false;
      }
      return;
    }

    const targetEl = e.target instanceof HTMLElement ? e.target : null;
    const typedEl = targetEl
      ? (targetEl.closest('input, textarea, select') as (HTMLElement & { type?: string }) | null)
      : null;
    const isTyping =
      typedEl !== null && !NON_TEXT_INPUT_TYPES.has((typedEl.type ?? '').toLowerCase());

    if (e.code === 'F1' || e.key === 'F1') {
      e.preventDefault();
      if (!e.repeat) {
        this.cb.onToggleHideUi?.();
      }
      return;
    }

    if (e.code === 'KeyP' && !isTyping) {
      if (!e.repeat) {
        this.cb.onToggleSilentPause?.();
      }
      return;
    }

    if ((e.code === 'Slash' || e.code === 'NumpadDivide' || e.key === '/') && !isTyping) {
      e.preventDefault();
      if (!e.repeat) {
        this.cb.onToggleControlHint?.();
      }
      return;
    }

    if (!this.enabled) return;

    if (e.code === 'Tab') {
      e.preventDefault();
      if (!this.tabHeld) {
        this.tabHeld = true;
        this.releasePointerLock();
      }
      return;
    }

    // Reclaim pointer lock on any valid user-activation game key if an Escape-resume or cooldown blocked it
    if (!e.repeat && this.wantPointerLock && !this.tabHeld && !this.pointerLocked) {
      this.tryAcquirePointerLock(true);
    }

    if (
      e.code === 'Space' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      e.preventDefault();
      if (e.code === 'Space' && !e.repeat) {
        this.cb.onFireTap();
      }
    }

    if (!e.repeat) {
      if (e.code === 'KeyQ') this.cb.onCycleTarget(-1);
      else if (e.code === 'KeyE') this.cb.onCycleTarget(1);
      else if (e.code === 'KeyF') this.cb.onSelectWeapon?.('TOGGLE');
      else if (e.code === 'Digit1') this.cb.onSelectWeapon?.('ARM1D');
      else if (e.code === 'Digit2') this.cb.onSelectWeapon?.('IRS1M');
      else if (e.code === 'KeyR') this.cb.onToggleRadarRange();
      else if (e.code === 'KeyB') this.cb.onToggleRadarMode();
      else if (e.code === 'KeyC') this.cb.onCycleMechRadarMode?.();
      else if (e.code === 'KeyN') this.cb.onToggleRadarMissiles();
      else if (e.code === 'KeyM') this.cb.onToggleMap();
      else if (e.code === 'KeyU') this.cb.onPressU();
      else if (e.code === 'KeyT') this.cb.onSwitchSpectateTeam();
      else if (e.code === 'ArrowLeft') this.cb.onReplaySeek?.(-5);
      else if (e.code === 'ArrowRight') this.cb.onReplaySeek?.(5);
      else if (e.code === 'KeyI') {
        this.iHoldTime = 0;
        this.iActionConsumed = false;
      } else if (e.code === 'KeyJ') {
        this.jHoldTime = 0;
        this.jActionConsumed = false;
      }
    }

    this.keys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'Escape' || e.key === 'Escape') {
      this.lastUnlockPauseAt = -Infinity;
      return;
    }
    if (e.code === 'Tab') {
      const wasHeld = this.tabHeld;
      this.tabHeld = false;
      if (wasHeld && this.enabled) {
        this.requestPointerLock();
      }
    }
    if (e.code === 'KeyI') {
      if (this.enabled && !this.iActionConsumed && this.iHoldTime < AI_CANCEL_HOLD_DURATION) {
        this.cb.onShortPressI();
      }
      this.iHoldTime = 0;
      this.iActionConsumed = false;
    }
    if (e.code === 'KeyJ') {
      if (this.enabled && !this.jActionConsumed && this.jHoldTime < RTB_CANCEL_HOLD_DURATION) {
        this.cb.onShortPressJ();
      }
      this.jHoldTime = 0;
      this.jActionConsumed = false;
    }
    if (e.code === 'Space') {
      this.spaceHoldTime = 0;
    }
    this.keys.delete(e.code);
  };

  private onFocus = (): void => {
    this.windowFocused = true;
  };

  private onBlur = (): void => {
    this.windowFocused = false;
    this.keys.clear();
    this.tabHeld = false;
    this.jHoldTime = 0;
    this.jActionConsumed = false;
    this.iHoldTime = 0;
    this.iActionConsumed = false;
    this.spaceHoldTime = 0;
    this.rightMouseHeld = false;
    this.dragging = false;
  };
}
