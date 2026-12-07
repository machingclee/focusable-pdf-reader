import { afterEach, describe, expect, test } from "bun:test";
import {
  lockedHighlightY,
  lockHighlightY,
  recordHighlightCursorY,
  resetHighlightYLock,
  resolveHighlightY,
  setActiveHighlightStrokeY,
  subscribeHighlightYLock,
  unlockHighlightY,
} from "../src/highlightYLock";
import { forgetPointerSpot, rememberPointerSpot } from "../src/pointerSpot";

type Listener = (event: Record<string, unknown>) => void;

function withFakeWindow(run: (dispatch: (type: string, event?: Record<string, unknown>) => void) => void): void {
  const listeners = new Map<string, Set<Listener>>();
  const fakeWindow = {
    addEventListener(type: string, fn: Listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      listeners.get(type)?.delete(fn);
    },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    value: fakeWindow,
    configurable: true,
    writable: true,
  });
  try {
    run((type, event = {}) => {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
    });
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else delete (globalThis as { window?: unknown }).window;
  }
}

afterEach(() => {
  resetHighlightYLock();
  forgetPointerSpot();
});

describe("highlightYLock", () => {
  test("without Shift, the cursor follows the pointer freely", () => {
    expect(resolveHighlightY(200, false)).toBe(200);
    expect(resolveHighlightY(245, false)).toBe(245);
    expect(lockedHighlightY()).toBeNull();
  });

  test("holding Shift freezes the vertical coordinate across horizontal moves and disconnected strokes", () => {
    // Cursor positioned on the line, then Shift is pressed.
    expect(resolveHighlightY(300, false)).toBe(300);
    expect(lockHighlightY()).toBe(300);

    // Hand drifts vertically while moving across the gap between words.
    expect(resolveHighlightY(314, true)).toBe(300);
    expect(resolveHighlightY(287, true)).toBe(300);

    // Starting the next stroke while Shift is still held lands on the exact same line.
    expect(resolveHighlightY(325, true)).toBe(300);

    // Releasing Shift returns to the pointer's real vertical position.
    unlockHighlightY();
    expect(lockedHighlightY()).toBeNull();
    expect(resolveHighlightY(325, false)).toBe(325);
  });

  test("pressing Shift mid-drag locks to the active stroke centre rather than the drifted pointer", () => {
    // Stroke started at y = 300; hand drifted to y = 322 while dragging.
    setActiveHighlightStrokeY(300);
    recordHighlightCursorY(322);

    expect(lockHighlightY()).toBe(300);

    // Drag finishes; next cursor move and next stroke stay aligned with y = 300.
    setActiveHighlightStrokeY(null);
    expect(resolveHighlightY(335, true)).toBe(300);
  });

  test("falls back to pointerSpot when Shift is pressed before any stub move", () => {
    rememberPointerSpot(150, 412);
    expect(lockHighlightY()).toBe(412);
    expect(resolveHighlightY(450, true)).toBe(412);
  });

  test("latches on the first pointer event if Shift was already held before moving onto the page", () => {
    expect(resolveHighlightY(180, true)).toBe(180);
    expect(resolveHighlightY(215, true)).toBe(180);
    expect(resolveHighlightY(160, true)).toBe(180);
  });

  test("omitting shiftKey preserves the active lock for brush and zoom redraws", () => {
    recordHighlightCursorY(250);
    lockHighlightY();
    expect(resolveHighlightY(290)).toBe(250);
    unlockHighlightY();
    expect(resolveHighlightY(290)).toBe(290);
  });

  test("lockHighlightY is idempotent while already locked", () => {
    expect(lockHighlightY(200)).toBe(200);
    expect(lockHighlightY(350)).toBe(200);
    expect(lockedHighlightY()).toBe(200);
  });

  test("window keydown/keyup/blur drive the lock and notify subscribers on release", () => {
    withFakeWindow((dispatch) => {
      let notifications = 0;
      const stopA = subscribeHighlightYLock(() => {
        notifications += 1;
      });
      const stopB = subscribeHighlightYLock(() => {
        notifications += 1;
      });

      recordHighlightCursorY(310);

      // Modifier chords like Cmd+Shift do not lock.
      dispatch("keydown", { key: "Shift", repeat: false, metaKey: true, ctrlKey: false, altKey: false });
      expect(lockedHighlightY()).toBeNull();

      // Bare Shift engages the lock once.
      dispatch("keydown", { key: "Shift", repeat: false, metaKey: false, ctrlKey: false, altKey: false });
      expect(lockedHighlightY()).toBe(310);
      expect(notifications).toBe(2);

      // Releasing one Shift while the other is still held keeps the lock.
      dispatch("keyup", { key: "Shift", shiftKey: true });
      expect(lockedHighlightY()).toBe(310);

      // Releasing the last Shift unlocks and notifies subscribers to snap back.
      dispatch("keyup", { key: "Shift", shiftKey: false });
      expect(lockedHighlightY()).toBeNull();
      expect(notifications).toBe(4);

      // Window blur also clears an active lock.
      dispatch("keydown", { key: "Shift", repeat: false, metaKey: false, ctrlKey: false, altKey: false });
      expect(lockedHighlightY()).toBe(310);
      dispatch("blur");
      expect(lockedHighlightY()).toBeNull();

      // Removing one subscriber leaves the listener active until the last leaves.
      stopA();
      dispatch("keydown", { key: "Shift", repeat: false, metaKey: false, ctrlKey: false, altKey: false });
      expect(lockedHighlightY()).toBe(310);

      // Removing the last subscriber detaches listeners and resets state.
      stopB();
      expect(lockedHighlightY()).toBeNull();
      recordHighlightCursorY(500);
      dispatch("keydown", { key: "Shift", repeat: false, metaKey: false, ctrlKey: false, altKey: false });
      expect(lockedHighlightY()).toBeNull();
    });
  });
});
