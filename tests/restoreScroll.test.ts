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
import { resolveRestoreTarget, restoreLanded, restoreReady } from "../src/restoreScroll";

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

describe("resolveRestoreTarget", () => {
  test("a pending annotation overrides a remembered scroll line and computes its page fraction", () => {
    expect(
      resolveRestoreTarget({
        page: 5,
        strip: null,
        annotation: { id: 42, y: 200 },
        scroll: { page: 5, fracY: 0.75, fracX: 0 },
        pageHeight: 800,
      }),
    ).toEqual({
      kind: "annotation",
      page: 5,
      id: 42,
      fracY: 0.25,
    });
  });

  test("an annotation waits when its page height is not known yet", () => {
    expect(
      resolveRestoreTarget({
        page: 5,
        strip: null,
        annotation: { id: 42, y: 200 },
        scroll: { page: 5, fracY: 0.5, fracX: 0 },
        pageHeight: 0,
      }),
    ).toBeNull();
  });

  test("a pending strip takes precedence over both annotation and remembered scroll", () => {
    expect(
      resolveRestoreTarget({
        page: 3,
        strip: { fracY: 0.4 },
        annotation: { id: 42, y: 200 },
        scroll: { page: 3, fracY: 0.8, fracX: 0 },
        pageHeight: 800,
      }),
    ).toEqual({
      kind: "strip",
      page: 3,
      fracY: 0.4,
    });
  });

  test("falls back to a remembered scroll place, then the top of the page", () => {
    const scroll = { page: 2, fracY: 0.35, fracX: 0.1 };
    expect(
      resolveRestoreTarget({
        page: 2,
        strip: null,
        annotation: null,
        scroll,
        pageHeight: 800,
      }),
    ).toEqual({
      kind: "scroll",
      page: 2,
      scroll,
    });

    expect(
      resolveRestoreTarget({
        page: 2,
        strip: null,
        annotation: null,
        scroll: null,
        pageHeight: 800,
      }),
    ).toEqual({
      kind: "page",
      page: 2,
    });
  });
});
