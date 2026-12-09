/**
 * The reader's place: where a document opens, and where the app starts.
 *
 * Two halves of the same promise, and both are about *restoring* a place rather
 * than moving to one:
 *
 * - **On launch** — the last document that was read is opened again, once, on the
 *   first render after the recents are known. Through the library like any other
 *   open, so a recents entry holding a legacy path is upgraded before the viewer
 *   ever reads it. Only the desktop build does this: a browser tab opening a file
 *   from a remembered path would be a surprise, and it cannot anyway. A window
 *   opened on a passage does *not*: its document is the one it was made for, and
 *   opening the last-read file first would be a second open racing the first.
 * - **On opening a document** — the page it was last read at is put back, along
 *   with the strip a click asked to stand on. Both are *requests* written down
 *   before the pages exist (`pendingPageRestore`), and this is the pass that
 *   answers them once the page boxes are laid out. A strip restore moves the
 *   scroll and the band together, which is why it happens here and not in the
 *   open itself.
 *
 * **A restore is not finished when it writes the offset.** An opening document
 * keeps resizing under it: the page area narrows the moment the pages have a height
 * and a scrollbar appears, the viewer rescales the page to keep its share of the
 * window, and the place-keeping correction (`useScrollAnchor`) then pulls the page
 * back to where it was reading *before* the restore — which is page one, because
 * that is where the open began. A reader was left on page one with the band parked
 * over an unseen page thirty. So:
 *
 * - A restore that has answered has **the hold** for a moment: `holdUntil` is
 *   published to the corrections, which stand down while it is live, because the
 *   place the reader is being put on outranks the place they were leaving.
 * - The place it answered with is **remembered** (`heldPlace`) and put back after
 *   each rescale in that window — a zoom is one custom property on the page column,
 *   so the strip's own page grows away from the reading line by the whole document's
 *   worth of pixels if nothing re-aligns it.
 * - The reader takes the scroll back the moment they touch it: a wheel, a press, a
 *   key or a touch releases the hold, and nothing rewrites their offset after that.
 * - The write itself is only a place if the box it went into had a size and the
 *   scroller took it (`restoreScroll.ts`), and a request that cannot be answered yet
 *   stays written down and is tried again on the next frame.
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import type { LoadedPdf } from "../../pdf";
import type { RecentDoc } from "../../prefs";
import type { StripPlacement } from "../../stripLine";
import {
  resolveRestoreTarget,
  restoreLanded,
  restoreReady,
  type RestoreArea,
  type RestoreTarget,
} from "../../restoreScroll";
import type { PdfScrollPlace } from "../../pdfScrollPlace";
import { isTauri, type AnnotationSpot } from "../../windowBridge";

/** How long a jump owns the page readout before the scroll listener takes over. */
const JUMP_OWNED_MS = 400;

/**
 * How long a restore keeps trying while the page area is still being laid out.
 *
 * A handful of frames on a fast machine and still several on a slow one. Past this
 * the layout is not *late*, it is absent, and the request stays written down rather
 * than being spent on a scroll the reader would never see.
 */
const RESTORE_WAIT_MS = 1500;

/**
 * How long a restore owns the scroll after it answers.
 *
 * The rescale that follows an open can land nearly a second after it — the
 * scrollbar takes the page area's width only once the pages have a height — and its
 * whole point is to re-align the strip at the new zoom. Long enough to cover that,
 * short enough that a reader who opens a window and starts scrolling immediately is
 * never fought for more than a moment (and their own input releases the hold at
 * once, so in practice they never are).
 */
const RESTORE_HOLD_MS = 1500;

/** The place a restore put the reader at, and the document it belongs to. */
type HeldPlace = {
  pdf: LoadedPdf;
  target: RestoreTarget;
};

