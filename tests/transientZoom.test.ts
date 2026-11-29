/**
 * The gesture's state machine: what it writes, when it writes it, and what it
 * leaves behind.
 *
 * The element is a stub rather than a real one — this runs without a DOM — but it
 * records exactly the three declarations the transient is allowed to touch, which
 * is most of what there is to get wrong: a `transform` written while a commit is
 * landing would scale a page that layout has already sized, and one left on after
 * a gesture would draw the document at a zoom nothing else knows about.
 */
import { describe, expect, test } from "bun:test";
import { createTransientZoom } from "../src/components/stage/createTransientZoom";

/** A column stub: a box, and the three style declarations the transient owns. */
function fakePages(rect: { left: number; top: number; width: number; height: number }) {
  const values: Record<string, string> = {};
  const style: Record<string, unknown> = {
    removeProperty(name: string) {
      // Recorded as `""` rather than deleted: the tests read this record directly,
      // and a declaration the transient let go of reads back empty either way.
      values[propFor(name)] = "";
    },
    setProperty(name: string, value: string) {
      values[propFor(name)] = value;
    },
  };
  for (const property of ["transform", "transformOrigin", "willChange"]) {
    Object.defineProperty(style, property, {
      // A real declaration reads `""` for a property that is not set, and so must
      // this one: `removeProperty` is how the transient lets go.
      get: () => values[property] ?? "",
      set: (value: string) => {
        values[property] = value;
      },
      enumerable: true,
    });
  }
  return {
    element: { isConnected: true, style, getBoundingClientRect: () => rect },
    values,
  };
}

