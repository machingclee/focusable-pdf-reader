import { describe, expect, test } from "bun:test";
import { MIN_SELECT_PX, maxStripHeightPt, stripSelectBand } from "../src/stripSelect";
import viewerReducer, {
  DEFAULT_STRIP,
  MIN_STRIP,
  bandDragged,
  initialViewerState,
  stripHeightChanged,
} from "../src/store/slices/viewerSlice";

const base = {
  startY: 300,
  currentY: 300,
  stageHeight: 1000,
  zoom: 1,
  minHeightPt: 10,
  maxHeightPt: 842,
};

describe("stripSelectBand", () => {
  test("dragging down makes the area between the press and the pointer", () => {
    const band = stripSelectBand({ ...base, currentY: 420 });
    expect(band.top).toBe(300);
    expect(band.height).toBe(120);
    expect(band.heightPt).toBe(120);
    expect(band.chosen).toBe(true);
  });

  test("dragging up makes the same area, with the press as the bottom edge", () => {
    // The band has no direction: up and down both describe a slice of the page.
    const down = stripSelectBand({ ...base, currentY: 420 });
    const up = stripSelectBand({ ...base, startY: 420, currentY: 300 });
    expect(up).toEqual({ ...down });
  });

  test("a press that never travelled chose nothing", () => {
    expect(stripSelectBand(base).chosen).toBe(false);
    // A couple of pixels is hand shake, not a strip — and it must not become the
    // minimum height either.
    const shake = stripSelectBand({ ...base, currentY: 300 + MIN_SELECT_PX - 1 });
    expect(shake.chosen).toBe(false);
    expect(stripSelectBand({ ...base, currentY: 300 + MIN_SELECT_PX }).chosen).toBe(true);
  });

  test("the area can span a full PDF page height and stops there with the press edge put", () => {
    // A full A4 page (~842pt) dragged past its own height caps at the page height,
    // not at the old 640pt reading-strip ceiling, and the press edge stays put.
    const band = stripSelectBand({
      ...base,
      startY: 50,
      currentY: 960,
      maxHeightPt: 842,
    });
    expect(band.height).toBe(842);
    expect(band.top).toBe(50);
    expect(band.heightPt).toBe(842);
  });

  test("zoomed out, the drag still covers the full PDF page height and caps at it", () => {
    // A4 page (842pt) at 50% zoom is 421px tall on screen: dragging 500px caps at 421px (842pt).
    const band = stripSelectBand({
      ...base,
      startY: 100,
      currentY: 600,
      zoom: 0.5,
      maxHeightPt: 842,
    });
    expect(band.height).toBe(421);
    expect(band.top).toBe(100);
    expect(band.heightPt).toBe(842);
  });

  test("an upward drag past the maximum keeps the press edge put too", () => {
    const band = stripSelectBand({ ...base, startY: 950, currentY: 20, maxHeightPt: 842 });
    expect(band.height).toBe(842);
    expect(band.top).toBe(108);
    expect(band.heightPt).toBe(842);
  });

  test("the area cannot leave the stage", () => {
    // Released above the stage: the top edge is the stage's own, not negative.
    const band = stripSelectBand({ ...base, startY: 20, currentY: -50 });
    expect(band.top).toBe(0);
    expect(band.height).toBe(20);

    // Pressed below the stage: the bottom edge is the stage's bottom.
    const below = stripSelectBand({ ...base, startY: 980, currentY: 1200 });
    expect(below.top).toBe(980);
    expect(below.height).toBe(20);
  });

  test("points are the pixels over the zoom, so the same area covers the same slice", () => {
    // 200 px at 200% zoom is 100 pt of page; at 50% it is 400 pt.
    expect(stripSelectBand({ ...base, currentY: 500, zoom: 2 }).heightPt).toBe(100);
    expect(stripSelectBand({ ...base, currentY: 500, zoom: 0.5 }).heightPt).toBe(400);
    // The marquee itself stays in screen pixels at every zoom.
    expect(stripSelectBand({ ...base, currentY: 500, zoom: 2 }).height).toBe(200);
  });

  test("a tiny area still becomes the strip's minimum height", () => {
    // 12px at 200% is 6pt, under MIN_STRIP: the band keeps its own floor, while
    // the marquee shows what was actually dragged.
    const band = stripSelectBand({ ...base, currentY: 312, zoom: 2 });
    expect(band.height).toBe(12);
    expect(band.heightPt).toBe(10);
    expect(band.chosen).toBe(true);
  });

  test("a stage with no height, or a nonsense zoom, cannot produce NaN", () => {
    // A stage with no height has no travel to measure, so nothing is chosen.
    const flat = stripSelectBand({ ...base, stageHeight: 0, currentY: 200 });
    expect(flat).toEqual({ top: 0, height: 0, heightPt: 10, chosen: false });

    const broken = stripSelectBand({ ...base, currentY: 400, zoom: 0, stageHeight: Number.NaN });
    expect(Number.isFinite(broken.top)).toBe(true);
    expect(Number.isFinite(broken.height)).toBe(true);
    expect(Number.isFinite(broken.heightPt)).toBe(true);
  });
});

describe("maxStripHeightPt", () => {
  const pages = [
    { index: 1, height: 595 },
    { index: 2, height: 841.89 },
    { index: 3, height: 1200 },
  ];

  test("returns the named page's height", () => {
    expect(maxStripHeightPt(pages, 1)).toBe(595);
    expect(maxStripHeightPt(pages, 2)).toBe(841.89);
    expect(maxStripHeightPt(pages, 3)).toBe(1200);
  });

  test("falls back to the tallest page when no page index matches", () => {
    expect(maxStripHeightPt(pages, null)).toBe(1200);
    expect(maxStripHeightPt(pages, 99)).toBe(1200);
  });

  test("never drops below minHeightPt on a tiny page", () => {
    expect(maxStripHeightPt([{ index: 1, height: 4 }], 1, 10)).toBe(10);
  });

  test("uses the fallback ceiling when no PDF is loaded", () => {
    expect(maxStripHeightPt(null, 1, 10, 640)).toBe(640);
    expect(maxStripHeightPt([], null, 10, 640)).toBe(640);
  });
});

describe("viewerSlice stripHeight", () => {
  test("does not cap stripHeight at 640pt for tall PDF pages", () => {
    const start = initialViewerState({
      pageLayout: "single",
      railOpen: true,
      stripHeight: 841.89,
      stripBlur: 5,
    });
    expect(start.stripHeight).toBe(841.89);

    const resized = viewerReducer(start, stripHeightChanged(1200));
    expect(resized.stripHeight).toBe(1200);

    const dragged = viewerReducer(resized, bandDragged(950.25));
    expect(dragged.stripHeight).toBe(950.25);
  });

  test("still enforces MIN_STRIP and ignores non-finite values", () => {
    const start = initialViewerState({
      pageLayout: "single",
      railOpen: true,
      stripHeight: 2,
      stripBlur: 5,
    });
    expect(start.stripHeight).toBe(MIN_STRIP);

    const floored = viewerReducer(start, stripHeightChanged(3));
    expect(floored.stripHeight).toBe(MIN_STRIP);

    const broken = viewerReducer(start, stripHeightChanged(Number.NaN));
    expect(broken.stripHeight).toBe(DEFAULT_STRIP);
  });
});
