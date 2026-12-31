import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InputManager, type InputCallbacks } from '../src/input/inputManager';

type Listener = (ev: any) => void;

class MockEventTarget {
  private listeners = new Map<string, Set<Listener>>();

  addEventListener(type: string, cb: Listener): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(cb);
  }

  removeEventListener(type: string, cb: Listener): void {
    this.listeners.get(type)?.delete(cb);
  }

  dispatch(type: string, event: any = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const cb of [...set]) {
      cb(event);
    }
  }
}

function makeCallbacks(overrides: Partial<InputCallbacks> = {}): InputCallbacks {
  return {
    onCycleTarget: vi.fn(),
    onFireTap: vi.fn(),
    onRightClickDown: vi.fn(),
    onSelectWeapon: vi.fn(),
    onToggleRadarRange: vi.fn(),
    onToggleRadarMode: vi.fn(),
    onToggleRadarMissiles: vi.fn(),
    onToggleMap: vi.fn(),
    onShortPressI: vi.fn(),
    onTogglePause: vi.fn(),
    onToggleSilentPause: vi.fn(),
    onToggleHideUi: vi.fn(),
    onToggleControlHint: vi.fn(),
    onPointerLockLost: vi.fn(),
    onShortPressJ: vi.fn(),
    onPressU: vi.fn(),
    onSwitchSpectateTeam: vi.fn(),
    onMouseMove: vi.fn(),
    ...overrides,
  };
}

function makeKeyEvent(code: string, extra: Partial<KeyboardEvent> = {}) {
  return {
    code,
    key: code === 'Escape' ? 'Escape' : code,
    repeat: false,
    preventDefault: vi.fn(),
    ...extra,
  };
}

