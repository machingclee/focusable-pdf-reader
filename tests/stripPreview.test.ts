import { describe, expect, test } from "bun:test";
import { PREVIEW_MAX_SCALE, previewAspectRatio, previewWidthCapPx } from "../src/stripPreview";
import { stripBandLayout } from "../src/stripBand";

const band = { page_number: 3, top: 100, height: 80, page_width: 595 };

describe("previewWidthCapPx", () => {
  test("the widest a band is drawn is a multiple of its page's width", () => {
    // A strip is a slice of paper: it may be enlarged to be readable in a wide
    // column, but not to the point of turning body text into headlines.
    expect(previewWidthCapPx(band)).toBeCloseTo(595 * PREVIEW_MAX_SCALE, 6);
    expect(previewWidthCapPx({ ...band, page_width: 612 })).toBeCloseTo(612 * PREVIEW_MAX_SCALE, 6);
  });

  test("a normal column is filled, a very wide one is not blown up", () => {
    // A laptop's Notes column is about two pages across (a 595 pt page in a
    // ~1200 px column), so the ceiling has to clear that or the strip can never
    // use the column it sits in. Past it the band stops growing rather than
    // turning body text into headlines.
    expect(PREVIEW_MAX_SCALE).toBeGreaterThanOrEqual(2);
    expect(PREVIEW_MAX_SCALE).toBeLessThanOrEqual(4);
  });

  test("a page width the row cannot vouch for means no cap at all", () => {
    // A hand-edited or old row: better to draw the band as wide as the card than
    // to shrink a real strip to nothing on a guess.
    for (const page_width of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(previewWidthCapPx({ ...band, page_width })).toBeNull();
    }
  });
});

describe("previewAspectRatio", () => {
  test("is the band's shape, so the box can be reserved before the paint", () => {
    // A 595 × 42 pt strip is 14.17 times wider than it is tall, whether the column
    // draws it 300 px wide or 1200.
    expect(previewAspectRatio({ page_width: 595, height: 42 })).toBeCloseTo(595 / 42, 6);
    expect(previewAspectRatio({ page_width: 612, height: 612 })).toBe(1);
  });

  test("reserves the same box the canvas is painted into", () => {
    // The point of the number is that the reserved height *is* the painted height:
    // a preview that lands in a taller box is what moved the list under the reader.
    for (const targetWidth of [300, 388, 776, 1600]) {
      const layout = stripBandLayout(595, { top: 120, height: 84 }, targetWidth);
      const ratio = previewAspectRatio({ page_width: 595, height: 84 });
      expect(ratio).not.toBeNull();
      // The paint rounds to whole device pixels; the CSS ratio does not.
      const reservedHeight = targetWidth / (ratio as number);
      expect(Math.abs(reservedHeight - layout.height)).toBeLessThanOrEqual(1);
    }
  });

  test("a strip of no height, or a page of no width, has no shape to reserve", () => {
    // Nothing to divide by, and nothing to draw: those rows keep the preview's floor
    // until their picture says otherwise (see `.notes-shot canvas.is-unmeasured`).
    for (const height of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(previewAspectRatio({ page_width: 595, height })).toBeNull();
    }
    for (const page_width of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(previewAspectRatio({ page_width, height: 42 })).toBeNull();
    }
  });
});
