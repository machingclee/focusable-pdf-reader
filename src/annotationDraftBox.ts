/**
 * How tall the box a **new** pin is written in is, in CSS px.
 *
 * That box stands *off* the page — at the pointer that placed the pin, over the paper
 * rather than on it — so its height is the window's business and not the page's. It
 * opens on a few lines and grows with the writing, and it stops at whichever comes
 * first: the lines a marginal note is allowed or the room the window still has below
 * its top edge. Past that the pane scrolls inside the box, because a box that grew
 * past the window's edge is a box with the rest of its sentence off screen.
 *
 * The numbers are here rather than in the component for the reason
 * `annotationEditorBox.ts` gives: an editor is handed a height in whole pixels before
 * it will lay anything out, and the awkward cases — a window with no room left, a
 * report from a pane that has not measured itself yet — are easier to read and to
 * test than to click.
 */

/**
 * The box's own type, in CSS px.
 *
 * A hair under the box chrome's 13px: a markdown line is longer than a sentence of
 * chrome, and the box is 320px wide.
 */
export const ANNOTATION_DRAFT_FONT_PX = 12.5;

/** Lines of room the box keeps even when the writing is one line. */
export const ANNOTATION_DRAFT_MIN_LINES = 3;

/**
 * The most the box grows to in the window's height, in lines.
 *
 * A pin is a marginal note, and a box taller than this stops being one — a long
 * piece of markdown belongs in the popup, where the source and the preview are side
 * by side. Scrolling inside a box this tall is still writing in a field.
 */
export const ANNOTATION_DRAFT_MAX_LINES = 12;

/** The box's leading over its type size: the chrome's own, not the page's tighter one. */
const DRAFT_LEADING = 1.5;

/** One line of the pane at `fontSize` px, in whole px. */
export function annotationDraftLineHeight(fontSize: number): number {
  const type = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : ANNOTATION_DRAFT_FONT_PX;
  return Math.max(1, Math.round(type * DRAFT_LEADING));
}

/** The shortest the box may be, whatever the window has left. */
export function annotationDraftFloor(fontSize: number): number {
  return annotationDraftLineHeight(fontSize) * ANNOTATION_DRAFT_MIN_LINES;
}

/**
 * The tallest the box may be, given the room the window leaves below its top edge.
 *
 * `room` is a measurement and the lines are a rule, so the smaller one wins; the
 * floor is a floor either way — a box at the bottom of a small window still has to
 * show the reader their own line. A room that is not a number (the first frame, when
 * the window has not been asked yet) is the lines: the rule, not a zero-height box.
 */
export function annotationDraftCeiling(fontSize: number, room: number): number {
  const floor = annotationDraftFloor(fontSize);
  const lines = annotationDraftLineHeight(fontSize) * ANNOTATION_DRAFT_MAX_LINES;
  const wanted = Number.isFinite(room) ? room : lines;
  return Math.round(Math.max(floor, Math.min(lines, wanted)));
}

/**
 * The height the frame needs for the text, in whole px.
 *
 * Below the floor it is the floor; above the ceiling it is the ceiling, and the pane
 * scrolls from there. A report that is not a number (Monaco's first frame, while its
 * layout is still zero) falls back to the floor rather than to nothing.
 */
export function annotationDraftHeight(
  contentHeight: number,
  fontSize: number,
  room: number,
): number {
  const floor = annotationDraftFloor(fontSize);
  const ceiling = annotationDraftCeiling(fontSize, room);
  const wanted = Number.isFinite(contentHeight) ? contentHeight : floor;
  return Math.round(Math.min(Math.max(wanted, floor), ceiling));
}
