/**
 * The transient scale a zoom gesture draws, before anything is committed.
 *
 * This is the half of a zoom that has to answer in the same frame the fingers
 * moved, so it does the only thing that can: one inline `transform` on the page
 * column. No store, no render, no layout of the document and no scroll offset is
 * touched while a gesture is live — the arithmetic lives in `zoomTransient`, and
 * all that is left here is where to write it.
 *
 * The gesture's three beats are three method groups:
 *
 * - `begin` / `follow` — the fingers are down. Only the transform changes.
 * - `end` — the fingers are up, and the store is about to be told the new zoom.
 *   The transform is *left where it is*: the change it stands for has not been
 *   painted yet, and taking it off early would flash the page at the zoom the
 *   gesture started from.
 * - `settle` — the commit has landed, so the scale comes off: everything that
 *   measures a page box afterwards has to read the layout box, not a scaled one. It
 *   happens in the commit's own layout effect, so no frame is painted in between.
 *
 * The ends of the range are a wall. A gesture that runs past `MAX_ZOOM` stops there
 * while the fingers carry on, and the zoom that is committed is the zoom that was
 * drawn — there is nothing left over to ease, and nothing the reader sees move when
 * they let go.
 *
 * `interrupt` is the other way a zoom can arrive — a key, Fit, a column opening —
 * and it drops the gesture at once: a scale that no longer matches what the store
 * is about to say would be drawn through the next measurement.
 */
import { MAX_ZOOM, MIN_ZOOM } from "../../viewerLimits";
import {
  easeToward,
  frameOrigin,
  frameTransform,
  zoomFrame,
  zoomWithin,
  type ZoomFrame,
  type ZoomPoint,
} from "../../zoomTransient";
import type { PanPoint } from "../../zoomPan";
import type { RefObject } from "react";

export type TransientZoomDeps = {
  /** The column the pages sit in: its `[data-pages]` is the element that scales. */
  scrollerRef: RefObject<HTMLDivElement | null>;
  /** The offset the column carries, which the scale has to compose with. */
  panRef: RefObject<PanPoint>;
  /** The zoom the store is on, read without waiting for a render. */
  zoomRef: RefObject<number>;
  /**
   * The frame clock a glide runs on. Defaults to the window's own frames; injected
   * only so the glide can be driven a frame at a time.
   */
  frame?: (step: (now: number) => void) => number;
  cancelFrame?: (handle: number) => void;
  /**
   * The scale the pages are being drawn at, for whatever is laid out *beside* them.
   *
   * The band and the note badges are placed from the pages' boxes in stage
   * coordinates, and a gesture does not re-lay those boxes out — so they have to be
   * told, frame by frame, how much bigger the page under them is being drawn.
   */
  onScale?: (scale: number) => void;
};

export type TransientZoom = {
  /** Whether a gesture is live, or a commit of one is still landing. */
  readonly active: boolean;
  /** The zoom the fingers have asked for, held inside the range. */
  readonly wanted: number;
  /** The zoom the gesture began at: what the store is still showing. */
  readonly base: number;
  /** Take the frame. False when there is no page column to scale. */
  begin(focus: ZoomPoint): boolean;
  /**
   * Move the scale to a zoom the fingers have asked for, about `focus`.
   *
   * `glide` draws it as a short animated approach instead of landing on it at once.
   * That is for a discrete input — a wheel notch — whose own steps are far apart
   * enough to be seen; a gesture is already continuous and is left alone.
   */
  follow(wanted: number, focus: ZoomPoint, glide?: boolean): void;
  /** The fingers are up: the zoom to commit, and the point they left. */
  end(): { zoom: number; focus: ZoomPoint } | null;
  /** Take the scale off, so the commit's measurement reads a layout box. */
  settle(): void;
  /** Drop everything, whatever state it is in. */
  abort(): void;
  /** Drop a *live* gesture; a commit already in flight is left to `settle`. */
  interrupt(): void;
};

type Live = {
  element: HTMLElement;
  frame: ZoomFrame;
  /** The point the gesture is on now: the transform's translate follows it. */
  focus: ZoomPoint;
  /** The zoom the store is still on. */
  base: number;
  /** The zoom the fingers have asked for, held inside the range. */
  wanted: number;
  /** The zoom actually being drawn, which trails `wanted` while a glide runs. */
  drawn: number;
  /** The running glide's animation frame, if one is in flight. */
  glide: number | null;
  /** The commit this gesture turned into, if `end` has been called. */
  committing: boolean;
};

/** How long a glide takes to close most of the distance to its target, in ms. */
const GLIDE_TAU_MS = 55;

/** Close enough to call arrived: a thousandth of the zoom is a sub-pixel scale. */
const GLIDE_DONE = 0.001;