export type PlaceRestoreOptions = {
  pdf: LoadedPdf | null;
  scrollerRef: RefObject<HTMLDivElement | null>;
  /** The page a jump is waiting for, from this restore or from any other. */
  jumpingToPage: { current: number | null };
  /** The page an open asked for, and the strip or annotation it asked to land on. */
  pendingPage: { current: number | null };
  pendingStrip: { current: { fracY: number } | null };
  pendingAnnotation: { current: AnnotationSpot | null };
  /** A line this window already left the file on. Null asks for the top of the page. */
  pendingScroll: { current: PdfScrollPlace | null };
  /** Set when the open is still measuring (Fit): the restore waits for the zoom. */
  skipUntilZoom: { current: boolean };
  /** Re-run the restore when the viewer has settled at its zoom. */
  restoreTick: number;
  zoom: number;
  /**
   * The page area's measured size.
   *
   * A scroll only means a place in the document once the box it moves has a size,
   * and the box is measured a render or two after the document lands — this is what
   * brings the pass back when it does.
   */
  area: RestoreArea;
  /** Scroll a page's top into view, and report the offset that was asked for. */
  scrollToPage: (node: HTMLElement) => number | null;
  /**
   * Put a remembered line at the top of the window.
   *
   * `fracY` / `fracX` are fractions of the page, so the line is the same one
   * after the open has fitted the page to the window.
   */
  scrollToPlace: (node: HTMLElement, place: PdfScrollPlace) => number | null;
  /** Stand the band on a fraction of a page, and report where it went. */
  alignStripUnderBand: (node: HTMLElement, fracY: number) => StripPlacement | null;
  /** Put an annotation's point on the reading line (1/5 of the stage), and report where it went. */
  alignAnnotationPoint: (node: HTMLElement, fracY: number) => StripPlacement | null;
  /** Ring the annotation pin once its scroll has landed. */
  foundAnnotation: (id: number) => void;
  /** Name the page the reader was put on, for the counter and the rail. */
  showPage: (page: number) => void;
  /**
   * Until when the scroll belongs to this restore — epoch ms, `0` when it does not.
   *
   * Shared with the corrections that hold the reader's place across a rescale
   * (`useScrollAnchor`), so they stand down while a restore is putting the reader
   * somewhere instead of dragging the page back to where the open began.
   */
  holdUntil: { current: number };
  /**
   * Open the document this session left off at. Off in a window opened on a passage:
   * that window's document is the one it was created for.
   */
  restoreOnLaunch: boolean;
  /** The recents, for the document to reopen on launch. */
  recents: RecentDoc[];
  /** Open a document the way the recents list does. */
  openRecent: (path: string, name?: string) => Promise<unknown> | void;
};

