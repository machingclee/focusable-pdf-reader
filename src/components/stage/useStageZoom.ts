/**
 * The page area's own size, and what a change of it does to the zoom.
 *
 * The stage is measured twice for two different reasons, and the two must not be
 * confused — that confusion is what used to make the viewer flicker and the page
 * creep:
 *
 * - **A docked column opening or closing** is one change, not two. The page area
 *   narrows *and* the page scales, and both have to land in the same commit:
 *   scaling from the resize observer instead paints the narrower column at the old
 *   zoom first — the page shifts, an overflow scrollbar appears and goes, then the
 *   page shrinks. A layout effect runs after the new DOM but before the browser
 *   paints, so the page area is never shown in the state nobody asked for. The
 *   scale is anchored on the reader's place (`layoutZoomAnchor`), never the pointer.
 *
 * - **A window resize, or a column's own drag**, never comes through that path and
 *   keeps the page's size: there the reader asked for room around the same page.
 *   The observer measures those, and reports the size to whoever lays out the
 *   band and the badges.
 *
 * Both are re-run by the columns' open state because raising the event log is a
 * request for the log, not for a bigger document: the page keeps the share of the
 * area it had instead of being cut off at the same zoom.
 *
 * The same measurement owns the stage's wheel and pinch handlers, which are the
 * other way the page area changes what the reader sees. Those two are the viewer's
 * only *continuous* zoom, and they are split in two phases so the continuous half
 * never reaches React:
 *
 * - **While the gesture is live** the handlers drive `transient` — an inline
 *   `transform` on the page column, in the frame the fingers moved in. Nothing is
 *   dispatched, nothing is laid out and no scroll offset is written, so a pinch on
 *   a long document costs the same as one on a short one.
 * - **When it ends** — a `gestureend`, or the wheel going quiet, since a wheel has
 *   no end of its own — the zoom is committed once, and `useScrollAnchor` puts the
 *   anchored point back where it was.
 *
 * A wheel with no modifier is the reader scrolling, and it ends a zoom burst before
 * the pages move under a scale that belongs to the old one.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { zoomForArea } from "../../zoomProportion";
import {
  reportedPoint,
  zoomPointFor,
  type ZoomGestureKind,
  type ZoomPoint,
} from "../../zoomPoint";
import type { TransientZoom } from "./createTransientZoom";
import { wheelGapSince, wheelSettle } from "../../wheelCadence";
import type { ZoomAnchor } from "../pdf-page/useScrollAnchor";

type WebKitGestureEvent = Event & {
  scale: number;
  clientX: number;
  clientY: number;
};

export type StageZoomOptions = {
  stageRef: RefObject<HTMLDivElement | null>;
  scrollerRef: RefObject<HTMLDivElement | null>;
  /** Whether a document is open: with none, there is nothing to scale. */
  pdfOpen: boolean;
  /** The zoom as the handlers read it, without waiting for a render. */
  zoomRef: RefObject<number>;
  /**
   * Set when the next zoom change is the viewer's answer to a layout change, not
   * the reader's own zoom: only that change has to repaint the scroller afterwards.
   */
  layoutZoomRef: RefObject<boolean>;
  /** The reader's place, in stage coordinates, a layout change scales around. */
  layoutZoomAnchor: (scroller: HTMLElement) => { x: number; y: number };
  /**
   * Scale and re-anchor the page.
   *
   * `anchor` is the place on a page to hold still, when the caller already knows it
   * — a gesture measures its anchor before it scales anything, which is the only
   * moment that measurement can be taken. Omitted, this measures it here.
   */
  applyZoom: (
    next: number,
    clientX: number,
    clientY: number,
    anchor?: ZoomAnchor | null,
  ) => void;
  /** The transient scale a live gesture draws, committed when it ends. */
  transient: TransientZoom;
  /**
   * The point a zoom holds still, as the viewer measures it — a page and a place
   * on it. Asked once per gesture, before anything is scaled.
   */
  captureZoomAnchor: (clientX: number, clientY: number) => ZoomAnchor | null;
  /** The pointer's last place, the fallback anchor for a gesture with no position. */
  cursorRef: RefObject<{ x: number; y: number } | null>;
  /** The docked columns' and the tab's open state: each of them is a layout change. */
  layoutColumns: {
    eventLogOpen: boolean;
    notesPanelOpen: boolean;
    notesDetached: boolean;
    view: string;
  };
};

