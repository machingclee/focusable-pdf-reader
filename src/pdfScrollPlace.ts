/**
 * Where a reader left a PDF: the page under the top of the window, and how far
 * into that page the window is.
 *
 * A raw `scrollTop` is only true at the zoom it was read at. An open fits the
 * page to the window, so the number that survives a switch is a fraction of the
 * page itself. Putting that fraction back under the top of the window lands on
 * the same line after the fit.
 */
export type PdfScrollPlace = {
  /** 1-based page under the top edge of the scroller. */
  page: number;
  /** 0 is that page's top edge, 1 is its bottom edge. */
  fracY: number;
  /** 0 is that page's left edge, 1 is its right edge. */
  fracX: number;
};

/** One page's box, in the same coordinate space as the viewport edge. */
export type PdfScrollPageBox = {
  page: number;
  top: number;
  bottom: number;
  left: number;
  width: number;
  height: number;
};

function unit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/**
 * The page the viewport's top edge has reached, and how far into it.
 *
 * Pages are in reading order. The first one that still extends below the top
 * edge is the one on screen; a top edge in the gap above it counts as that
 * page's start. Past the last page, the place is the end of the last page.
 */
export function pdfScrollPlaceFromBoxes(
  viewport: { top: number; left: number; width: number },
  pages: PdfScrollPageBox[],
): PdfScrollPlace | null {
  const first = pages[0];
  if (!first) return null;
  let page = pages[pages.length - 1] ?? first;
  for (const box of pages) {
    if (box.bottom > viewport.top + 1) {
      page = box;
      break;
    }
  }
  if (!Number.isFinite(page.page) || page.page < 1 || page.height <= 0) return null;
  // A page that fits across the window is centred by the column, not by a
  // horizontal scroll. Remembering a fraction there would pin its left edge to
  // the window on the way back.
  const fracX =
    page.width > viewport.width ? unit((viewport.left - page.left) / page.width) : 0;
  return {
    page: page.page,
    fracY: unit((viewport.top - page.top) / page.height),
    fracX,
  };
}

/** The place the scroller is standing on, or null when it has no page yet. */
export function readPdfScrollPlace(scroller: HTMLElement): PdfScrollPlace | null {
  const viewport = scroller.getBoundingClientRect();
  const pages: PdfScrollPageBox[] = [];
  for (const node of scroller.querySelectorAll<HTMLElement>("[data-page]")) {
    const page = Number(node.dataset.page);
    const box = node.getBoundingClientRect();
    pages.push({
      page,
      top: box.top,
      bottom: box.bottom,
      left: box.left,
      width: box.width,
      height: box.height,
    });
  }
  return pdfScrollPlaceFromBoxes(
    { top: viewport.top, left: viewport.left, width: viewport.width },
    pages,
  );
}