export function usePlaceRestore({
  pdf,
  scrollerRef,
  jumpingToPage,
  pendingPage,
  pendingStrip,
  pendingAnnotation,
  pendingScroll,
  skipUntilZoom,
  restoreTick,
  zoom,
  area,
  scrollToPage,
  scrollToPlace,
  alignStripUnderBand,
  alignAnnotationPoint,
  foundAnnotation,
  showPage,
  holdUntil,
  restoreOnLaunch,
  recents,
  openRecent,
}: PlaceRestoreOptions): void {
  const lastOpened = useRef(false);
  /** What the last restore answered with, while it still owns the scroll. */
  const heldPlace = useRef<HeldPlace | null>(null);

  // Start where the reader left off — once, and never in a window that was opened
  // for a document of its own.
  useEffect(() => {
    if (lastOpened.current) return;
    lastOpened.current = true;
    if (!restoreOnLaunch || !isTauri()) return;
    const last = recents.find((doc) => doc.path);
    if (!last?.path) return;
    void openRecent(last.path, last.name);
  }, [openRecent, recents, restoreOnLaunch]);

  // The reader takes their place back the moment they touch it.
  useEffect(() => {
    const release = () => {
      heldPlace.current = null;
      holdUntil.current = 0;
    };
    const events = ["wheel", "pointerdown", "keydown", "touchstart"] as const;
    for (const name of events) {
      window.addEventListener(name, release, { capture: true, passive: true });
    }
    return () => {
      for (const name of events) window.removeEventListener(name, release, { capture: true });
    };
  }, [holdUntil]);

  // Answer the open's request for a page, once its boxes exist; and keep answering
  // for the place it put the reader on while the document is still resizing.
  useLayoutEffect(() => {
    /**
     * Put the reader on `target` — a band, an annotation pin, a remembered scroll
     * line, or the top of a page.
     *
     * `done` answered it, `wait` found the document not laid out enough to mean
     * anything yet, `none` means a later pass owns it (no document, or the fit zoom
     * has not landed).
     */
    const place = (target: RestoreTarget): "done" | "wait" | "none" => {
      if (!pdf || skipUntilZoom.current) return "none";
      const scroller = scrollerRef.current;
      if (!scroller) return "wait";
      const node = scroller.querySelector<HTMLElement>(`[data-page="${target.page}"]`);
      if (!node) return "wait";
      // The box a scroll would move has to have a size first, or the offset is
      // clamped away and the request is spent on a move nobody can see.
      if (!restoreReady(area, { height: node.getBoundingClientRect().height })) return "wait";

      let requested: number | null;
      switch (target.kind) {
        case "strip":
          requested = alignStripUnderBand(node, target.fracY)?.scrollTop ?? null;
          break;
        case "annotation":
          requested = alignAnnotationPoint(node, target.fracY)?.scrollTop ?? null;
          break;
        case "scroll":
          requested = scrollToPlace(node, target.scroll);
          break;
        case "page":
          requested = scrollToPage(node);
          break;
      }
      if (requested == null) return "wait";
      // The pages changed shape under the write, or the box was not the one the
      // offset was measured against: not a place yet.
      const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      return restoreLanded(requested, scroller.scrollTop, maxScrollTop) ? "done" : "wait";
    };

    /**
     * The page readout answers to the jump for a moment, not to the scroll it passes.
     *
     * The page is *named* here rather than left to the scroll listener: a strip or
     * annotation restore puts the passage on the reading line, not the page's top,
     * and the listener holds its answer until the page's top has arrived — so the
     * counter would go on naming the page the reader left until they scrolled.
     */
    const ownReadout = (page: number) => {
      jumpingToPage.current = page;
      showPage(page);
      window.setTimeout(() => {
        if (jumpingToPage.current === page) jumpingToPage.current = null;
      }, JUMP_OWNED_MS);
    };

    /**
     * One pass at the open's request. True when there is nothing left to wait for:
     * it was answered, or a later pass owns it.
     */
    const answerPending = (): boolean => {
      const targetPage = pendingPage.current;
      if (targetPage == null) return false;
      if (!pdf || skipUntilZoom.current) return true;
      const pageHeight = pdf.pages.find((candidate) => candidate.index === targetPage)?.height ?? 0;
      const resolved = resolveRestoreTarget({
        page: targetPage,
        strip: pendingStrip.current,
        annotation: pendingAnnotation.current,
        scroll: pendingScroll.current,
        pageHeight,
      });
      if (!resolved) return false;
      if (place(resolved) !== "done") return false;
      pendingPage.current = null;
      pendingStrip.current = null;
      pendingAnnotation.current = null;
      pendingScroll.current = null;
      heldPlace.current = { pdf, target: resolved };
      holdUntil.current = performance.now() + RESTORE_HOLD_MS;
      ownReadout(resolved.page);
      if (resolved.kind === "annotation") foundAnnotation(resolved.id);
      return true;
    };

    /**
     * The rescale that followed the open: put the strip or annotation back on the
     * reading line at whatever zoom has landed.
     *
     * Only while the hold is live and only for the document the place belongs to —
     * a reader who opened another file in this window is somewhere else entirely.
     */
    const keepHeldPlace = (): void => {
      const held = heldPlace.current;
      if (!held || held.pdf !== pdf || performance.now() > holdUntil.current) {
        heldPlace.current = null;
        return;
      }
      place(held.target);
    };

    if (pendingPage.current == null) {
      keepHeldPlace();
      return;
    }

    // The request is there but the page area may not be: try now, then on each frame
    // until the document is laid out enough to answer it.
    if (answerPending()) return;
    const until = performance.now() + RESTORE_WAIT_MS;
    let frame = 0;
    let stopped = false;
    const step = (): void => {
      if (stopped) return;
      if (answerPending()) return;
      if (performance.now() > until) return;
      frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);
    return () => {
      stopped = true;
      window.cancelAnimationFrame(frame);
    };
  }, [
    alignAnnotationPoint,
    alignStripUnderBand,
    area,
    foundAnnotation,
    holdUntil,
    jumpingToPage,
    pdf,
    pendingAnnotation,
    pendingPage,
    pendingStrip,
    pendingScroll,
    restoreTick,
    scrollerRef,
    scrollToPage,
    scrollToPlace,
    showPage,
    skipUntilZoom,
    zoom,
  ]);
}
