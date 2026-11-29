import { describe, expect, test } from "bun:test";
import { NO_PAN, panAndScroll, type PanCorrection } from "../src/zoomPan";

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

  test("an axis with range takes no offset on the column, even past its end", () => {
    // This is the case that used to strand the reader. 40 pixels of range left and
    // 150 needed: the scroller gives its last 40, and the other 110 used to become
    // the column's offset — which made the first 110px of the document unreachable
    // for good, because a translate cannot be scrolled back. The point drifts
    // instead, and every part of the document stays where the offsets can reach it.
    const result = panAndScroll(
      at({ scroll: { x: 960, y: 0 }, error: { x: 150, y: 0 }, pan: { x: 0, y: 0 } }),
    );
    expect(result.scroll).toEqual({ x: 1000, y: 0 });
    expect(result.pan).toEqual(NO_PAN);
    // 110 pixels short of what was asked for, and reachable.
    expect(displaced(result).x).toBe(-1000);
  });

  test("the top of the document drifts rather than displacing the column", () => {
    // At the first page there is nothing above it to scroll to, so a correction that
    // wants to move the pages down cannot be had. It used to be carried as 120px of
    // column offset, which put the last 120px of the document out of reach.
    const result = panAndScroll(at({ scroll: { x: 0, y: 0 }, error: { x: 0, y: -120 } }));
    expect(result.scroll).toEqual({ x: 0, y: 0 });
    expect(result.pan).toEqual(NO_PAN);
  });

  test("an offset already carried is folded back into the scroller", () => {
    // A displacement the column is holding is the same movement as the scroller
    // taking the opposite offset, so it is put back the moment there is room: the
    // content does not move, it is only expressed where it can be scrolled.
    const held = { x: 12, y: 0 };
    const result = panAndScroll(at({ scroll: { x: 300, y: 0 }, pan: held }));
    expect(result.pan).toEqual(NO_PAN);
    expect(result.scroll.x).toBe(288);
    // The reader's view of it is unchanged: -300 + 12 before, -288 now.
    expect(displaced(result).x).toBe(-288);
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

  test("an offset carried on a rangeless axis goes when a range opens under it", () => {
    // Zooming in on a sheet that fitted gives it a range. The old displacement is
    // measured as part of the distance to cover, so the scroller takes what it can
    // and the column is left carrying nothing.
    const result = panAndScroll(
      at({ limit: { x: 600, y: 1000 }, error: { x: -260, y: 0 }, pan: { x: 100, y: 0 } }),
    );
    expect(result.pan).toEqual(NO_PAN);
    expect(result.scroll).toEqual({ x: 0, y: 0 });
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
