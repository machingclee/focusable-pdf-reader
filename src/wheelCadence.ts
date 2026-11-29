/**
 * How long a wheel's quiet has to last before the zoom it drove is committed.
 *
 * A wheel has no end event, so quiet is the only end there is. What makes it worth
 * its own file is that a wheel is not a trackpad: a trackpad pinch is a hundred
 * events eight milliseconds apart, so almost any quiet time treats a whole pinch as
 * one gesture, while a wheel notch is a single event and they arrive forty to a few
 * hundred milliseconds apart. A fixed quiet time therefore has to choose between
 * committing a lone notch promptly and letting a spin be one gesture, and it cannot
 * do both.
 *
 * That choice is what made ⌘ + a mouse wheel lag while a pinch never did: every
 * notch that outlived the timer became a burst of its own, and each burst pays for
 * the expensive half of a zoom — the store, a re-layout of the whole page column,
 * and a redraw — while the reader is still spinning.
 *
 * So the wait is measured from the reader's own cadence instead of written down:
 * twice the gap between the last two notches, held between a floor and a ceiling. A
 * lone notch waits the floor and commits at once; a spin keeps resetting a timer
 * that is longer than its own gaps, so the whole spin stays one burst and lands as
 * one commit — exactly what a pinch is.
 */

/** The wait for a lone notch, and the shortest any wait may be. */
export const WHEEL_SETTLE_MIN_MS = 60;

/** The longest any wait may be: a deliberate turn is still a burst. */
export const WHEEL_SETTLE_MAX_MS = 240;

/** A pause longer than this is a new spin rather than a gap inside one. */
export const WHEEL_CADENCE_FORGET_MS = 1000;

/**
 * How long to wait for the next notch, given the gap before the last one.
 *
 * Twice the gap: enough that a steady turn keeps pushing the commit away, and short
 * enough that the commit follows by about one notch's worth of time once the reader
 * stops. A gap of zero — the first notch of a spin, or a spin come back to after a
 * pause — is the floor, so nothing is ever left waiting on an older rhythm.
 */
export function wheelSettle(gap: number): number {
  if (!(gap > 0) || !Number.isFinite(gap)) return WHEEL_SETTLE_MIN_MS;
  return Math.min(WHEEL_SETTLE_MAX_MS, Math.max(WHEEL_SETTLE_MIN_MS, gap * 2));
}

/**
 * The gap between two notches, from when the wheel last spoke.
 *
 * Zero when this is the first notch of a spin, or when the reader paused long
 * enough that the rhythm before the pause says nothing about the one after it.
 */
export function wheelGapSince(now: number, spokeAt: number): number {
  if (!(spokeAt > 0)) return 0;
  const gap = now - spokeAt;
  if (!Number.isFinite(gap) || gap < 0) return 0;
  return gap < WHEEL_CADENCE_FORGET_MS ? gap : 0;
}