export function createTransientZoom({
  scrollerRef,
  panRef,
  zoomRef,
  onScale,
  frame: requestFrame = (step) => window.requestAnimationFrame(step),
  cancelFrame = (handle) => window.cancelAnimationFrame(handle),
}: TransientZoomDeps): TransientZoom {
  let live: Live | null = null;

  const pages = (): HTMLElement | null => {
    const scroller = scrollerRef.current;
    if (!scroller) return null;
    const element = scroller.querySelector<HTMLElement>("[data-pages]");
    return element?.isConnected ? element : null;
  };

  const write = (element: HTMLElement, frame: ZoomFrame, focus: ZoomPoint, scale: number) => {
    element.style.transformOrigin = frameOrigin(frame);
    element.style.transform = frameTransform(frame, focus, scale, panRef.current);
  };

  /** Drop every trace of the gesture. The CSS offset takes the column back. */
  const finish = () => {
    const current = live;
    live = null;
    if (!current) return;
    if (current.glide !== null) cancelFrame(current.glide);
    current.element.style.removeProperty("transform");
    current.element.style.removeProperty("transform-origin");
    current.element.style.removeProperty("will-change");
    // Whatever was drawn beside the pages goes back to the laid-out zoom. The commit
    // that follows lays it out again anyway; this is for the gesture that ends
    // without one — interrupted by a key, or by another document opening.
    onScale?.(1);
  };

  const begin = (focus: ZoomPoint): boolean => {
    if (live) return false;
    const element = pages();
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return false;
    const base = zoomRef.current;
    if (!(base > 0) || !Number.isFinite(base)) return false;
    live = {
      element,
      // Measured before anything is scaled: the origin is a place inside the
      // column, and a column already scaled would report a different one.
      frame: zoomFrame(focus, rect),
      focus,
      base,
      wanted: base,
      drawn: base,
      glide: null,
      committing: false,
    };
    // A hint for the compositor, kept for exactly as long as the gesture lasts. Unlike
    // the resting column — which is deliberately *not* a layer (see `.pages` in the
    // stylesheet) — a gesture is a continuous scale of the whole document, and the hint
    // is what keeps the frames off the main thread until the commit lands.
    element.style.willChange = "transform";
    write(element, live.frame, focus, 1);
    return true;
  };

  /** Draw `current` as it stands, and tell whatever is laid out beside it. */
  const draw = (current: Live) => {
    const scale = current.drawn / current.base;
    write(current.element, current.frame, current.focus, scale);
    onScale?.(scale);
  };

  /** Step a glide toward the zoom the fingers have asked for. */
  const glide = (current: Live, now: number, startedAt: number) => {
    if (live !== current) return;
    const elapsed = now - startedAt;
    current.drawn = easeToward(current.drawn, current.wanted, elapsed, GLIDE_TAU_MS);
    const reached = Math.abs(current.wanted - current.drawn) <= current.wanted * GLIDE_DONE;
    if (reached) {
      current.drawn = current.wanted;
      current.glide = null;
    } else {
      current.glide = requestFrame((frameAt) => glide(current, frameAt, now));
    }
    draw(current);
  };

  const startGlide = (current: Live) => {
    if (current.glide !== null) return;
    current.glide = requestFrame((now) => glide(current, now, now));
  };

  const follow = (wanted: number, focus: ZoomPoint, smooth = false): void => {
    const current = live;
    if (!current || current.committing) return;
    if (!Number.isFinite(wanted) || wanted <= 0) return;
    // Another document replaced the column under the gesture: the frame measured a
    // node that is gone, and a scale written to it would be drawn nowhere.
    if (!current.element.isConnected) {
      finish();
      return;
    }
    // Held inside the range as it is asked for, not only as it is drawn: a target
    // allowed to run past the limit would have to be paid back before the page moved
    // again, and the reader's first pull away from the end would do nothing.
    current.wanted = zoomWithin(wanted, MIN_ZOOM, MAX_ZOOM);
    current.focus = focus;
    if (!smooth) {
      // A gesture is already continuous: drawing it as it arrives is what makes it
      // feel like the fingers. Anything else would be lag added to a smooth input.
      if (current.glide !== null) {
        cancelFrame(current.glide);
        current.glide = null;
      }
      current.drawn = current.wanted;
      draw(current);
      return;
    }
    // A discrete input: glide the rest of the way, so the gaps between notches are
    // filled by the page rather than by the reader's imagination.
    startGlide(current);
  };

  const end = (): { zoom: number; focus: ZoomPoint } | null => {
    const current = live;
    if (!current || current.committing) return null;
    // The commit lands on what the fingers asked for, so a glide still in flight is
    // finished here rather than left behind: the layout that follows is drawn at the
    // committed zoom, and a scale that had not caught up would jump to meet it.
    if (current.glide !== null) {
      cancelFrame(current.glide);
      current.glide = null;
    }
    current.drawn = current.wanted;
    draw(current);
    current.committing = true;
    // What was drawn is what is committed, so the layout lands exactly where the
    // scale left off and the reader sees nothing move when they let go.
    return { zoom: current.wanted, focus: current.focus };
  };

  /**
   * The commit has been rendered, so the scale comes off.
   *
   * The measurement that follows reads a page's box to hold a point on it still,
   * and a scaled box is not the box the scroll offsets are about. It happens in the
   * commit's own layout effect, so nothing is painted at either zoom.
   */
  const settle = (): void => {
    finish();
  };

  const interrupt = (): void => {
    if (!live || live.committing) return;
    finish();
  };

  return {
    get active() {
      return live !== null;
    },
    get wanted() {
      return live?.wanted ?? zoomRef.current;
    },
    get base() {
      return live?.base ?? zoomRef.current;
    },
    begin,
    follow,
    end,
    settle,
    interrupt,
    abort: finish,
  };
}
