import { describe, expect, test } from "bun:test";
import {
  frameOrigin,
  frameTransform,
  zoomFrame,
  zoomWithin,
  type ZoomFrame,
} from "../src/zoomTransient";

/** The numbers inside the CSS `transform` the frame produces. */
function parseTransform(transform: string): { x: number; y: number; k: number } {
  const translate = /translate3d\((-?[\d.]+)px, (-?[\d.]+)px, 0\)/.exec(transform);
  const scale = /scale\(([\d.]+)\)/.exec(transform);
  if (!translate || !scale) throw new Error(`unreadable transform: ${transform}`);
  return { x: Number(translate[1]), y: Number(translate[2]), k: Number(scale[1]) };
}

/**
 * Where a point inside the column is drawn on screen.
 *
 * This is the browser's own rule restated: a transform with an origin is
 * `translate(O) · M · translate(-O)` inside the column, and then the column's
 * untransformed corner. `column` is that corner *with the column's own pan taken
 * out*, which is what makes the pan the transform's business rather than layout's.
 */
function screenOf(
  frame: ZoomFrame,
  column: { left: number; top: number },
  transform: string,
  local: { x: number; y: number },
): { x: number; y: number } {
  const { x, y, k } = parseTransform(transform);
  return {
    x: column.left + x + frame.originX + k * (local.x - frame.originX),
    y: column.top + y + frame.originY + k * (local.y - frame.originY),
  };
}

const RECT = { left: 100, top: 50 };
const FOCUS = { x: 400, y: 300 };
const PAN = { x: 10, y: 20 };
/** The column's untransformed corner: its box corner without the offset. */
const COLUMN = { left: RECT.left - PAN.x, top: RECT.top - PAN.y };

describe("zoomFrame", () => {
  test("the origin is the focus, in the column's own coordinates", () => {
    // The box corner includes the column's pan, so the point's place inside the
    // column is the focus minus the corner — which is why the frame is measured
    // once, before anything is scaled.
    const frame = zoomFrame(FOCUS, RECT);
    expect(frame.originX).toBe(300);
    expect(frame.originY).toBe(250);
    expect(frameOrigin(frame)).toBe("300px 250px");
  });
});

describe("frameTransform", () => {
  test("with the fingers still, the scale is the pan alone", () => {
    // The whole point of anchoring the scale on the origin: it fixes that point by
    // construction, so no translate is needed to hold it.
    const frame = zoomFrame(FOCUS, RECT);
    expect(frameTransform(frame, FOCUS, 2, PAN)).toBe("translate3d(10px, 20px, 0) scale(2)");
    expect(frameTransform(frame, FOCUS, 0.5, PAN)).toBe("translate3d(10px, 20px, 0) scale(0.5)");
  });

  test("the held point does not move, at any scale", () => {
    const frame = zoomFrame(FOCUS, RECT);
    const held = { x: frame.originX, y: frame.originY };
    for (const scale of [0.4, 0.9, 1, 1.7, 4, 6]) {
      const drawn = screenOf(frame, COLUMN, frameTransform(frame, FOCUS, scale, PAN), held);
      expect(drawn.x).toBeCloseTo(FOCUS.x, 5);
      expect(drawn.y).toBeCloseTo(FOCUS.y, 5);
    }
  });

  test("a pinch whose fingers drift carries the page with them", () => {
    // Fingers that move are the reader panning as they squeeze: the content has to
    // follow, and the distance they went is exactly the translate to add.
    const frame = zoomFrame(FOCUS, RECT);
    const moved = { x: FOCUS.x + 50, y: FOCUS.y - 30 };
    expect(frameTransform(frame, moved, 2, PAN)).toBe("translate3d(60px, -10px, 0) scale(2)");
    // And it is still the same page point under the fingers, wherever they went.
    const drawn = screenOf(frame, COLUMN, frameTransform(frame, moved, 2, PAN), {
      x: frame.originX,
      y: frame.originY,
    });
    expect(drawn.x).toBeCloseTo(moved.x, 5);
    expect(drawn.y).toBeCloseTo(moved.y, 5);
  });

  test("a scale that is not a positive number is drawn as no change", () => {
    // A webview that reports nothing usable must not blank the document.
    const frame = zoomFrame(FOCUS, RECT);
    for (const scale of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(parseTransform(frameTransform(frame, FOCUS, scale, PAN)).k).toBe(1);
    }
  });

  test("the numbers are rounded, so the string stays stable", () => {
    // A transform rewritten on every tick would otherwise churn on floating-point
    // noise alone, and a changed string is a new layer style for the compositor.
    const frame = zoomFrame(FOCUS, RECT);
    const transform = frameTransform(frame, FOCUS, 1 / 3, PAN);
    expect(transform).toBe("translate3d(10px, 20px, 0) scale(0.33333)");
  });
});

describe("zoomWithin", () => {
  const MIN = 0.4;
  const MAX = 6;

  test("inside the range it is the zoom itself", () => {
    for (const zoom of [MIN, 0.5, 1, 2.5, MAX]) {
      expect(zoomWithin(zoom, MIN, MAX)).toBe(zoom);
    }
  });

  test("the ends are a wall, not a spring", () => {
    // Pushing past the top draws the top and asks for the top: nothing is left over
    // to ease back when the fingers lift, so the page does not move at all then.
    expect(zoomWithin(MAX + 0.01, MIN, MAX)).toBe(MAX);
    expect(zoomWithin(MAX * 1000, MIN, MAX)).toBe(MAX);
    expect(zoomWithin(-5, MIN, MAX)).toBe(MIN);
  });

  test("the first pull back off the limit moves the page", () => {
    // The limit is applied to what is asked for, so a target cannot run away and
    // have to be paid back: one notch back from the top lands one notch below it.
    const past = zoomWithin(MAX * 20, MIN, MAX);
    expect(zoomWithin(past * 0.99, MIN, MAX)).toBeCloseTo(MAX * 0.99);
  });

  test("a zoom that is not a number falls back to the bottom of the range", () => {
    expect(zoomWithin(Number.NaN, MIN, MAX)).toBe(MIN);
  });
});
