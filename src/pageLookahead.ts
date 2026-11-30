/**
 * Which pages of the document are *hot*: the ones a page keeps a bitmap for, and the
 * narrower band inside them that is painted before the scroll reaches it.
 *
 * Two reaches, because a page has two costs and they are paid at different times.
 *
 * **Painting is a cost the reader sees.** Painted as the page reaches the window, a
 * page is a blank sheet that fills in under the reader's eye, which is what a flick
 * reads as: the next page rendering in real time. Painted a few pages early, the
 * bitmap is already there by the time the column brings the page up, and the scroll
 * has nothing left to draw. That is `RENDER_AHEAD_PAGES`.
 *
 * **Keeping is a cost the reader pays for every page they have ever seen.** A bitmap is
 * ~5MB at 100% on a retina screen, a text layer is thousands of spans, and pdf.js keeps
 * each drawn page's operator list and decoded images until it is told to let go; a
 * document of 382 pages read past page 40 measured over a gigabyte in the webview. Under
 * that pressure the webview stops being able to paint the tile a scroll is asking for,
 * and what comes back is not a blank sheet but the *stage* showing through where a page
 * should be — the page area tearing apart mid-flick. So the pages that fall behind are
 * given up: canvas to zero, layers emptied, pdf.js's cache dropped, and the page becomes
 * what it was before it was ever reached. That is `RETAIN_PAGES`.
 *
 * The two reaches are deliberately far apart. Keeping is what makes a return cheap,
 * so a page is not dropped the moment it leaves the paint window — the reader who
 * scrolls back over the paragraph they skimmed gets the bitmap still there, and only
 * a journey longer than `RETAIN_PAGES` pays for a page twice.
 *
 * Both are counted in **pages**, not pixels, because a page's height on screen *is*
 * the zoom. A fixed band of pixels is three pages ahead at 60% and less than one at
 * 200%, so a margin written for one zoom is worth nothing at another; four pages is
 * the same four pages at every zoom. A bitmap's *size*, though, grows with the square
 * of the zoom, which is why the retaining reach is the one to shorten first when a
 * reader reads at 200% and the memory is still too much.
 *
 * Ahead **and** behind, for both. Reading runs down the page, but a reader goes back
 * over the paragraph they skimmed as often as they go forward, and a window that only
 * looked down would put the blank sheet back the instant they scrolled up — so both
 * reaches are symmetric and the direction of travel needs no tracking.
 *
 * What this is *not* is a promise that a page is painted before it is seen. The
 * lookahead is a plan, read from the page the reader is on; a jump, or a flick fast
 * enough to cross four pages before the worker answers, can still outrun it. That is
 * what the page's own near-window is the floor under.
 */
export const RENDER_AHEAD_PAGES = 4;

/**
 * How many pages either side of the reader keep their bitmap and their layers.
 *
 * Far enough that going back over a few spreads costs nothing, near enough that a
 * long document stays within a bounded amount of the webview's memory. This is the
 * reach at 1:1; `retainPages` shortens it as the zoom grows.
 */
export const RETAIN_PAGES = 10;

/**
 * The retaining reach at a zoom.
 *
 * A bitmap's size grows with the *square* of the zoom, so a reach that is right at 1:1
 * is four times the memory at 200%. Dividing by the square keeps the pages that are
 * held to roughly one amount of pixels at every zoom, and never below the paint window
 * (plus a spread) — the page being painted has to be kept, and the gap above the paint
 * window is what stops a scroll that hovers on a boundary from painting and releasing
 * the same page over and over.
 */
export function retainPages(zoom: number): number {
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return Math.max(RENDER_AHEAD_PAGES + 2, Math.round(RETAIN_PAGES / (scale * scale)));
}

/** An inclusive range of page numbers, 1-based like the pages themselves. */
export type PageLookahead = {
  readonly first: number;
  readonly last: number;
};

/**
 * The pages a reader at `anchor` can reach next, as an inclusive range.
 *
 * `anchor` is the page being read — the one the counter names, which is the
 * spread's first page in Two Pages. It is clamped into the document, so a reader
 * on page one is looking at `1..5` rather than at pages that do not exist, and the
 * same at the end: the window shrinks to fit the document instead of running off it.
 *
 * `null` for a document with no pages: there is nothing to paint early.
 */
export function pageLookahead(
  pageCount: number,
  anchor: number,
  ahead: number = RENDER_AHEAD_PAGES,
): PageLookahead | null {
  if (!Number.isFinite(pageCount) || pageCount < 1) return null;
  const lastPage = Math.floor(pageCount);
  const at = Number.isFinite(anchor) ? Math.min(Math.max(Math.round(anchor), 1), lastPage) : 1;
  const reach = Math.max(0, Math.floor(ahead));
  return {
    first: Math.max(1, at - reach),
    last: Math.min(lastPage, at + reach),
  };
}

/** Whether `page` is inside the window. A page with no window at all is not. */
export function withinLookahead(window: PageLookahead | null, page: number): boolean {
  return window !== null && page >= window.first && page <= window.last;
}
