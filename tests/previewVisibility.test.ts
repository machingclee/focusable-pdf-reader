/**
 * When a preview is close enough to be painted.
 *
 * The rule is pure arithmetic on boxes, so it is held still here: the list moving
 * under the reader is what the app does with the answer, and that is the thumbnail's
 * business. What is tested is the answer itself, because it is the answer that
 * decides whether a card a fast flick went past is ever painted at all.
 */
import { describe, expect, test } from "bun:test";
import { PREVIEW_PRELOAD_PX, boxWithinViewport } from "../src/previewVisibility";

const viewport = { top: 0, bottom: 800 };

describe("boxWithinViewport", () => {
  test("a row on screen is in reach", () => {
    expect(boxWithinViewport({ top: 100, bottom: 300 }, viewport, PREVIEW_PRELOAD_PX)).toBe(true);
    // Straddling an edge counts: half a card is visible.
    expect(boxWithinViewport({ top: -40, bottom: 20 }, viewport, PREVIEW_PRELOAD_PX)).toBe(true);
    expect(boxWithinViewport({ top: 780, bottom: 900 }, viewport, PREVIEW_PRELOAD_PX)).toBe(true);
  });

  test("a row just past an edge is still in reach: that is the preload", () => {
    // The work has to start before the row is read, or the reader scrolls into an
    // empty box.
    expect(boxWithinViewport({ top: 850, bottom: 1000 }, viewport, PREVIEW_PRELOAD_PX)).toBe(true);
    expect(boxWithinViewport({ top: -300, bottom: -100 }, viewport, PREVIEW_PRELOAD_PX)).toBe(true);
  });

  test("a row far off the screen is left alone", () => {
    // The list is a scroller of its own: a row a screenful below it costs nothing
    // until it is nearly read.
    expect(boxWithinViewport({ top: 2000, bottom: 2300 }, viewport, PREVIEW_PRELOAD_PX)).toBe(false);
    expect(boxWithinViewport({ top: -2000, bottom: -1700 }, viewport, PREVIEW_PRELOAD_PX)).toBe(false);
  });

  test("the margin is all that moves the line", () => {
    const box = { top: 1000, bottom: 1200 };
    expect(boxWithinViewport(box, viewport, 100)).toBe(false);
    // Reaching the box' top edge exactly is a hit, and one pixel short is not.
    expect(boxWithinViewport(box, viewport, 200)).toBe(false);
    expect(boxWithinViewport(box, viewport, 201)).toBe(true);
  });

  test("the preload covers about a screenful, not the whole document", () => {
    // Wide enough that a normal wheel or trackpad step does not outrun the work,
    // and far from enough to paint a hundred notes at once.
    expect(PREVIEW_PRELOAD_PX).toBeGreaterThanOrEqual(200);
    expect(PREVIEW_PRELOAD_PX).toBeLessThanOrEqual(600);
  });
});
