/**
 * Vertical lock for the highlight cursor while Shift is held.
 *
 * Highlighting two disconnected spans on the same line means crossing the gap
 * between them, and a hand naturally drifts a few pixels up or down along the
 * way. Holding Shift freezes the highlight cursor's vertical position (viewport
 * `clientY`) so the highlight area has no vertical displacement and every
 * stroke started while Shift stays down lands on the exact same line.
 *
 * Pressing Shift mid-drag latches to the active stroke's vertical centre rather
 * than to wherever the pointer has drifted, so releasing the stroke leaves the
 * cursor aligned with the mark just drawn.
 *
 * The state is module-scoped and its window listeners are reference-counted
 * through `subscribeHighlightYLock`: a multi-page PDF mounts one `PdfPagePen`
 * per page, yet only one set of `keydown` / `keyup` / `blur` listeners is
 * installed, the locked line carries cleanly across facing pages in Two Pages
 * layout, and tearing down the last pen leaves no listeners behind.
 */
import { pointerSpot } from "./pointerSpot";

let lockedY: number | null = null;
let lastCursorY: number | null = null;
let activeStrokeY: number | null = null;
const listeners = new Set<() => void>();
let detachWindow: (() => void) | null = null;

function emit(): void {
  for (const listener of listeners) listener();
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Remember where the highlight cursor was last positioned in viewport px. */
export function recordHighlightCursorY(clientY: number): void {
  const valid = finiteOrNull(clientY);
  if (valid !== null) lastCursorY = valid;
}

/**
 * Remember the active drag stroke's vertical centre in viewport px, or clear it
 * when the drag ends. Pressing Shift mid-drag locks to this centre instead of
 * the pointer's drifted `clientY`.
 */
export function setActiveHighlightStrokeY(clientY: number | null): void {
  activeStrokeY = finiteOrNull(clientY);
}

/** Current locked viewport Y, or null when the cursor is free vertically. */
export function lockedHighlightY(): number | null {
  return lockedY;
}

/**
 * Engage the vertical lock from a keyboard event (or test).
 *
 * Idempotent: once locked, calling again keeps the original line until
 * unlocked. Prefers the active drag stroke's centre, then `fallbackY`, then
 * the last cursor Y or remembered pointer spot.
 */
export function lockHighlightY(fallbackY?: number): number | null {
  if (lockedY !== null) return lockedY;
  const candidate =
    activeStrokeY ??
    finiteOrNull(fallbackY) ??
    lastCursorY ??
    finiteOrNull(pointerSpot()?.y) ??
    null;
  if (candidate === null) return null;
  lockedY = candidate;
  emit();
  return lockedY;
}

/** Release the vertical lock and tell every pen to redraw at the real pointer. */
export function unlockHighlightY(): void {
  if (lockedY === null) return;
  lockedY = null;
  emit();
}

/**
 * Resolve the vertical position the highlight cursor or a new stroke should use.
 *
 * - `shiftKey === true`: latches the lock (without re-entrantly emitting) if
 *   not already locked, and returns the locked Y.
 * - `shiftKey === false`: clears any stale lock and returns `clientY`.
 * - `shiftKey === undefined`: redraws from zoom or brush-size changes that
 *   carry no modifier state keep whichever lock is active.
 */
export function resolveHighlightY(clientY: number, shiftKey?: boolean): number {
  recordHighlightCursorY(clientY);
  if (shiftKey === true) {
    if (lockedY === null) {
      lockedY = activeStrokeY ?? finiteOrNull(clientY);
    }
    return lockedY ?? clientY;
  }
  if (shiftKey === false) {
    lockedY = null;
    return clientY;
  }
  return lockedY ?? clientY;
}

/** Reset all module state. Intended for tests and teardown of the last subscriber. */
export function resetHighlightYLock(): void {
  lockedY = null;
  lastCursorY = null;
  activeStrokeY = null;
}

function attachWindowListeners(): () => void {
  if (typeof window === "undefined") return () => {};
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Shift" || event.repeat) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    lockHighlightY();
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === "Shift" && !event.shiftKey) {
      unlockHighlightY();
    }
  };
  const onBlur = () => {
    unlockHighlightY();
  };
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);
  return () => {
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keyup", onKeyUp);
    window.removeEventListener("blur", onBlur);
  };
}

/**
 * Watch for lock/unlock transitions so a visible cursor stub can immediately
 * snap back to the real pointer when Shift is released.
 */
export function subscribeHighlightYLock(listener: () => void): () => void {
  if (listeners.size === 0) {
    detachWindow = attachWindowListeners();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      detachWindow?.();
      detachWindow = null;
      resetHighlightYLock();
    }
  };
}