describe('InputManager Escape / Pause / PointerLock state machine', () => {
  let mockWindow: MockEventTarget;
  let mockDocument: MockEventTarget & {
    pointerLockElement: unknown;
    exitPointerLock: ReturnType<typeof vi.fn>;
  };
  let mockCanvas: MockEventTarget & {
    requestPointerLock: ReturnType<typeof vi.fn>;
  };
  let origWindow: unknown;
  let origDocument: unknown;
  let origHTMLElement: unknown;

  beforeEach(() => {
    vi.useFakeTimers();
    origWindow = (globalThis as any).window;
    origDocument = (globalThis as any).document;
    origHTMLElement = (globalThis as any).HTMLElement;

    mockWindow = new MockEventTarget();
    mockCanvas = Object.assign(new MockEventTarget(), {
      requestPointerLock: vi.fn(),
    });
    mockDocument = Object.assign(new MockEventTarget(), {
      pointerLockElement: null as unknown,
      exitPointerLock: vi.fn(),
    });

    (globalThis as any).window = mockWindow;
    (globalThis as any).document = mockDocument;
    (globalThis as any).HTMLElement = class MockHTMLElement {};
  });

  afterEach(() => {
    vi.useRealTimers();
    (globalThis as any).window = origWindow;
    (globalThis as any).document = origDocument;
    (globalThis as any).HTMLElement = origHTMLElement;
  });

  it('suppresses duplicate Escape keydown right after pointerlockchange unlock (prevents flash-close)', () => {
    let paused = false;
    let input!: InputManager;
    const setPaused = (next: boolean) => {
      paused = next;
      input.setEnabled(!paused);
      if (paused) input.releasePointerLock();
      else input.requestPointerLock();
    };

    input = new InputManager(
      mockCanvas as unknown as HTMLCanvasElement,
      makeCallbacks({
        onTogglePause: () => setPaused(!paused),
        onPointerLockLost: () => {
          if (!paused) setPaused(true);
        },
      })
    );

    // Start playing with pointer locked
    input.setEnabled(true);
    input.requestPointerLock();
    mockDocument.pointerLockElement = mockCanvas;
    mockDocument.dispatch('pointerlockchange');
    expect(input.pointerLocked).toBe(true);

    // Browser exits pointer lock on Escape AND also dispatches keydown('Escape') 10ms later
    mockDocument.pointerLockElement = null;
    mockDocument.dispatch('pointerlockchange');
    expect(paused).toBe(true);

    vi.advanceTimersByTime(10);
    mockWindow.dispatch('keydown', makeKeyEvent('Escape'));
    expect(paused).toBe(true); // Must stay paused!

    // Pressing Escape again after debounce cleanly closes pause menu
    vi.advanceTimersByTime(300);
    mockWindow.dispatch('keydown', makeKeyEvent('Escape'));
    expect(paused).toBe(false);

    input.dispose();
  });

  it('defers requestPointerLock out of keydown(Escape) so Firefox Escape handler cannot bounce pause menu open', () => {
    let paused = true;
    let input!: InputManager;
    const setPaused = (next: boolean) => {
      paused = next;
      input.setEnabled(!paused);
      if (paused) input.releasePointerLock();
      else input.requestPointerLock();
    };

    input = new InputManager(
      mockCanvas as unknown as HTMLCanvasElement,
      makeCallbacks({
        onTogglePause: () => setPaused(!paused),
        onPointerLockLost: () => {
          if (!paused) setPaused(true);
        },
      })
    );

    // User presses Escape while paused -> closes menu, must NOT call requestPointerLock synchronously
    mockWindow.dispatch('keydown', makeKeyEvent('Escape'));
    expect(paused).toBe(false);
    expect(mockCanvas.requestPointerLock).not.toHaveBeenCalled();

    // After macrotask yields past Firefox's Escape handler, deferred requestPointerLock runs
    vi.advanceTimersByTime(1);
    expect(mockCanvas.requestPointerLock).toHaveBeenCalledTimes(1);

    // Even if Firefox still drops the lock within the 250ms grace window, pause menu must NOT re-open
    mockDocument.pointerLockElement = mockCanvas;
    mockDocument.dispatch('pointerlockchange');
    vi.advanceTimersByTime(20);
    mockDocument.pointerLockElement = null;
    mockDocument.dispatch('pointerlockchange');
    expect(paused).toBe(false);

    // Next click/key immediately reclaims pointer lock
    mockCanvas.requestPointerLock.mockClear();
    mockWindow.dispatch('mousedown', { target: mockCanvas });
    expect(mockCanvas.requestPointerLock).toHaveBeenCalledTimes(1);

    input.dispose();
  });

  it('clears unlock-pause debounce on keyup(Escape) so a deliberate fast second Escape closes immediately', () => {
    let paused = false;
    let input!: InputManager;
    const setPaused = (next: boolean) => {
      paused = next;
      input.setEnabled(!paused);
      if (paused) input.releasePointerLock();
      else input.requestPointerLock();
    };

    input = new InputManager(
      mockCanvas as unknown as HTMLCanvasElement,
      makeCallbacks({
        onTogglePause: () => setPaused(!paused),
        onPointerLockLost: () => {
          if (!paused) setPaused(true);
        },
      })
    );

    input.setEnabled(true);
    input.requestPointerLock();
    mockDocument.pointerLockElement = mockCanvas;
    mockDocument.dispatch('pointerlockchange');

    // First Escape unlocks & pauses, then user releases Escape after 60ms
    mockDocument.pointerLockElement = null;
    mockDocument.dispatch('pointerlockchange');
    expect(paused).toBe(true);
    vi.advanceTimersByTime(60);
    mockWindow.dispatch('keyup', makeKeyEvent('Escape'));

    // User deliberately presses Escape again 40ms later -> closes immediately
    vi.advanceTimersByTime(40);
    mockWindow.dispatch('keydown', makeKeyEvent('Escape'));
    expect(paused).toBe(false);

    input.dispose();
  });

  it('ignores repeated Escape keydown events when key is held', () => {
    const onTogglePause = vi.fn();
    const input = new InputManager(
      mockCanvas as unknown as HTMLCanvasElement,
      makeCallbacks({ onTogglePause })
    );

    mockWindow.dispatch('keydown', makeKeyEvent('Escape', { repeat: false }));
    mockWindow.dispatch('keydown', makeKeyEvent('Escape', { repeat: true }));
    mockWindow.dispatch('keydown', makeKeyEvent('Escape', { repeat: true }));
    expect(onTogglePause).toHaveBeenCalledTimes(1);

    input.dispose();
  });

  it('retries pointer lock automatically after Chromium cooldown and reclaims on next game key', async () => {
    let paused = false;
    let input!: InputManager;
    const setPaused = (next: boolean) => {
      paused = next;
      input.setEnabled(!paused);
      if (paused) input.releasePointerLock();
      else input.requestPointerLock();
    };

    input = new InputManager(
      mockCanvas as unknown as HTMLCanvasElement,
      makeCallbacks({
        onTogglePause: () => setPaused(!paused),
        onPointerLockLost: () => {
          if (!paused) setPaused(true);
        },
      })
    );

    // Acquire lock initially
    input.setEnabled(true);
    input.requestPointerLock();
    mockDocument.pointerLockElement = mockCanvas;
    mockDocument.dispatch('pointerlockchange');

    // User presses Escape -> unlocks pointer & pauses
    mockDocument.pointerLockElement = null;
    mockDocument.dispatch('pointerlockchange');
    expect(paused).toBe(true);

    // Resume 200ms later (inside 1.25s Chromium cooldown) -> first attempt rejects
    vi.advanceTimersByTime(200);
    mockCanvas.requestPointerLock.mockClear();
    mockCanvas.requestPointerLock.mockReturnValueOnce(Promise.reject(new Error('SecurityError')));
    setPaused(false);
    expect(mockCanvas.requestPointerLock).toHaveBeenCalledTimes(1);

    // Flush rejection microtask so cooldown retry is scheduled
    await Promise.resolve();
    await Promise.resolve();

    // Advance past cooldown -> automatic retry fires
    mockCanvas.requestPointerLock.mockReturnValueOnce(Promise.reject(new Error('NotAllowedError')));
    vi.advanceTimersByTime(1300);
    expect(mockCanvas.requestPointerLock).toHaveBeenCalledTimes(2);

    // Flush rejection -> still unlocked because Escape didn't grant user activation
    await Promise.resolve();
    await Promise.resolve();

    // User presses W to steer -> immediately reclaims pointer lock
    mockCanvas.requestPointerLock.mockReturnValueOnce(Promise.resolve());
    mockWindow.dispatch('keydown', makeKeyEvent('KeyW'));
    expect(mockCanvas.requestPointerLock).toHaveBeenCalledTimes(3);

    input.dispose();
  });

  it('immediately releases pointer lock if an async requestPointerLock resolves after pausing', () => {
    const input = new InputManager(
      mockCanvas as unknown as HTMLCanvasElement,
      makeCallbacks()
    );

    // Request lock, then pause before browser finishes locking
    input.setEnabled(true);
    input.requestPointerLock();
    input.setEnabled(false);
    input.releasePointerLock();
    expect(mockDocument.exitPointerLock).not.toHaveBeenCalled();

    // Browser resolves the earlier requestPointerLock while paused
    mockDocument.pointerLockElement = mockCanvas;
    mockDocument.dispatch('pointerlockchange');

    // InputManager must immediately exit pointer lock so cursor isn't trapped in pause menu
    expect(mockDocument.exitPointerLock).toHaveBeenCalledTimes(1);

    input.dispose();
  });

  it('does not re-pause and re-acquires lock if an earlier exitPointerLock finishes after resume', () => {
    const onPointerLockLost = vi.fn();
    const input = new InputManager(
      mockCanvas as unknown as HTMLCanvasElement,
      makeCallbacks({ onPointerLockLost })
    );

    // Playing with pointer lock
    input.setEnabled(true);
    input.requestPointerLock();
    mockDocument.pointerLockElement = mockCanvas;
    mockDocument.dispatch('pointerlockchange');

    // Programmatic release (e.g. pause or Tab), but browser hasn't fired pointerlockchange yet
    input.releasePointerLock();
    expect(mockDocument.exitPointerLock).toHaveBeenCalledTimes(1);

    // User resumes before exitPointerLock settles
    mockCanvas.requestPointerLock.mockClear();
    input.setEnabled(true);
    input.requestPointerLock();

    // Now the delayed exitPointerLock completes
    mockDocument.pointerLockElement = null;
    mockDocument.dispatch('pointerlockchange');

    expect(onPointerLockLost).not.toHaveBeenCalled();
    expect(mockCanvas.requestPointerLock).toHaveBeenCalledTimes(1);

    input.dispose();
  });

  it('handles remapped Escape keys where e.key is Escape even if e.code differs', () => {
    const onTogglePause = vi.fn();
    const input = new InputManager(
      mockCanvas as unknown as HTMLCanvasElement,
      makeCallbacks({ onTogglePause })
    );

    mockWindow.dispatch('keydown', makeKeyEvent('CapsLock', { key: 'Escape' }));
    expect(onTogglePause).toHaveBeenCalledTimes(1);

    input.dispose();
  });

  it('toggles F1 hide-UI with preventDefault and ignores repeated keydown events', () => {
    const onToggleHideUi = vi.fn();
    const input = new InputManager(
      mockCanvas as unknown as HTMLCanvasElement,
      makeCallbacks({ onToggleHideUi })
    );

    const ev1 = makeKeyEvent('F1', { key: 'F1', repeat: false });
    const ev2 = makeKeyEvent('F1', { key: 'F1', repeat: true });
    mockWindow.dispatch('keydown', ev1);
    mockWindow.dispatch('keydown', ev2);
    expect(ev1.preventDefault).toHaveBeenCalledTimes(1);
    expect(ev2.preventDefault).toHaveBeenCalledTimes(1);
    expect(onToggleHideUi).toHaveBeenCalledTimes(1);

    input.dispose();
  });

  it('toggles P silent pause even when input is disabled so resuming works, while ignoring repeats and typing', () => {
    const onToggleSilentPause = vi.fn();
    const input = new InputManager(
      mockCanvas as unknown as HTMLCanvasElement,
      makeCallbacks({ onToggleSilentPause })
    );

    // Active play
    input.setEnabled(true);
    mockWindow.dispatch('keydown', makeKeyEvent('KeyP', { key: 'p' }));
    mockWindow.dispatch('keydown', makeKeyEvent('KeyP', { key: 'p', repeat: true }));
    expect(onToggleSilentPause).toHaveBeenCalledTimes(1);

    // Silent-paused state (input disabled): pressing P again still fires to unpause
    input.setEnabled(false);
    mockWindow.dispatch('keydown', makeKeyEvent('KeyP', { key: 'p' }));
    expect(onToggleSilentPause).toHaveBeenCalledTimes(2);

    // Typing inside an input element must not trigger silent pause
    const inputEl = Object.assign(new (globalThis as any).HTMLElement(), {
      closest: (sel: string) => (sel.includes('input') ? inputEl : null),
    });
    mockWindow.dispatch('keydown', makeKeyEvent('KeyP', { key: 'p', target: inputEl } as any));
    expect(onToggleSilentPause).toHaveBeenCalledTimes(2);

    input.dispose();
  });

  it('allows mouse look (pointer-locked or drag) during cameraLookOnly mode while blocking combat inputs', () => {
    const onMouseMove = vi.fn();
    const onFireTap = vi.fn();
    const onRightClickDown = vi.fn();
    const input = new InputManager(
      mockCanvas as unknown as HTMLCanvasElement,
      makeCallbacks({ onMouseMove, onFireTap, onRightClickDown })
    );

    // Enter silent pause: disable gameplay input, enable cameraLookOnly
    input.setEnabled(false);
    input.setCameraLookOnly(true);

    // Left-button drag forwards mouse look deltas
    mockCanvas.dispatch('mousedown', { button: 0, clientX: 100, clientY: 100 });
    mockWindow.dispatch('mousemove', { clientX: 125, clientY: 90, movementX: 25, movementY: -10 });
    expect(onMouseMove).toHaveBeenCalledTimes(1);
    expect(onMouseMove).toHaveBeenCalledWith(25, -10);

    // Right-click lock and weapon fire stay blocked
    mockCanvas.dispatch('mousedown', { button: 2, clientX: 125, clientY: 90 });
    mockWindow.dispatch('keydown', makeKeyEvent('Space'));
    expect(onRightClickDown).not.toHaveBeenCalled();
    expect(onFireTap).not.toHaveBeenCalled();

    // Pointer-locked movement also forwards deltas during cameraLookOnly
    mockDocument.pointerLockElement = mockCanvas;
    mockDocument.dispatch('pointerlockchange');
    expect(input.pointerLocked).toBe(true);
    expect(mockDocument.exitPointerLock).not.toHaveBeenCalled();
    mockWindow.dispatch('mousemove', { movementX: -8, movementY: 4 });
    expect(onMouseMove).toHaveBeenLastCalledWith(-8, 4);

    // Exiting cameraLookOnly stops forwarding mouse look
    input.setCameraLookOnly(false);
    mockWindow.dispatch('mousemove', { movementX: 12, movementY: 6 });
    expect(onMouseMove).toHaveBeenCalledTimes(2);

    input.dispose();
  });

  it('toggles / control hint with preventDefault, ignores repeats and typing', () => {
    const onToggleControlHint = vi.fn();
    const input = new InputManager(
      mockCanvas as unknown as HTMLCanvasElement,
      makeCallbacks({ onToggleControlHint })
    );

    const ev1 = makeKeyEvent('Slash', { key: '/', repeat: false });
    const ev2 = makeKeyEvent('Slash', { key: '/', repeat: true });
    mockWindow.dispatch('keydown', ev1);
    mockWindow.dispatch('keydown', ev2);
    expect(ev1.preventDefault).toHaveBeenCalledTimes(1);
    expect(onToggleControlHint).toHaveBeenCalledTimes(1);

    const inputEl = Object.assign(new (globalThis as any).HTMLElement(), {
      closest: (sel: string) => (sel.includes('input') ? inputEl : null),
    });
    mockWindow.dispatch('keydown', makeKeyEvent('Slash', { key: '/', target: inputEl } as any));
    expect(onToggleControlHint).toHaveBeenCalledTimes(1);

    // Checkbox focus (e.g. Record Battle toggle) and NumpadDivide must still toggle /
    const checkboxEl = Object.assign(new (globalThis as any).HTMLElement(), {
      type: 'checkbox',
      closest: (sel: string) => (sel.includes('input') ? checkboxEl : null),
    });
    mockWindow.dispatch('keydown', makeKeyEvent('Slash', { key: '/', target: checkboxEl } as any));
    mockWindow.dispatch('keydown', makeKeyEvent('NumpadDivide', { key: '/' }));
    expect(onToggleControlHint).toHaveBeenCalledTimes(3);

    input.dispose();
  });

  it('does not auto-pause when pointer lock is lost due to window blur (switching apps)', () => {
    const onPointerLockLost = vi.fn();
    const input = new InputManager(
      mockCanvas as unknown as HTMLCanvasElement,
      makeCallbacks({ onPointerLockLost })
    );

    input.setEnabled(true);
    input.requestPointerLock();
    mockDocument.pointerLockElement = mockCanvas;
    mockDocument.dispatch('pointerlockchange');

    // User Alt+Tabs away: window blurs, then browser drops pointer lock
    mockWindow.dispatch('blur');
    mockDocument.pointerLockElement = null;
    mockDocument.dispatch('pointerlockchange');
    expect(onPointerLockLost).not.toHaveBeenCalled();

    // Returning to window and clicking reclaims pointer lock
    mockCanvas.requestPointerLock.mockClear();
    mockWindow.dispatch('focus');
    mockWindow.dispatch('mousedown', { target: mockCanvas });
    expect(mockCanvas.requestPointerLock).toHaveBeenCalledTimes(1);

    input.dispose();
  });

  it('does not auto-pause when pointer lock is lost while document is hidden or unfocused (switching tabs)', () => {
    const onPointerLockLost = vi.fn();
    (mockDocument as any).hidden = false;
    (mockDocument as any).hasFocus = () => true;

    const input = new InputManager(
      mockCanvas as unknown as HTMLCanvasElement,
      makeCallbacks({ onPointerLockLost })
    );

    input.setEnabled(true);
    input.requestPointerLock();
    mockDocument.pointerLockElement = mockCanvas;
    mockDocument.dispatch('pointerlockchange');

    // Tab becomes hidden before pointerlockchange
    (mockDocument as any).hidden = true;
    mockDocument.pointerLockElement = null;
    mockDocument.dispatch('pointerlockchange');
    expect(onPointerLockLost).not.toHaveBeenCalled();

    // Re-lock and test hasFocus() === false (e.g. clicking another app window without prior blur event)
    (mockDocument as any).hidden = false;
    mockDocument.pointerLockElement = mockCanvas;
    mockDocument.dispatch('pointerlockchange');
    (mockDocument as any).hasFocus = () => false;
    mockDocument.pointerLockElement = null;
    mockDocument.dispatch('pointerlockchange');
    expect(onPointerLockLost).not.toHaveBeenCalled();

    // While focused and visible, Escape-driven pointer lock exit still pauses
    (mockDocument as any).hasFocus = () => true;
    mockDocument.pointerLockElement = mockCanvas;
    mockDocument.dispatch('pointerlockchange');
    mockDocument.pointerLockElement = null;
    mockDocument.dispatch('pointerlockchange');
    expect(onPointerLockLost).toHaveBeenCalledTimes(1);

    input.dispose();
  });
});
