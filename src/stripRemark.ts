/**
 * The note badges: which saved strips wear one, and where on the stage it goes.
 *
 * A badge belongs to a **page**, not to the reading band. It marks the passage a
 * note is about, so it is there whether focus mode is on or off, whether the band
 * is parked on that strip or a page away — the editor that wrote the note is long
 * gone, and the badge is how the passage keeps saying "there is a note here".
 *
 * **Every saved strip wears one**, including a strip whose note is still blank.
 * Saving the passage is the act that earns the badge: it is the reader saying this
 * matters, and the badge is how they can see afterwards that they said it. Waiting
 * for the writing would put the one mark of "I have noted this" behind the very
 * thing that can be left undone — the remark field can be cancelled, and a note
 * that was saved without a word would then look like no note at all. A blank one
 * is drawn hollow (`RemarkLayer`), so "saved" and "written about" are still told
 * apart at a glance.
 *
 * Kept free of the DOM and React: the list is a sort, and the place is two clamped
 * coordinates, which is what makes both testable without a page, a canvas or a
 * scroller.
 */
import type { Note } from "./types/dto";

/**
 * The saved strips that wear a badge, in the order they are drawn: page, then
 * position on the page, then id.
 *
 * No filter: a row exists because the passage was saved, and that is the whole
 * qualification.
 */
export function badgedStrips(strips: readonly Note[]): Note[] {
  return [...strips].sort(
    (a, b) => a.page_number - b.page_number || a.top - b.top || a.id - b.id,
  );
}

/** Badge width in CSS px. The stylesheet uses the same number, so the clamp below
    keeps the whole badge on screen. */
export const REMARK_MARKER_SIZE = 24;

/** Gap the badge keeps from the page's left edge — and from the stage's, when it
    is the clamp rather than the page that decided where it goes. */
export const REMARK_MARKER_INSET = 6;

/**
 * Where a badge goes horizontally, in stage px: at the left edge of its page,
 * nudged in by the inset, and clamped so it stays on screen.
 *
 * The clamp matters at the edges of a zoomed document, where the page's left edge
 * can sit left of the stage: the badge belongs to a passage that is on screen, so
 * it has to stay visible rather than be clipped away with the page's margin.
 */
export function remarkMarkerLeft(pageLeft: number, stageWidth: number): number {
  const leftmost = REMARK_MARKER_INSET;
  const rightmost = Math.max(leftmost, stageWidth - REMARK_MARKER_SIZE - leftmost);
  return Math.min(Math.max(pageLeft + REMARK_MARKER_INSET, leftmost), rightmost);
}

/** Where a badge sits vertically, in stage px. `stemHeight` is the line beside it. */
export type RemarkMarkerVertical = {
  top: number;
  stemHeight: number;
};

/**
 * The badge's vertical place.
 *
 * It hangs on the passage's top edge, and the line beside it is that passage.
 * The icon leaves with that edge: once the edge scrolls above the stage, the
 * layer clips the icon away. The mark stays placed while any of the passage is
 * still on screen, so the line remains instead of vanishing with the icon. A
 * mark that has left entirely is omitted.
 *
 * The place here is the mark's **box**: its top is the passage's top edge, which
 * is where the line starts. The icon itself is a few pixels lower, dropped by the
 * stylesheet (`--remark-face-drop`) because the strip's own top border is painted
 * inside the hole and would otherwise run across its top. That drop is a constant
 * against the border's thickness, not against the page, so it is not part of this
 * calculation and is not scaled by the zoom.
 */
export function remarkMarkerVertical(
  edge: number,
  stemHeight: number,
  stageHeight: number,
): RemarkMarkerVertical | null {
  if (!(stageHeight > 0) || !Number.isFinite(edge) || !Number.isFinite(stemHeight)) return null;
  const passage = Math.max(0, stemHeight);
  const bottom = Math.max(edge + passage, edge + REMARK_MARKER_SIZE);
  if (bottom <= 0 || edge >= stageHeight) return null;
  return { top: edge, stemHeight: passage };
}
