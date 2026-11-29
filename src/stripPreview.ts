/**
 * The shape of a strip's preview in the notes list, kept apart from the pdf.js
 * plumbing the renderer needs.
 *
 * A saved strip is a slice of a page, so its preview is that slice of paper. Two
 * questions follow from that, and they are the ones here: how wide it may be drawn
 * (`previewWidthCapPx`), and what shape the box is (`previewAspectRatio`) — which is
 * also the card's height, and therefore what the list is laid out at before the
 * picture exists.
 *
 * Separate file, like `stripBand.ts` and `stripSelect.ts`, so it can be tested
 * without dragging a worker, a canvas or Vite's `?url` imports into the runner.
 */

/**
 * How far a strip may be magnified, as a multiple of its page's width.
 *
 * A page is one CSS pixel per PDF point at 100% (see the README), so a 595 pt page
 * is 595 CSS px of paper, and a Notes column a little wider than the window is
 * about two pages across. The preview is meant to be *read*, so it is allowed to
 * grow with the column: this ceiling is set wide enough that it never bites in a
 * normal window (595 pt × 3 = 1785 px of column) and only says "enough" on a very
 * wide one, where the alternative is body text at poster size.
 *
 * This is the one number to change: the drawing width, the paint size and the
 * card's height (which is the band's aspect ratio at that width) all move with it.
 * `1` shows the strip at exactly the size it was cut at; `2` is a column as wide
 * as the window on a laptop.
 */
export const PREVIEW_MAX_SCALE = 2;

/** The part of a saved strip a preview needs to know its size. */
export type PreviewPage = { page_width: number };

/** The part of a saved strip a preview needs to know its shape. */
export type PreviewBand = PreviewPage & { height: number };

/**
 * The band's shape, as the `aspect-ratio` its card may be laid out at *before* the
 * picture exists — or null when the row cannot vouch for it.
 *
 * A strip stores the band's height in PDF points beside its page's width, so the
 * ratio is known the moment the row is read, and the canvas can be given a box of
 * exactly the size the paint will fill. Without it the empty canvas is held at the
 * preview's 54 px floor and the card only reaches its real height when the picture
 * lands, which moves every row under it: a reader who flicks down the list is then
 * carried past the end they aimed at, and the rows around them are still blank.
 *
 * The band's width is the page's, so the ratio is `page_width / height`. A number is
 * what CSS wants (`aspect-ratio: 9.5` is width ÷ height).
 */
export function previewAspectRatio(band: PreviewBand): number | null {
  const { page_width: pageWidth, height } = band;
  if (!Number.isFinite(pageWidth) || pageWidth <= 0) return null;
  if (!Number.isFinite(height) || height <= 0) return null;
  return pageWidth / height;
}

/**
 * The widest a preview is ever drawn, in CSS px: its page's width times
 * `PREVIEW_MAX_SCALE`.
 *
 * `null` when the row does not say how wide its page is — a hand-edited or old
 * row — which means no cap at all, rather than a guess that could shrink a real
 * strip to nothing.
 */
export function previewWidthCapPx(band: PreviewPage): number | null {
  const pageWidth = band.page_width;
  if (!Number.isFinite(pageWidth) || pageWidth <= 0) return null;
  return pageWidth * PREVIEW_MAX_SCALE;
}
