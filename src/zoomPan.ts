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
 * ## The offset is handed back as soon as it can be
 *
 * The offset is folded into the scroller before the correction is worked out, so a
 * displacement the offsets can hold never stays on the column: it is put where the
 * reader can scroll it back. What the offsets still cannot hold — because the answer
 * is past one of their ends — stays on the column, because it is the only way to
 * hold the anchored point at all.
 *
 * That last part has a cost, and `foldPan` is its answer: a translate is not
 * scrollable, so whatever it moves over is out of reach until the offset goes back
 * where the reader can scroll it. `foldPan` does that on every scroll, and it is
 * free — the content does not move, only the way its position is written down. So
 * the offset is a way of holding a point still for as long as the offsets cannot
 * reach, and it is handed back the moment they can.
 *
 * Dropping it instead of carrying it, which this used to do on any axis with a
 * range, is not the answer: an offset taken while a page fitted is most of a page,
 * so discarding it snapped the page sideways by the whole of it the moment a zoom
 * gave the axis a range.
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
  /* Whatever the offsets could not hold stays on the column.
   *
   * It used to be dropped on any axis that had a range at all, on the argument that
   * a translate hides the part of the document it moves over and cannot be scrolled
   * back. That is true, but dropping is worse than hiding: an offset taken while a
   * page fitted is not a rounding error but most of a page, so the moment a zoom
   * widened the spread enough to have a range, the correction was thrown away and
   * the page snapped sideways by the whole of it. Hiding is recoverable by scrolling
   * back through the range; a discarded correction is not.
   */
  const carried = held + displaced;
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

export type PanFold = {
  /** The offsets the scroller is at now. */
  scroll: PanPoint;
  /** How far the scroller can go, from zero. */
  limit: PanPoint;
  /** The offset the page column carries now. */
  pan: PanPoint;
};

/** One axis of {@link foldPan}, or null when its offset cannot be handed back. */
function foldAxis(scroll: number, limit: number, pan: number) {
  if (pan === 0) return null;
  const max = Math.max(0, limit);
  // The offset the scroller would have to sit at to keep the pages exactly where
  // they are. Outside its range the offsets cannot hold this displacement, so the
  // column keeps it — the alternative is moving the pages, which is the thing a fold
  // must never do.
  const wanted = scroll - pan;
  if (!(wanted >= 0) || wanted > max) return null;
  return { scroll: wanted, pan: 0 };
}

/**
 * Hand the column's offset back to the scroller, if its range can hold it exactly.
 *
 * A fold is invisible: the pages are displaced by `pan - scroll`, and the fold only
 * changes which of the two carries that displacement, so nothing moves on screen.
 * What changes is that the displacement becomes *scrollable* — 110px that a
 * translate had put out of reach now sits inside the range, and the reader can
 * scroll to it.
 *
 * Where it cannot be held exactly, nothing is folded. Half a fold would move the
 * pages, and moving them while the reader is scrolling is the one thing worse than
 * the offset being there.
 *
 * Null when there is nothing to give back, so a caller can skip the write entirely.
 */
export function foldPan({ scroll, limit, pan }: PanFold): PanResult | null {
  const x = foldAxis(scroll.x, limit.x, pan.x);
  const y = foldAxis(scroll.y, limit.y, pan.y);
  if (!x && !y) return null;
  return {
    scroll: { x: x ? x.scroll : scroll.x, y: y ? y.scroll : scroll.y },
    pan: { x: x ? x.pan : pan.x, y: y ? y.pan : pan.y },
  };
}
