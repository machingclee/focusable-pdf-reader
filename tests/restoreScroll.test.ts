/**
 * The gate a page restore waits behind, and the check that its scroll landed.
 *
 * Both exist because a window opened on a passage once opened on page one instead:
 * the strip was parked, the scroll was written, and the page area it was written
 * into had no height yet, so the offset was clamped away and the request had
 * already been consumed. These are the two answers that stop that — see
 * `restoreScroll.ts`.
 */
import { describe, expect, test } from "bun:test";
import { restoreLanded, restoreReady } from "../src/restoreScroll";

describe("restoreReady", () => {
  test("a page area with no size is not laid out yet", () => {
    // A window created a frame ago, and the first commit of a tab switch.
    expect(restoreReady({ width: 0, height: 0 }, { height: 700 })).toBe(false);
    expect(restoreReady({ width: 900, height: 0 }, { height: 700 })).toBe(false);
    expect(restoreReady({ width: 0, height: 800 }, { height: 700 })).toBe(false);
  });

  test("a page with no height is not laid out yet", () => {
    // The column has its box; the page inside it does not (yet).
    expect(restoreReady({ width: 900, height: 800 }, { height: 0 })).toBe(false);
  });

  test("a measured area and page can be restored", () => {
    expect(restoreReady({ width: 900, height: 800 }, { height: 700 })).toBe(true);
  });
});

describe("restoreLanded", () => {
  test("the offset the scroller reads back is the one asked for", () => {
    expect(restoreLanded(4300, 4300, 5000)).toBe(true);
  });

  test("a whole-pixel snap is still a landing", () => {
    // Some webviews snap `scrollTop`; the fraction is not a place in the document.
    expect(restoreLanded(4300.6, 4300, 5000)).toBe(true);
    expect(restoreLanded(4300.6, 4302, 5000)).toBe(false);
  });

  test("a write past the end of the document lands where the browser clamps it", () => {
    // The last page's strip cannot reach the reading line: the scroller stops at its
    // own end and the band follows the page there (`placeStripPoint`).
    expect(restoreLanded(9999, 5000, 5000)).toBe(true);
    expect(restoreLanded(9999, 4200, 5000)).toBe(false);
  });

  test("a negative offset lands at the top", () => {
    expect(restoreLanded(-120, 0, 5000)).toBe(true);
    expect(restoreLanded(-120, 90, 5000)).toBe(false);
  });

  test("a document that cannot scroll anywhere has landed at zero", () => {
    // One page smaller than the page area: there is no place to scroll to, and the
    // band is placed on the page instead.
    expect(restoreLanded(0, 0, 0)).toBe(true);
    expect(restoreLanded(300, 0, 0)).toBe(true);
  });

  test("a layout that moved under the write did not land", () => {
    // The boxes were the wrong shape when the offset was measured: the request is
    // kept and the next frame tries again.
    expect(restoreLanded(1200, 900, 5000)).toBe(false);
  });
});
