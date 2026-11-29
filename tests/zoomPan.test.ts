import { describe, expect, test } from "bun:test";
import { NO_PAN, foldPan, panAndScroll, type PanCorrection } from "../src/zoomPan";

const at = (over: Partial<PanCorrection> = {}): PanCorrection => ({
  error: { x: 0, y: 0 },
  scroll: { x: 0, y: 0 },
  limit: { x: 1000, y: 1000 },
  pan: NO_PAN,
  ...over,
});

/** Where the content ends up, which is the one thing every case has to agree on. */
const displaced = (result: { scroll: { x: number; y: number }; pan: { x: number; y: number } }) => ({
  x: result.pan.x - result.scroll.x,
  y: result.pan.y - result.scroll.y,
});

describe("panAndScroll", () => {
  test("with room to scroll, the scroller does all of it", () => {
    const result = panAndScroll(at({ scroll: { x: 200, y: 300 }, error: { x: -50, y: 40 } }));
    expect(result.scroll).toEqual({ x: 150, y: 340 });
    expect(result.pan).toEqual(NO_PAN);
  });

  test("a sheet that cannot scroll is carried by the page column", () => {
    // A page narrower than the page area has no horizontal range at all: the offset
    // is pinned at zero, so the word can only be held by the column moving itself.
    // The error is negative — the page point sits left of the pointer — so the page
    // has to come right, which is a positive displacement.
    const result = panAndScroll(at({ limit: { x: 0, y: 400 }, error: { x: -200, y: 30 } }));
    expect(result.scroll).toEqual({ x: 0, y: 30 });
    expect(result.pan).toEqual({ x: 200, y: 0 });
  });

  test("past the end of a range, the rest is carried rather than discarded", () => {
    // 40 pixels of range left and 150 needed: the scroller gives its last 40 and the
    // other 110 stay on the column. Dropping them instead is what snapped a page
    // sideways when a zoom widened a spread enough to have a range: the offset taken
    // while it fitted was most of a page, and it went in one step.
    const result = panAndScroll(
      at({ scroll: { x: 960, y: 0 }, error: { x: 150, y: 0 }, pan: { x: 0, y: 0 } }),
    );
    expect(result.scroll).toEqual({ x: 1000, y: 0 });
    expect(result.pan).toEqual({ x: -110, y: 0 });
    expect(displaced(result).x).toBe(-1110);
  });

  test("the top of the document is carried the same way", () => {
    // At the first page there is nothing above it to scroll to, so a correction that
    // has to move the pages down leaves the scroller at zero and the column with the
    // displacement.
    const result = panAndScroll(at({ scroll: { x: 0, y: 0 }, error: { x: 0, y: -120 } }));
    expect(result.scroll).toEqual({ x: 0, y: 0 });
    expect(result.pan).toEqual({ x: 0, y: 120 });
  });

  test("an offset already carried is folded into the scroller where it can be", () => {
    // A displacement the column holds is the same movement as the scroller taking the
    // opposite offset, so it goes where the reader can scroll it back the moment there
    // is room. The content does not move: -300 + 12 before, -288 now.
    const result = panAndScroll(at({ scroll: { x: 300, y: 0 }, pan: { x: 12, y: 0 } }));
    expect(result.pan).toEqual(NO_PAN);
    expect(result.scroll.x).toBe(288);
    expect(displaced(result).x).toBe(-288);
  });

  test("what the offsets cannot hold, the column still keeps", () => {
    // The case that has no better answer: the correction wants to go further left than
    // the range reaches, so the column holds the rest. Known cost — see the note in
    // `zoomPan` on folding it back when the reader scrolls.
    const result = panAndScroll(
      at({ limit: { x: 600, y: 1000 }, error: { x: -260, y: 0 }, pan: { x: 100, y: 0 } }),
    );
    expect(result.scroll).toEqual({ x: 0, y: 0 });
    expect(result.pan).toEqual({ x: 360, y: 0 });
  });

  test("an axis with no range keeps the offset, and a second correction adds to it", () => {
    // Two notches of a wheel are two corrections against the pages the first one
    // left, so the displacement accumulates rather than starting over.
    const first = panAndScroll(at({ limit: { x: 0, y: 1000 }, error: { x: -80, y: 0 } }));
    expect(first.pan).toEqual({ x: 80, y: 0 });
    const second = panAndScroll(
      at({ limit: { x: 0, y: 1000 }, error: { x: -50, y: 0 }, pan: first.pan }),
    );
    expect(second.pan).toEqual({ x: 130, y: 0 });
  });


  test("a limit below zero is no range, never a negative offset", () => {
    const result = panAndScroll(
      at({ limit: { x: -40, y: -10 }, error: { x: 20, y: 20 } }),
    );
    expect(result.scroll).toEqual({ x: 0, y: 0 });
    expect(result.pan).toEqual({ x: -20, y: -20 });
  });

  test("no error changes nothing visible", () => {
    const result = panAndScroll(at({ scroll: { x: 300, y: 40 }, pan: { x: 12, y: -8 } }));
    // The displacement is the same one it was: the column's 12px was handed to the
    // scroller, and the page has not moved.
    expect(displaced(result)).toEqual({ x: -288, y: -48 });
  });

  test("the two axes are decided apart", () => {
    // A sheet that fits sideways but not downwards: the column holds the horizontal
    // word and the scroller does all of the vertical one.
    const result = panAndScroll(
      at({ limit: { x: 0, y: 800 }, error: { x: -90, y: 200 }, scroll: { x: 0, y: 100 } }),
    );
    expect(result.pan).toEqual({ x: 90, y: 0 });
    expect(result.scroll).toEqual({ x: 0, y: 300 });
  });
});

