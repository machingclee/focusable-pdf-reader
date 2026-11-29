/**
 * The reading band as a scroll mark remembers it.
 *
 * A mark is walked back to long after it was taken, in a window that may have been
 * resized or re-zoomed since. These are the two questions that has to answer: what
 * of the band travels (a passage lock, or a fraction of the reading area), and
 * where the band stands when the reader arrives.
 */
import { describe, expect, test } from "bun:test";
import { bandPlacement, bandSnapshot, type BandState } from "../src/scrollBand";

const state = (over: Partial<BandState> = {}): BandState => ({
  on: true,
  heightPt: 120,
  stripId: 7,
  lock: null,
  centerY: null,
  stageHeight: 800,
  ...over,
});

describe("bandSnapshot", () => {
  test("no band is remembered when focus mode is off", () => {
    expect(bandSnapshot(state({ on: false, lock: { page: 3, fracY: 0.4 } }))).toBeNull();
  });

  test("a band locked to a passage keeps the lock and no screen place", () => {
    expect(bandSnapshot(state({ lock: { page: 3, fracY: 0.4 }, centerY: 300 }))).toEqual({
      heightPt: 120,
      stripId: 7,
      lock: { page: 3, fracY: 0.4 },
      centerFrac: null,
    });
  });

  test("a band standing in the reading area keeps a fraction of the stage", () => {
    expect(bandSnapshot(state({ centerY: 200, stageHeight: 800 }))).toEqual({
      heightPt: 120,
      stripId: 7,
      lock: null,
      centerFrac: 0.25,
    });
  });

  test("a band that was never measured stands in the middle", () => {
    expect(bandSnapshot(state({ centerY: null, stageHeight: 800 }))?.centerFrac).toBe(0.5);
  });

  test("an unmeasured stage leaves no fraction to keep", () => {
    // The window was created a frame ago: a fraction of nothing would be a place
    // the mark could never be walked back to, so nothing is recorded.
    expect(bandSnapshot(state({ stageHeight: 0 }))?.centerFrac).toBeNull();
  });

  test("the saved strip travels, and a band of the reader's own has none", () => {
    expect(bandSnapshot(state({ stripId: 12 }))?.stripId).toBe(12);
    expect(bandSnapshot(state({ stripId: null }))?.stripId).toBeNull();
  });
});

describe("bandPlacement", () => {
  const band = {
    heightPt: 120,
    stripId: 7,
    lock: { page: 3, fracY: 0.4 },
    centerFrac: null,
  };

  test("a locked band keeps its page point, and takes no screen place", () => {
    expect(bandPlacement(band, 900)).toEqual({ lock: { page: 3, fracY: 0.4 }, centerY: null });
  });

  test("an unlocked band is placed by its fraction of this stage", () => {
    expect(bandPlacement({ ...band, lock: null, centerFrac: 0.25 }, 900)).toEqual({
      lock: null,
      centerY: 225,
    });
  });

  test("a fraction recorded without a stage falls back to the middle", () => {
    expect(bandPlacement({ ...band, lock: null, centerFrac: null }, 900)).toEqual({
      lock: null,
      centerY: 450,
    });
  });

  test("a stage with no height yet has no centre to give", () => {
    expect(bandPlacement({ ...band, lock: null, centerFrac: 0.25 }, 0)).toEqual({
      lock: null,
      centerY: null,
    });
  });
});