export type StageZoom = {
  /** The page area's measured size, for whatever lays out against it. */
  size: { width: number; height: number };
};

export function useStageZoom({
  stageRef,
  scrollerRef,
  pdfOpen,
  zoomRef,
  layoutZoomRef,
  layoutZoomAnchor,
  applyZoom,
  transient,
  captureZoomAnchor,
  cursorRef,
  layoutColumns,
}: StageZoomOptions): StageZoom {
  const [size, setSize] = useState({ width: 0, height: 0 });
  /**
   * The page area's width at the last measurement, for the ratio a toggle makes.
   * A ref rather than state: it is a baseline to compare against, not something
   * the render depends on.
   */
  const laidOutWidth = useRef(0);
  /** A pinch is in flight, so its own wheel events must not zoom as well. */
  const gestureActive = useRef(false);
  /**
   * The zoom a pinch began at.
   *
   * A gesture's `scale` is cumulative from its own start, so it is a factor on this
   * and never on the running zoom, which would compound it. The transient holds the
   * same number while it is live, but a viewer with no page column has no transient,
   * and the committed path still needs a fixed base.
   */
  const gestureStartZoom = useRef(1);

  const measure = (width: number, height: number) => {
    setSize((current) =>
      current.width === width && current.height === height ? current : { width, height },
    );
  };

  useLayoutEffect(() => {
    const stage = stageRef.current;
    const scroller = scrollerRef.current;
    if (!stage || !scroller) return;
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    measure(width, height);
    /* Nothing to scale: no document, or a viewer that is not on screen — the
       Dashboard hides it, so its width reads as zero.

       The width the page was last laid out for is *not* overwritten in that case.
       The log can be raised from the Dashboard, and coming back to the PDF tab has
       to scale against the width the page still has on that tab's books: the column
       took its room while nobody was looking, so the page keeps its share exactly as
       it would have if the column had been raised with the page on screen.
       Overwriting it with zero made the next toggle scale from nothing and double
       the zoom. */
    if (!pdfOpen || width <= 0) return;
    const previous = laidOutWidth.current;
    laidOutWidth.current = width;
    if (previous <= 0) return;
    const next = zoomForArea(zoomRef.current, previous, width);
    if (Math.abs(next - zoomRef.current) < 1e-4) return;
    const point = layoutZoomAnchor(scroller);
    layoutZoomRef.current = true;
    applyZoom(next, point.x, point.y);
    // `view` is a dependency because a tab switch changes this viewer's width while
    // no column was toggled: the page has to be laid out for the area it has now.
  }, [
    applyZoom,
    layoutColumns.eventLogOpen,
    layoutColumns.notesDetached,
    layoutColumns.notesPanelOpen,
    layoutColumns.view,
    layoutZoomAnchor,
    layoutZoomRef,
    pdfOpen,
    scrollerRef,
    stageRef,
    zoomRef,
  ]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    /** Measure the page area. The column's own toggle is handled above. */
    const updateStageSize = () => {
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      // A hidden viewer measures zero, and that zero is not a width the page was
      // ever laid out for: writing it down here would throw away the baseline the
      // tab switch scales against (see the layout effect above), which is what made
      // the log look like it had always been there.
      if (width > 0) laidOutWidth.current = width;
      measure(width, height);
    };

    updateStageSize();
    const observer = new ResizeObserver(updateStageSize);
    observer.observe(stage);

    /**
     * The point a zoom must hold still, out of what the event says and where the
     * pointer is.
     *
     * The two gestures report different things under the same name. A wheel's
     * coordinates are the pointer's, exact and current. `⌘` + wheel never arrives
     * as a wheel on this webview — it arrives as a zoom *gesture*, whose
     * coordinates are the gesture's own centre, the middle of the view — so it asks
     * the pointer instead. A trackpad pinch is the one gesture whose own point is
     * right, because there it is the fingers', and what tells the two apart is the
     * `⌘` key: the pinch has no key held. `zoomPoint` carries the rule and the rest
     * of the argument.
     */
    const pointFor = (event: Event, kind: ZoomGestureKind): ZoomPoint => {
      const rect = stage.getBoundingClientRect();
      const webkit = event as Partial<WebKitGestureEvent>;
      const mouse = event as Partial<MouseEvent>;
      return zoomPointFor({
        kind,
        eventPoint: reportedPoint(
          webkit.clientX ?? mouse.clientX,
          webkit.clientY ?? mouse.clientY,
        ),
        pointer: cursorRef.current,
        // A wheel carrying `Ctrl` is the form a trackpad's pinch takes, and a
        // gesture with no `⌘` held is the pinch itself: both are the fingers', and
        // both keep their own point. A gesture *with* `⌘` held is this viewer's own
        // zoom, and it is the one whose point is the middle of the view.
        pinch: kind === "wheel" ? mouse.ctrlKey === true : mouse.metaKey !== true,
        area: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      });
    };

    /* The place on a page this gesture is holding still, measured before anything
       is scaled. It cannot be measured later: an anchor names a page and a fraction
       of that page's box, and a scaled box reports a different fraction. */
    let anchorAtStart: ZoomAnchor | null = null;
    let settleTimer: number | null = null;
    /** When the wheel last spoke, and the gap before it: what sizes the wait. */
    let wheelSpokeAt = 0;
    let wheelGap = 0;

    const startTransient = (focus: ZoomPoint) => {
      // One zoom at a time. A burst already has its frame and its anchor, and both
      // were taken before anything was scaled — measuring them again now would read
      // a page through the live transform and get the fractions wrong.
      if (transient.active) return;
      anchorAtStart = captureZoomAnchor(focus.x, focus.y);
      if (!transient.begin(focus)) anchorAtStart = null;
    };

    /**
     * Ask for a zoom, in the phase that is cheapest while a gesture is live.
     *
     * `smooth` glides the last of the distance instead of landing on it: for a
     * discrete input, whose steps are far enough apart to be seen as steps.
     *
     * With no page column to scale — a viewer with no document, or one not on
     * screen — there is nothing transient to draw, so the committed path answers
     * each step directly. That is the old behaviour, and it is the right one there:
     * there is no page for the cost to be about.
     */
    const zoomBy = (wanted: number, focus: ZoomPoint, smooth = false) => {
      if (!transient.active) {
        applyZoom(wanted, focus.x, focus.y);
        return;
      }
      transient.follow(wanted, focus, smooth);
    };

    const clearSettleTimer = () => {
      if (settleTimer === null) return;
      window.clearTimeout(settleTimer);
      settleTimer = null;
    };

    /** The gesture is over: let the store, and so the layout, catch up with it. */
    const endTransient = () => {
      clearSettleTimer();
      const done = transient.end();
      const anchor = anchorAtStart;
      anchorAtStart = null;
      if (!done) return;
      // A gesture that went nowhere — the fingers came back, or never crossed a
      // tick — has no change for the store to make, so the scale is just taken off.
      if (Math.abs(done.zoom - zoomRef.current) < 1e-4) {
        transient.abort();
        return;
      }
      // The fingers may have drifted since the frame was taken, and the content
      // went with them: the place the anchor names is under the *current* focus.
      applyZoom(
        done.zoom,
        done.focus.x,
        done.focus.y,
        anchor ? { ...anchor, clientX: done.focus.x, clientY: done.focus.y } : undefined,
      );
    };

    const onWheel = (event: WheelEvent) => {
      if (gestureActive.current) {
        event.preventDefault();
        return;
      }
      if (!event.ctrlKey && !event.metaKey) {
        // The reader scrolling: whatever was being zoomed has ended, and the pages
        // are about to move out from under its scale.
        if (transient.active) endTransient();
        return;
      }
      event.preventDefault();
      const intensity = event.deltaMode === 1 ? 0.05 : 0.0018;
      const factor = Math.exp(-event.deltaY * intensity);
      const { x, y } = pointFor(event, "wheel");
      if (!transient.active) startTransient({ x, y });
      // Accumulated against what the gesture has asked for so far, not against the
      // committed zoom: the store has not moved and will not until the end.
      // Glided, because a notch is discrete: five to fifteen of them a second, a tenth
      // of the page apart, where a pinch is a hundred a second and continuous.
      zoomBy(transient.wanted * factor, { x, y }, true);
      // The cadence the reader is turning the wheel at, which is what the wait for
      // the next notch is sized from. A pause long enough to be a new spin forgets
      // it, so a lone notch is never left waiting on an old spin's rhythm.
      const now = performance.now();
      wheelGap = wheelGapSince(now, wheelSpokeAt);
      wheelSpokeAt = now;
      clearSettleTimer();
      settleTimer = window.setTimeout(endTransient, wheelSettle(wheelGap));
    };

    const onGestureStart = (event: Event) => {
      event.preventDefault();
      gestureActive.current = true;
      const { x, y } = pointFor(event, "gesture");
      gestureStartZoom.current = zoomRef.current;
      startTransient({ x, y });
    };

    const onGestureChange = (event: Event) => {
      event.preventDefault();
      if (!gestureActive.current) return;
      const { scale } = event as WebKitGestureEvent;
      const { x, y } = pointFor(event, "gesture");
      const wanted = gestureStartZoom.current * (Number.isFinite(scale) && scale > 0 ? scale : 1);
      zoomBy(wanted, { x, y });
    };

    const onGestureEnd = (event: Event) => {
      event.preventDefault();
      gestureActive.current = false;
      endTransient();
    };

    const preventGesture = (event: Event) => event.preventDefault();

    /**
     * Something else is about to read a page's box, so the scale has to go first:
     * every hit test and every layout anchor below is measured against the page's
     * layout box. A press is the one that matters — a pin, a stroke, a strip — and
     * a window losing focus means the `gestureend` will never arrive.
     *
     * The settle is here rather than left to the correction pass because the press
     * hit-tests on this very event: the render the commit asks for has not happened
     * yet, so the scale would still be on the page when the press is answered.
     */
    const settleBeforeMeasuring = () => {
      if (!transient.active) return;
      endTransient();
      transient.settle();
    };

    stage.addEventListener("wheel", onWheel, { passive: false });
    stage.addEventListener("gesturestart", onGestureStart as EventListener, { passive: false });
    stage.addEventListener("gesturechange", onGestureChange as EventListener, { passive: false });
    stage.addEventListener("gestureend", onGestureEnd as EventListener, { passive: false });
    stage.addEventListener("pointerdown", settleBeforeMeasuring, { capture: true });
    window.addEventListener("blur", settleBeforeMeasuring);
    document.addEventListener("gesturestart", preventGesture, { passive: false });
    document.addEventListener("gesturechange", preventGesture, { passive: false });

    return () => {
      observer.disconnect();
      clearSettleTimer();
      wheelSpokeAt = 0;
      // A scale left on a column that is about to be discarded is harmless, but the
      // one that is not — a viewer keeping its column while this effect re-runs —
      // would be drawn at a zoom nothing else knows about.
      transient.abort();
      gestureActive.current = false;
      stage.removeEventListener("wheel", onWheel);
      stage.removeEventListener("gesturestart", onGestureStart as EventListener);
      stage.removeEventListener("gesturechange", onGestureChange as EventListener);
      stage.removeEventListener("gestureend", onGestureEnd as EventListener);
      stage.removeEventListener("pointerdown", settleBeforeMeasuring, { capture: true });
      window.removeEventListener("blur", settleBeforeMeasuring);
      document.removeEventListener("gesturestart", preventGesture);
      document.removeEventListener("gesturechange", preventGesture);
    };
  }, [applyZoom, captureZoomAnchor, cursorRef, stageRef, transient, zoomRef]);

  return { size };
}
