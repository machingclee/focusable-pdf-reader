/**
 * When a page restore may be answered, and whether the scroll it wrote landed.
 *
 * A document arrives on screen in pieces: the pages are parsed, the column is laid
 * out at a zoom, and only then is a scroll offset *a place in the document* rather
 * than a number written into a box with no height yet. A restore — "open this
 * document standing on this strip" — is asked for by the open, which knows the file
 * has been read but not that the page area has been measured, and by a window that
 * may have been created a frame ago.
 *
 * Two questions decide whether the request may be answered now, and both are asked
 * here, without the DOM:
 *
 * - **Is there anything to scroll yet?** ({@link restoreReady}) A page area that is
 *   still zero wide or tall, or a page with no height, is a layout that has not
 *   happened; a scroll written into it is clamped to nothing, and the request is
 *   consumed by a move nobody can see. That was the bug: the window opened on page
 *   one because the strip's scroll was thrown away before the pages had a size.
 * - **Did the scroller take the offset?** ({@link restoreLanded}) The browser clamps
 *   the write to the scroller's own range and may snap it to a whole pixel, so the
 *   answer is that clamped offset with a pixel of slack. A value that does not match
 *   means the pages changed shape under the write — the layout landed *during* the
 *   pass — so the request stays written down and the next frame tries again.
 *
 * The caller keeps the request until both answers say yes; an unanswered restore
 * that has simply run out of frames stays pending, and whatever re-runs the pass (a
 * tab switch, a zoom, another open) picks it up.
 */

import { annotationPointFrac } from "./annotation";
import type { PdfScrollPlace } from "./pdfScrollPlace";

/** The page area's measured size, in CSS px. */
export type RestoreArea = { width: number; height: number };

/** The page element a restore is about: its own box on screen. */
export type RestorePageBox = { height: number };

/**
 * The concrete place a restore asks the scroller to land on.
 *
 * One discriminated union for all four kinds of restore — a saved note's band,
 * a referenced annotation pin, a remembered scroll offset, or the top of a page —
 * so the hold window and post-open rescales re-align every kind the same way.
 */
export type RestoreTarget =
  | { kind: "strip"; page: number; fracY: number }
  | { kind: "annotation"; page: number; id: number; fracY: number }
  | { kind: "scroll"; page: number; scroll: PdfScrollPlace }
  | { kind: "page"; page: number };

/**
 * Turn pending restore refs into the single target `usePlaceRestore` should place.
 *
 * A band or a pin owns the place over any remembered scroll line from an earlier
 * session. Returns `null` when an annotation needs its page's PDF height and that
 * height is not available yet.
 */
export function resolveRestoreTarget(input: {
  page: number;
  strip: { fracY: number } | null;
  annotation: { id: number; y: number } | null;
  scroll: PdfScrollPlace | null;
  pageHeight: number;
}): RestoreTarget | null {
  if (input.strip) {
    return { kind: "strip", page: input.page, fracY: input.strip.fracY };
  }
  if (input.annotation) {
    if (input.pageHeight <= 0) return null;
    return {
      kind: "annotation",
      page: input.page,
      id: input.annotation.id,
      fracY: annotationPointFrac(input.annotation, input.pageHeight),
    };
  }
  if (input.scroll) {
    return { kind: "scroll", page: input.page, scroll: input.scroll };
  }
  return { kind: "page", page: input.page };
}

/**
 * Is the document laid out enough for "stand on this page" to mean anything?
 *
 * False while the page area or the page itself has no size. That is a frame or two
 * after a window is created, and a tab switch's first commit; it is never a state
 * the reader can see.
 */
export function restoreReady(area: RestoreArea, page: RestorePageBox): boolean {
  return area.width > 0 && area.height > 0 && page.height > 0;
}

/**
 * Did the scroller take the offset the restore asked for?
 *
 * `requested` is what the placement maths wanted, `actual` is what the scroller
 * reads back, and `maxScrollTop` is where its own range ends — the offset the
 * browser would clamp to. A pixel of slack absorbs the whole-pixel snapping some
 * webviews do on `scrollTop`.
 */
export function restoreLanded(requested: number, actual: number, maxScrollTop: number): boolean {
  const wanted = Math.min(Math.max(0, requested), Math.max(0, maxScrollTop));
  return Math.abs(actual - wanted) <= 1;
}
