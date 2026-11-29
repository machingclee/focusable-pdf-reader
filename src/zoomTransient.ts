/**
 * The transient half of a zoom: the scale between the fingers and the commit.
 *
 * A zoom gesture is not one change of scale, it is two, and they are answered by
 * two different machines.
 *
 * - **While the fingers are moving**, the reader is asking "show me more of this".
 *   The answer has to land in the frame the fingers moved, at whatever resolution
 *   already exists, or the pinch reads as dragging the document uphill. That is an
 *   affine transform on a layer that is already drawn — what Core Animation does
 *   for Preview, and what the compositor does for a browser's own page zoom.
 *
 * - **When the gesture ends**, the reader is asking where the document now *is*.
 *   That is layout, a re-render and a scroll correction — each of them good at the
 *   question and far too slow to be asked on every tick.
 *
 * The viewer used to ask the second question on every tick of the first: each
 * `gesturechange` wrote the store, re-rendered the window, laid out every page of
 * the document and moved the scroller. That is why a pinch stuttered on a long
 * file. So this module is the first answer on its own: a scale about the point the
 * fingers are on, written as one inline `transform` on the page column. Nothing
 * here touches React, the store or the scroll offsets, and nothing here measures a
 * page — the frame is taken once, when the gesture begins, and it does not move.
 *
 * ## Why the arithmetic looks like this
 *
 * The column is the element everything below it is positioned in, and it already
 * carries an offset (`--pan-x` / `--pan-y`, see `zoomPan`) as a translate. A zoom
 * is a scale about one point, so the column gets a `transform-origin` at that point
 * and a `scale()` — and then the point stays still without any translate at all,
 * because `translate(O) · scale(k) · translate(-O)` fixes `O` by construction.
 *
 * The origin is written in the column's own untransformed coordinates, which is
 * why it is measured once: `getBoundingClientRect` includes the column's existing
 * pan, so the point's place inside the column is that point minus the box's corner.
 * A pinch whose fingers drift is the one case that needs a translate: the content
 * should follow the fingers, and the drift is exactly how far they went.
 *
 * Everything here is kept apart from the DOM so the rule can be read and tested on
 * its own.
 */

export type ZoomPoint = {
  /** Viewport pixels from the left edge. */
  x: number;
  /** Viewport pixels from the top edge. */
  y: number;
};

export type Point = { x: number; y: number };

/**
 * Where a gesture started: the point it holds still, and that point's place inside
 * the column. Taken once, before anything is scaled.
 */
export type ZoomFrame = {
  /** The point the fingers were on when the gesture began, in viewport pixels. */
  focusX: number;
  focusY: number;
  /** The same point, in the column's own untransformed coordinates. */
  originX: number;
  originY: number;
};

/** The frame for a gesture starting at `focus` on a column measured at `rect`. */
export function zoomFrame(focus: ZoomPoint, rect: { left: number; top: number }): ZoomFrame {
  return {
    focusX: focus.x,
    focusY: focus.y,
    originX: focus.x - rect.left,
    originY: focus.y - rect.top,
  };
}

/** The `transform-origin` a frame scales about. */
export function frameOrigin(frame: ZoomFrame): string {
  return `${frame.originX}px ${frame.originY}px`;
}

/**
 * The `transform` that draws the column at `scale` for a gesture whose fingers are
 * now at `focus`, on a column already offset by `pan`.
 *
 * At the frame's own focus this is the pan alone — the scale needs no translate,
 * because it is anchored on the point being held. A gesture whose fingers moved
 * carries that distance as a translate, so the passage follows the hand.
 */
export function frameTransform(
  frame: ZoomFrame,
  focus: ZoomPoint,
  scale: number,
  pan: Point,
): string {
  const k = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const dx = pan.x + (focus.x - frame.focusX);
  const dy = pan.y + (focus.y - frame.focusY);
  return `translate3d(${round(dx)}px, ${round(dy)}px, 0) scale(${round(k, 5)})`;
}

/**
 * The zoom a gesture may actually reach, for one the fingers have asked for.
 *
 * The ends of the range are a wall, not a spring: a gesture that runs past `max`
 * stops at `max` while the fingers carry on, and nothing is owed when it ends.
 *
 * The clamping is on the *asked-for* zoom rather than only on what is drawn, which
 * is the half of it that is easy to get wrong. A target allowed to run away past
 * the limit has to be paid back before the page moves again — the reader who
 * reached `max`, pushed on for another second and then pulled back would watch
 * nothing happen until they had undone all of it. Held to the range, the very first
 * turn back off the limit moves the page.
 */
export function zoomWithin(zoom: number, min: number, max: number): number {
  if (!Number.isFinite(zoom)) return min;
  return clamp(zoom, min, max);
}

/**
 * One step of a glide toward a zoom the fingers have already asked for.
 *
 * A trackpad asks continuously — a pinch is a hundred small scale changes a second,
 * so drawing each one as it arrives is already smooth. A wheel does not: a notch is
 * one change of a tenth of the page, and there are five or ten of them a second, so
 * drawing each one as it arrives is a sequence of jumps and no amount of making them
 * cheap will change that. The difference is the input, not the work.
 *
 * So a discrete input is drawn as a glide instead: every frame closes a fraction of
 * what is left, sized so that the remaining distance decays with a time constant of
 * `tauMs`. Independent of frame rate — a 60 Hz display and a 120 Hz one reach the
 * same place at the same moment — which is why the fraction is computed from the
 * elapsed time rather than being a fixed slice per frame.
 */
export function easeToward(
  drawn: number,
  target: number,
  elapsedMs: number,
  tauMs: number,
): number {
  if (!Number.isFinite(drawn) || !Number.isFinite(target)) return target;
  if (!(tauMs > 0) || !(elapsedMs > 0)) return target;
  const remaining = Math.exp(-elapsedMs / tauMs);
  return target + (drawn - target) * remaining;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** A number for a CSS string: no exponent notation, no `-0px`. */
function round(value: number, places = 3): number {
  const factor = 10 ** places;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}