function propFor(cssName: string): string {
  return cssName.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

const RECT = { left: 100, top: 50, width: 800, height: 1000 };
const FOCUS = { x: 400, y: 300 };

function makeZoom(startZoom = 1, rect = RECT) {
  const { element, values } = fakePages(rect);
  const scrollerRef = { current: { querySelector: () => element } as unknown as HTMLElement };
  const panRef = { current: { x: 10, y: 20 } };
  const zoomRef = { current: startZoom };
  const transient = createTransientZoom({
    scrollerRef: scrollerRef as never,
    panRef,
    zoomRef,
  });
  return { transient, values, element, panRef, zoomRef };
}

describe("createTransientZoom", () => {
  test("a gesture sizes itself about the fingers and nothing else", () => {
    const { transient, values } = makeZoom();
    expect(transient.begin(FOCUS)).toBe(true);
    // The frame is taken before anything is scaled: 400-100 across, 300-50 down.
    expect(values.transformOrigin).toBe("300px 250px");
    // At rest the scale is the column's own offset, which is where layout has it.
    expect(values.transform).toBe("translate3d(10px, 20px, 0) scale(1)");
    // Kept as a compositor hint for exactly as long as the gesture lasts.
    expect(values.willChange).toBe("transform");
  });

  test("following the fingers is a scale on the gesture's own base", () => {
    const { transient, values } = makeZoom(2);
    transient.begin(FOCUS);
    transient.follow(4, FOCUS);
    // Asked for 4 from a base of 2: drawn at twice the committed size.
    expect(values.transform).toBe("translate3d(10px, 20px, 0) scale(2)");
    // And the store has not been touched — there is nothing to read here at all.
    expect(transient.wanted).toBe(4);
    expect(transient.base).toBe(2);
  });

  test("ending leaves the scale on for the commit that has not painted yet", () => {
    const { transient, values } = makeZoom();
    transient.begin(FOCUS);
    transient.follow(2, FOCUS);
    const done = transient.end();
    expect(done).toEqual({ zoom: 2, focus: FOCUS });
    // Taking it off here would flash the page at the zoom the gesture started at.
    expect(values.transform).toBe("translate3d(10px, 20px, 0) scale(2)");
    expect(transient.active).toBe(true);
  });

  test("a zoom from anywhere else drops a live gesture at once", () => {
    const { transient, values } = makeZoom();
    transient.begin(FOCUS);
    transient.follow(2, FOCUS);
    transient.interrupt();
    expect(values.transform).toBe("");
    expect(values.transformOrigin).toBe("");
    expect(values.willChange).toBe("");
    expect(transient.active).toBe(false);
  });

  test("but not a commit that is already in flight", () => {
    // The commit's own `applyZoom` interrupts everything it passes, and this one is
    // the very change being applied: dropping it here would remove the scale before
    // the layout that replaces it exists.
    const { transient, values } = makeZoom();
    transient.begin(FOCUS);
    transient.follow(2, FOCUS);
    transient.end();
    transient.interrupt();
    expect(values.transform).toBe("translate3d(10px, 20px, 0) scale(2)");
    expect(transient.active).toBe(true);
  });

  test("settle takes the scale off for the correction's measurement", () => {
    const { transient, values } = makeZoom();
    transient.begin(FOCUS);
    transient.follow(2, FOCUS);
    transient.end();
    transient.settle();
    // What was drawn is what is committed, so the layout landed exactly where the
    // scale left off and there is nothing left to touch.
    expect(values.transform).toBe("");
    expect(values.transformOrigin).toBe("");
    expect(transient.active).toBe(false);
  });

  test("past the top of the range it stops, and commits the top", () => {
    // MAX_ZOOM is 6. Asked for 9, the scale is drawn at 6 and 6 is what is
    // committed, so nothing moves when the fingers lift.
    const { transient, values } = makeZoom();
    transient.begin(FOCUS);
    transient.follow(9, FOCUS);
    expect(values.transform).toBe("translate3d(10px, 20px, 0) scale(6)");
    expect(transient.wanted).toBe(6);
    expect(transient.end()).toEqual({ zoom: 6, focus: FOCUS });
    transient.settle();
    expect(values.transform).toBe("");
  });

  test("the first pull back off the top moves the page again", () => {
    // The limit is applied to what is asked for, so a gesture that reached the top
    // and kept going is not paid back before the page responds.
    const { transient, values } = makeZoom();
    transient.begin(FOCUS);
    transient.follow(60, FOCUS);
    transient.follow(6 * 0.9, FOCUS);
    expect(values.transform).toBe("translate3d(10px, 20px, 0) scale(5.4)");
  });

  test("the bottom is a wall the same way", () => {
    const { transient, values } = makeZoom(1);
    transient.begin(FOCUS);
    transient.follow(0.0001, FOCUS);
    // MIN_ZOOM is 0.4.
    expect(values.transform).toBe("translate3d(10px, 20px, 0) scale(0.4)");
    expect(transient.end()).toEqual({ zoom: 0.4, focus: FOCUS });
  });

  test("a gesture that ends where it started has nothing to commit", () => {
    const { transient, values } = makeZoom();
    transient.begin(FOCUS);
    transient.follow(1, FOCUS);
    expect(transient.end()).toEqual({ zoom: 1, focus: FOCUS });
    // The caller compares that against the store; the scale is simply taken off.
    transient.abort();
    expect(values.transform).toBe("");
    expect(transient.active).toBe(false);
  });

  test("a column that is not there cannot be scaled", () => {
    const transient = createTransientZoom({
      scrollerRef: { current: null } as never,
      panRef: { current: { x: 0, y: 0 } },
      zoomRef: { current: 1 },
    });
    expect(transient.begin(FOCUS)).toBe(false);
    expect(transient.active).toBe(false);
    // And the callers read the store's own zoom, so their fallback path is correct.
    expect(transient.wanted).toBe(1);
  });

  test("the column leaving the document stops the gesture", () => {
    const { transient, values, element } = makeZoom();
    transient.begin(FOCUS);
    element.isConnected = false;
    transient.follow(2, FOCUS);
    expect(transient.active).toBe(false);
    expect(values.transform).toBe("");
  });
});
