/**
 * The notes column's place, as a scroll mark remembers it and as a step puts it back.
 *
 * A "place" in the viewer is three things standing together: where the page is, what
 * the band was framing, and where the notes column was scrolled. The third one is the
 * odd one out, because the column is its own scroller — clicking a card in it takes
 * the reader to a passage, and the list they clicked in was somewhere they had
 * scrolled to find that card. Walking back has to restore it, or the page returns to
 * the passage while the column stays on the card they have just come away from.
 *
 * Two things have to be true for an offset to be a place at all, and both are asked
 * here, without the DOM:
 *
 * - **The list has to have been on screen.** A closed column is hidden, not
 *   unmounted (`.doc-notes:not(.is-open)` is `display: none`), and a box with no
 *   layout box reports no height and an offset of nothing. A place read there would
 *   say "the reader was at the top of the list", which is a lie that a step would
 *   then act on. No viewport height, no place: the mark keeps the column out of it
 *   and the column is left where it is.
 * - **The list it is put back into may be shorter now.** A step walks back to a place
 *   taken minutes ago, and notes can have been saved or deleted since, so the offset
 *   is clamped to the range the list accepts rather than written off its end.
 *
 * Both are pure, so the arithmetic can be held still in the tests without a scroller.
 */
import type { PdfNotesPlace } from "./store/slices/appSlice";

/** One pixel: what the lists count in, and the slack a write is allowed to miss by. */
export const NOTES_PLACE_SLACK_PX = 1;

/** The notes list's box, as far as its place is concerned. */
export type NotesScrollBox = {
  /** Its offset from the top of its content, in CSS px. */
  top: number;
  /** Its visible height. Zero while it is not laid out (the column is closed). */
  viewportHeight: number;
};

/**
 * What a mark should remember of the notes list, or null when it was not on screen.
 *
 * The offset is rounded to the whole pixels the lists count in: a webview reports a
 * fractional `scrollTop` on a trackpad, and a mark is a place, not a measurement.
 */
export function notesPlaceSnapshot(box: NotesScrollBox): PdfNotesPlace | null {
  if (!(box.viewportHeight > 0)) return null;
  if (!Number.isFinite(box.top)) return null;
  return { top: Math.max(0, Math.round(box.top)) };
}

/**
 * The offset to write when walking back to a place — or null when there is no place
 * (the mark was read with the column closed, so it says nothing about the list).
 *
 * `maxScrollTop` is the list's own end: content height minus viewport. A place past
 * it is where the reader would land today, not where the list would clamp them to a
 * number nobody can see.
 */
export function notesPlaceOffset(place: PdfNotesPlace | null, maxScrollTop: number): number | null {
  if (!place || !Number.isFinite(place.top)) return null;
  const limit = Number.isFinite(maxScrollTop) ? Math.max(0, Math.round(maxScrollTop)) : 0;
  return Math.min(Math.max(0, Math.round(place.top)), limit);
}

/**
 * Whether the list is far enough from a place for it to be worth writing down.
 *
 * A pixel, because the two sides are measured differently — the recorded place is
 * whole pixels of a box that was once laid out, the live one is a fractional
 * `scrollTop` of the box that is laid out now — and a step that rewrote a mark on
 * every sub-pixel difference would fill the history with places the reader never saw.
 */
export function notesPlaceChanged(place: PdfNotesPlace | null, top: number): boolean {
  if (!place) return true;
  if (!Number.isFinite(top)) return false;
  return Math.abs(place.top - top) > NOTES_PLACE_SLACK_PX;
}
