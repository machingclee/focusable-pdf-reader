/**
 * The reading band as the scroll history remembers it, and as it is put back.
 *
 * A place in the document is where the page is, what the reader was reading it with
 * and where the notes column stood beside it. The offset is the app slice's
 * (`PdfScrollMark`), the column's place is `notesPlace.ts`, and this module decides
 * what of the band travels with them, and where that puts the band when the reader
 * walks back to the mark.
 *
 * Two geometries, because the band has two ways of standing:
 *
 * - **Locked to a passage** — `contentLock` (a page and a fraction of it), which is
 *   what a saved strip, a paragraph double-click and a placed pin all produce. The
 *   lock is in page coordinates, so it survives a scroll, a zoom and a window resize
 *   without translation; walking back to the mark puts the band on the same words.
 * - **Standing in the reading area** — the middle of the stage, or wherever a badge
 *   parked it. That place is a screen measurement, so it is kept as a fraction of
 *   the stage's height: a mark outlives the window it was taken in.
 *
 * Both helpers are pure: the viewer measures, these decide, and the tests can hold
 * the arithmetic still without a DOM.
 */
import type { PdfScrollBand } from "./store/slices/appSlice";

/** The band as the viewer measures it right now. */
export type BandState = {
  /** Focus mode is on: the band is drawn at all. */
  on: boolean;
  /** Its height, in PDF points. */
  heightPt: number;
  /** The saved strip it stands for, if it stands for one. */
  stripId: number | null;
  /** The passage it is locked to, if any. */
  lock: { page: number; fracY: number } | null;
  /** Its centre in stage px, when it has no lock. */
  centerY: number | null;
  /** The stage's height in px, for turning that centre into a fraction. */
  stageHeight: number;
};

/**
 * What a mark should remember about the band, or null when there was none.
 *
 * A band with a lock records the lock and nothing else: its screen place follows
 * from the page. A band without one records where it stood in the reading area,
 * or the middle if that was never measured.
 */
export function bandSnapshot(state: BandState): PdfScrollBand | null {
  if (!state.on) return null;
  const lock = state.lock
    ? { page: state.lock.page, fracY: state.lock.fracY }
    : null;
  const centerFrac =
    lock !== null || state.stageHeight <= 0
      ? null
      : (state.centerY ?? state.stageHeight / 2) / state.stageHeight;
  return {
    heightPt: state.heightPt,
    stripId: state.stripId,
    lock,
    centerFrac,
  };
}

/** Where a mark's band stands on a stage of `stageHeight` px. */
export function bandPlacement(
  band: PdfScrollBand,
  stageHeight: number,
): {
  lock: { page: number; fracY: number } | null;
  centerY: number | null;
} {
  if (band.lock) {
    return { lock: { page: band.lock.page, fracY: band.lock.fracY }, centerY: null };
  }
  return {
    lock: null,
    centerY: stageHeight > 0 ? (band.centerFrac ?? 0.5) * stageHeight : null,
  };
}