describe("foldPan", () => {
  /** Where the content is displaced to, which a fold must never change. */
  const off = (r: { scroll: { x: number; y: number }; pan: { x: number; y: number } }) => ({
    x: r.pan.x - r.scroll.x,
    y: r.pan.y - r.scroll.y,
  });

  test("an offset the range can hold is handed back, and nothing moves", () => {
    // The case the whole thing exists for: 110px that a translate put to the left of
    // `scrollLeft = 0`. Folded, they sit at scrollLeft 110 instead, so the reader can
    // scroll back to them — and because only the way the position is written down
    // changes, the page does not move by a pixel.
    const result = foldPan({ scroll: { x: 0, y: 0 }, limit: { x: 1000, y: 1000 }, pan: { x: -110, y: 0 } })!;
    expect(result).not.toBeNull();
    expect(result.scroll).toEqual({ x: 110, y: 0 });
    expect(result.pan).toEqual(NO_PAN);
    expect(off(result)).toEqual({ x: -110, y: 0 });
  });

  test("the far end of the range is left alone", () => {
    // At scrollLeft = max there is no room to add 110, so the offset stays. Folding it
    // here would have to move the pages, which is the one thing a fold must not do.
    expect(
      foldPan({ scroll: { x: 1000, y: 0 }, limit: { x: 1000, y: 1000 }, pan: { x: -110, y: 0 } }),
    ).toBeNull();
  });

  test("an offset that would need a negative offset is left alone", () => {
    expect(
      foldPan({ scroll: { x: 0, y: 0 }, limit: { x: 1000, y: 1000 }, pan: { x: 200, y: 0 } }),
    ).toBeNull();
  });

  test("an offset at the far end of a fit can be folded there", () => {
    // Pages pushed right, reader scrolled to the end: the fold takes 200 off the
    // offsets so the range that was hidden past the end comes back into reach.
    const result = foldPan({ scroll: { x: 1000, y: 0 }, limit: { x: 1000, y: 1000 }, pan: { x: 200, y: 0 } })!;
    expect(result.scroll).toEqual({ x: 800, y: 0 });
    expect(result.pan).toEqual(NO_PAN);
    expect(off(result)).toEqual({ x: -800, y: 0 });
  });

  test("nothing to give back is null, not a write", () => {
    expect(foldPan({ scroll: { x: 0, y: 0 }, limit: { x: 1000, y: 1000 }, pan: NO_PAN })).toBeNull();
  });

  test("the two axes fold apart", () => {
    // The horizontal offset has room to go back and the vertical one does not.
    const result = foldPan({ scroll: { x: 0, y: 500 }, limit: { x: 1000, y: 500 }, pan: { x: -80, y: -40 } })!;
    expect(result.scroll).toEqual({ x: 80, y: 500 });
    expect(result.pan).toEqual({ x: 0, y: -40 });
    expect(off(result)).toEqual({ x: -80, y: -540 });
  });
});
