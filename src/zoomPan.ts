/**
 * Holding the reader's word still when the scroller has nowhere to go.
 *
 * A zoom keeps one screen point still, and the viewer does that by moving the
 * scroller: `scrollTop` / `scrollLeft` are exactly the right tool while the pages
 * are bigger than the page area, because every direction can be reached.
 *
 * They are not enough at the ends. A sheet that fits the page area cannot be
 * scrolled at all — the offsets are pinned at zero — so a zoom on a word beside
 * the sheet's middle line has nothing to move: the page grows about its own
 * centre and the word slides out from under the pointer. The same happens at the
 * document's first page, where there is nothing above it to scroll to. The reader
 * is left holding a zoom that "works, but around the page's centre".
 *
 * So the correction is split in two. The scroller takes what it can, and the page
 * column carries the rest as its own offset — a translate, which nothing clamps.
 * That offset is written as a displacement in the *content's* direction while the
 * scroller's is written as an offset in the opposite one, which is the only subtle
 * part of this: `scrollTop = 100` moves the pages up by 100, and `translateY(100)`
 * moves them down by 100, so one is the other with its sign flipped.
 *
 * ## The offset is only for an axis the scroller cannot move at all
 *
 * A translate is not scrollable, and that is the whole of what can go wrong here.
 * The reader can always scroll back an offset the *scroller* took; an offset the
 * *column* took hides its slice of the document for good. Both ends are exposed,
 * and it is the end behind them they will look for: with the column displaced left
 * by 110px, `scrollLeft` at zero still leaves those 110px off screen, and no
 * gesture puts them back.
 *
 * So an axis that has any range at all gets no column offset, and the anchored
 * point is allowed to drift instead — which is what every other viewer does, and
 * what the reader's own scroll can undo. An axis with no range is the case the
 * column exists for, and there the offset is the only answer there is.
 *
 * The offset already carried is folded back in before this decides, so a column
 * that was displaced does not keep its displacement once a range opens up under
 * it — which is what a zoom-in does.
 *
 * Kept apart from the hook so the arithmetic can be read and tested on its own.
 */

export type PanPoint = {
  /** CSS pixels to the right. */
  x: number;
  /** CSS pixels down. */
  y: number;
};

export const NO_PAN: PanPoint = { x: 0, y: 0 };

export type PanCorrection = {
  /**
   * How far the anchored page point is from where it must be, in the units the
   * scroller's offsets are moved by: adding this to `scrollLeft` / `scrollTop`
   * puts the point back under the pointer.
   */
  error: PanPoint;
  /** The offsets the scroller is at now. */
  scroll: PanPoint;
  /** How far the scroller can go, from zero: its scrollable overflow. */
  limit: PanPoint;
  /** The offset the page column carries now. */
  pan: PanPoint;
};

export type PanResult = {
  /** The offsets to write to the scroller. */
  scroll: PanPoint;
  /** The offset to write to the page column. */
  pan: PanPoint;
};

/**
 * One axis of {@link panAndScroll}.
 *
 * The content's displacement from its laid-out place is `pan - scroll`, and the
 * correction asks for `error` less of it. Where the scroller cannot express the
 * answer — it has no range, or the answer is past one of its ends — the column
 * carries what is left, but only on an axis that has no range at all: see the
 * note at the top of the file.
 */
function axis(scroll: number, error: number, limit: number, pan: number) {
  const max = Math.max(0, limit);
  // Folded in first: an offset already on the column moves the pages exactly as a
  // scroll offset of the same size would in the other direction, so expressing it
  // through the scroller costs nothing and gives the range its chance to hold it.
  const displaced = pan - scroll - error;
  const held = Math.min(max, Math.max(0, -displaced));
  // An axis with range puts the whole answer in the offsets and takes no offset on
  // the column, even when the answer is past its end: what it cannot reach the
  // anchored point drifts by, rather than becoming unreachable itself.
  const carried = max > 0 ? 0 : held + displaced;
  return { scroll: held, pan: carried };
}

/**
 * Split one zoom correction between the scroller and the page column.
 *
 * The scroller takes the whole error where its own range allows it, which is the
 * ordinary case. On an axis that cannot scroll at all, the column carries it
 * instead, so the anchored point lands under the pointer either way.
 */
export function panAndScroll({ error, scroll, limit, pan }: PanCorrection): PanResult {
  const x = axis(scroll.x, error.x, limit.x, pan.x);
  const y = axis(scroll.y, error.y, limit.y, pan.y);
  return { scroll: { x: x.scroll, y: y.scroll }, pan: { x: x.pan, y: y.pan } };
}
