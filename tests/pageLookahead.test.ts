/**
 * How far the render window reaches, and where it stops.
 *
 * The window is what a page is painted by before the scroll reaches it, so the two
 * things worth pinning down are its *width* — four pages either side, at every zoom,
 * because the distance is pages and not pixels — and that it is clamped into the
 * document at both ends, where a window that ran off would ask for pages that do not
 * exist and quietly stop painting the ones that do.
 */
import { describe, expect, test } from "bun:test";
import {
  pageLookahead,
  RENDER_AHEAD_PAGES,
  retainPages,
  RETAIN_PAGES,
  withinLookahead,
} from "../src/pageLookahead";

describe("pageLookahead", () => {
  test("reaches the same number of pages in both directions", () => {
    // Behind as well as ahead: a reader goes back over a paragraph as often as
    // forward, and a window that only looked down would repaint on the way up.
    expect(pageLookahead(200, 100)).toEqual({ first: 96, last: 104 });
    expect(RENDER_AHEAD_PAGES).toBe(4);
  });

  test("shrinks to fit the document at either end", () => {
    // A window off the end would be asking for pages that are not there.
    expect(pageLookahead(200, 1)).toEqual({ first: 1, last: 5 });
    expect(pageLookahead(200, 200)).toEqual({ first: 196, last: 200 });
  });

  test("a document shorter than the window is covered whole", () => {
    expect(pageLookahead(3, 2)).toEqual({ first: 1, last: 3 });
  });

  test("the anchor is clamped into the document, not rejected", () => {
    // The reading page is read from the store, which is a page number that can be
    // left over from another document for a moment.
    expect(pageLookahead(10, 0)).toEqual({ first: 1, last: 5 });
    expect(pageLookahead(10, -3)).toEqual({ first: 1, last: 5 });
    expect(pageLookahead(10, 99)).toEqual({ first: 6, last: 10 });
    expect(pageLookahead(10, Number.NaN)).toEqual({ first: 1, last: 5 });
  });

  test("no pages, no window", () => {
    expect(pageLookahead(0, 1)).toBeNull();
    expect(pageLookahead(-1, 1)).toBeNull();
  });

  test("the reach is configurable, and a reach of nothing is the page itself", () => {
    expect(pageLookahead(10, 5, 1)).toEqual({ first: 4, last: 6 });
    expect(pageLookahead(10, 5, 0)).toEqual({ first: 5, last: 5 });
  });
});

describe("the two reaches", () => {
  test("keeping reaches further than painting, and every painted page is kept", () => {
    // The gap between the two is the whole point: a page is not dropped the moment it
    // leaves the paint window, so scrolling back over a spread costs nothing.
    expect(RETAIN_PAGES).toBeGreaterThan(RENDER_AHEAD_PAGES);
    const painted = pageLookahead(200, 100, RENDER_AHEAD_PAGES)!;
    const kept = pageLookahead(200, 100, RETAIN_PAGES)!;
    expect(kept.first).toBeLessThan(painted.first);
    expect(kept.last).toBeGreaterThan(painted.last);
  });
});

describe("retainPages", () => {
  test("is the full reach at 1:1", () => {
    expect(retainPages(1)).toBe(RETAIN_PAGES);
  });

  test("shortens as the zoom grows, and stops at the paint window", () => {
    // 200% is four times the pixels per page, so holding a quarter of the pages is the
    // same memory — but the reach never falls to the paint window itself, because a
    // page being painted has to be kept.
    expect(retainPages(1.1)).toBe(8);
    expect(retainPages(1.25)).toBe(6);
    expect(retainPages(2)).toBe(6);
    expect(retainPages(2)).toBeGreaterThan(RENDER_AHEAD_PAGES);
  });

  test("never falls below the paint window, so a page is never released while painted", () => {
    // Releasing a page inside the paint window would have it repaint on the next
    // scroll, and a reader hovering on a boundary would paint the same page forever.
    for (const zoom of [1, 2, 4, 8]) {
      expect(retainPages(zoom)).toBeGreaterThan(RENDER_AHEAD_PAGES);
    }
  });

  test("a zoom that is not a number falls back to 1:1", () => {
    expect(retainPages(Number.NaN)).toBe(RETAIN_PAGES);
    expect(retainPages(0)).toBe(RETAIN_PAGES);
  });
});

describe("withinLookahead", () => {
  const window = { first: 4, last: 12 };

  test("both ends are inside it", () => {
    expect(withinLookahead(window, 4)).toBe(true);
    expect(withinLookahead(window, 12)).toBe(true);
  });

  test("one page past either end is outside it", () => {
    expect(withinLookahead(window, 3)).toBe(false);
    expect(withinLookahead(window, 13)).toBe(false);
  });

  test("with no window at all nothing is inside it", () => {
    expect(withinLookahead(null, 4)).toBe(false);
  });
});
