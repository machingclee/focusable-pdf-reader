/**
 * One strip's thumbnail in the Notes list.
 *
 * Owns three things the list itself should not know about: when the picture is
 * asked for, the render lifecycle (cancel on unmount, so flicking through documents
 * cannot pile up renders), and the failure case — a document whose file has moved
 * gets the page-number placeholder instead of a broken image.
 *
 * The trigger has two modes. Eagerly — what a note card does — the picture is
 * painted as soon as the card is mounted, so scrolling the list finds pictures
 * instead of blank boxes that fill in one by one as rows are reached. The paint
 * goes through pdf.js' two-at-a-time queue, which is what keeps a long list from
 * blocking the frame; a card the reader scrolls to before its turn comes jumps the
 * queue (`renderStripBand`'s `urgent`). Lazily — the default, for a preview drawn
 * on its own — the picture waits until the row is near the window.
 *
 * It also paints the strip's saved marks over the page: the yellow strokes, and
 * the annotations pinned to that page. Both are stored in PDF points, so the same
 * yellow and the same pins sit on the words here and on the page in the viewer.
 * Placing either is the viewer's job: a card is where a strip is read, and its
 * preview carries no pen of its own.
 *
 * The marks are multiplied into the page's own canvas, not laid over it by a
 * second element with `mix-blend-mode`. That blend is a property of a stacking
 * context: the card's hover swell is a `transform`, which makes one, and WebKit
 * could lose the blend when a card was left — the yellow then painted over the
 * words instead of into the paper. Compositing in canvas has no stacking context
 * to lose, and it renders the same in every host: the docked column, the popped
 * out window and a note's own preview.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { getPreviewDocument, renderStripBand, type BandRender } from "../notesPreview";
import { previewAspectRatio, previewWidthCapPx } from "../stripPreview";
import { PREVIEW_PRELOAD_PX, previewInReach, whenScrollingRests } from "../previewVisibility";
import {
  annotationFontPt,
  annotationLinePt,
  annotationMark,
  paintAnnotationsOnPage,
  parseStripAnnotations,
  type PageAnnotation,
} from "../annotation";
import {
  parseHighlights,
  paintHighlightsOnPage,
  previewScale,
  type StripHighlight,
} from "../stripHighlight";

/**
 * A pin's writing, rendered the way the page renders it.
 *
 * This is `MarkdownNote` — the pipeline the viewer's own annotations and the note
 * cards already share — so a `$…$` in an annotation reads as mathematics here instead
 * of as the source it was typed as, and a heading, a list or a picture keeps its
 * shape. Imported directly rather than lazily, unlike a card's note: `PageAnnotation`
 * pulls this module into the viewer's bundle already (a pin's writing on the page *is*
 * markdown), so a lazy import here would split nothing and only cost a frame.
 */
import MarkdownNote from "./MarkdownNote";

/**
 * Fold or open a note.
 *
 * A minus folds the note, preview included. A square opens it again. The
 * control is the whole note's, at the card's top right.
 */
export function NoteFoldButton({
  expanded,
  onToggle,
}: {
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={`notes-fold${expanded ? "" : " is-collapsed"}`}
      aria-expanded={expanded}
      aria-label={expanded ? "Collapse note" : "Expand note"}
      title={expanded ? "Collapse note" : "Expand note"}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onToggle();
      }}
    >
      {expanded ? (
        <span className="notes-fold-minus" aria-hidden />
      ) : (
        <span className="notes-fold-square" aria-hidden />
      )}
    </button>
  );
}

/** Ceilings on the paint size, so a huge column cannot ask for a huge canvas. */
const MAX_TARGET_WIDTH_PX = 1600;
const MIN_TARGET_WIDTH_PX = 320;

/** The part of a saved strip a thumbnail needs: where the band is, in points. */
export type BandSource = {
  page_number: number;
  top: number;
  height: number;
  page_width: number;
};

/**
 * Device pixels to render at.
 *
 * A card spans the whole list, so a fixed size would be soft on a wide window and
 * wasteful on a narrow one. Measured from the box the canvas sits in, and
 * re-measured when the notes column changes width (see the ResizeObserver below)
 * — then held to `previewWidthCapPx`, because the column width past the cap is
 * never drawn on.
 */
function targetWidthFor(canvas: HTMLCanvasElement, capPx: number | null): number {
  const cssWidth = canvas.parentElement?.clientWidth ?? 560;
  const shown = capPx === null ? cssWidth : Math.min(cssWidth, capPx);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const wanted = Math.round(shown * dpr);
  return Math.min(MAX_TARGET_WIDTH_PX, Math.max(MIN_TARGET_WIDTH_PX, wanted));
}

/**
 * The type a preview gives a pin's writing, at the preview's scale.
 *
 * The floor is the canvas' own: a band a few pixels tall should not ask the browser
 * for type it would paint as a smudge, and the two must agree — the canvas' words are
 * what stands in this box until the parser lands.
 */
function annotationTypeAt(scale: number, fontPt: number | undefined): {
  fontSize: string;
  lineHeight: string;
} {
  // The pin's own size on paper, at this preview's scale — the floor is still the
  // canvas': a band a few pixels tall should not ask for type it would smear.
  const fontSize = Math.max(4, annotationFontPt(fontPt) * scale);
  const lineHeight = Math.max(fontSize + 1, annotationLinePt(fontPt) * scale);
  return { fontSize: `${fontSize}px`, lineHeight: `${lineHeight}px` };
}

export function StripThumbnail({
  path,
  band,
  highlights = "[]",
  annotations = "[]",
  openLabel,
  eager = false,
  onOpen,
}: {
  path: string;
  band: BandSource;
  /** The strip's stored marks. Omitted on a preview that only paints the page. */
  highlights?: string;
  /**
   * The annotations on this strip's page. They belong to the document, so they are
   * handed over with the strip; a preview without them paints the page alone.
   */
  annotations?: string;
  /**
   * Paint as soon as there is a box to paint into, rather than waiting until the
   * preview is scrolled near the window.
   *
   * A note card sets it: the list is a column of cards read top to bottom, and a
   * card that is only painted when reached arrives as a white box that fills in
   * while the reader is looking at it. Lazily is for a preview that stands alone —
   * a hovered page, a note's own band in the editor — where there is nothing to
   * scroll through and the paint is the only thing on screen anyway.
   */
  eager?: boolean;
  /**
   * What the open control announces.
   *
   * It is a label, not a tooltip: the page is the card's picture, and a paragraph of
   * the note hanging under the pointer hides the very passage the reader is pointing
   * at. What the card says is written on the card, below it.
   */
  openLabel?: string;
  /** Click the page to open the strip. */
  onOpen?: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  /**
   * The page as pdf.js painted it, before any mark was laid on it.
   *
   * Marks change far more often than the page does — a highlight is toggled, a
   * note is saved somewhere else — and re-rendering the PDF for each of them
   * would flash the card. Keeping the clean page in an offscreen canvas lets the
   * composited canvas be rebuilt from it in one frame.
   */
  const cleanPageRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState<"pending" | "ready" | "failed">("pending");
  const widthCap = previewWidthCapPx(band);
  /**
   * The box this preview keeps before its picture lands.
   *
   * The band's own shape, so the card is already as tall as it will be. Laid out
   * only once the paint is done, a card pushes every row under it down as its
   * picture arrives: a flick down the list then lands somewhere other than where
   * the reader aimed, and the rows below are still blank boxes. `null` for a row
   * that cannot vouch for its geometry — see `previewAspectRatio`.
   */
  const aspectRatio = previewAspectRatio(band);
  /** The stored strokes, parsed once per write rather than on every paint. */
  const marks = useMemo(() => parseHighlights(highlights), [highlights]);
  const marksRef = useRef<StripHighlight[]>(marks);
  marksRef.current = marks;
  /** The pins on this page, parsed the same way and painted over the strokes. */
  const pins = useMemo(() => parseStripAnnotations(annotations), [annotations]);
  const pinsRef = useRef<PageAnnotation[]>(pins);
  pinsRef.current = pins;

  /**
   * The box the band is drawn in, in CSS px.
   *
   * The pins' writings are drawn as live cards over the page (see below), and their
   * boxes come from the same layout the canvas uses — measured in the space the
   * preview is actually shown in, which is the canvas' own width. Read from the
   * element and re-read on a resize, because the notes column sets that width.
   */
  const [boxWidth, setBoxWidth] = useState(0);

  /**
   * The writings to lay over the page, each in its pin's own card box.
   *
   * A canvas cannot render markdown — a `$…$` stays the source it was typed as — so
   * the pins are painted onto the page and their writing is left to `MarkdownNote`,
   * the pipeline the page and the cards already share. The box is `annotationMark`'s,
   * the same one the canvas card would have been clipped to, so a pin lands where it
   * lands in the viewer.
   */
  const cards = useMemo(() => {
    if (boxWidth <= 0) return [];
    return pins.flatMap((annotation) => {
      const mark = annotationMark(annotation, band, boxWidth);
      if (!mark || mark.card.width <= 0) return [];
      return [{ annotation, mark }];
    });
  }, [pins, band, boxWidth]);
  /** The preview's scale, which is what turns the annotation's points into its type. */
  const scale = previewScale(boxWidth, band.page_width);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const measure = () => setBoxWidth(canvas.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    // The card is padded, so the canvas' parent is the box the band has to fill.
    const host = canvas?.parentElement;
    if (!canvas || !host) return;
    /** Widest this band is ever drawn: `PREVIEW_MAX_SCALE` × its page width. */
    const capPx = previewWidthCapPx(band);

    let cancelled = false;
    /** Bumped per paint, so a resize can abandon the paint it interrupted. */
    let generation = 0;
    let render: BandRender | null = null;
    /** Device pixels wide the canvas was last painted at; 0 until the first paint. */
    let paintedWidth = 0;
    let resizeTimer: number | undefined;
    /** The picture is on the canvas, or known to be unavailable. Nothing more to ask. */
    let settled = false;
    /**
     * How this card asks for its paint.
     *
     * `urgent` is read when the paint's turn comes in pdf.js' queue rather than when
     * it is asked for, so a reader who reaches a card while its document is still
     * opening has already moved it to the front by the time it asks for a slot.
     * A shared object rather than an argument for exactly that reason.
     */
    const ask = { urgent: false };

    const draw = async () => {
      const width = targetWidthFor(canvas, capPx);
      const mine = ++generation;
      render?.cancel();
      render = null;
      paintedWidth = width;

      try {
        const pdf = await getPreviewDocument(path);
        if (cancelled || mine !== generation) return;
        const next = renderStripBand(canvas, pdf, band, width, ask);
        render = next;
        // pdf.js rejects with a cancellation when the render is torn down (row
        // scrolled away, panel closed, document changed, column resized mid-paint).
        // The await below still reports it to the UI; this attached handler only
        // guarantees the rejection is never reported as unhandled meanwhile.
        next.promise.catch(() => undefined);
        await next.promise;
        if (cancelled || mine !== generation) return;
        // The page is painted: keep a clean copy to composite marks onto, then
        // lay this card's own marks down before the canvas is revealed.
        const clean = cleanPageRef.current ?? document.createElement("canvas");
        cleanPageRef.current = clean;
        clean.width = canvas.width;
        clean.height = canvas.height;
        clean.getContext("2d")?.drawImage(canvas, 0, 0);
        paintHighlightsOnPage(canvas, marksRef.current, band);
        // Pins only: the writing stands over the page as a live card (see `cards`).
        paintAnnotationsOnPage(canvas, pinsRef.current, band, { writing: false });
        setStatus("ready");
        settled = true;
      } catch {
        // Cancellation lands here as well; the flags tell them apart.
        if (!cancelled && mine === generation) {
          setStatus("failed");
          settled = true;
        }
      }
    };

    let asked = false;
    let stopWaiting = () => {};
    /**
     * Ask for the picture, unless it is already on its way or already on the canvas.
     *
     * `urgent` means the reader is on this row. Every card in the list asks at once,
     * so without it a row scrolled to before its turn comes would arrive behind all
     * the cards above it. The ask sets `ask.urgent`, which the paint reads when it
     * takes its slot; a paint that is already *queued* took its place as an ordinary
     * one, so it is given up and asked for again — unless pdf.js has begun it, in
     * which case it is nearly here and must be left alone (`hasStarted`).
     *
     * A card with no box has nothing to paint into, and its corners all measure zero
     * — which the reach check below reads as "in the window". That is the card of a
     * hidden tab: the Dashboard stays mounted behind the PDF view (see `DashboardTab`),
     * and asking there would put a screenful of hidden rows through pdf.js at the
     * width floor. Nothing is claimed; both observers below ask again when the tab is
     * shown.
     */
    function want(urgent = false) {
      if (settled) {
        // Nothing left to ask: the picture is there, and the row stops being watched.
        observer.disconnect();
        return;
      }
      if ((canvasRef.current?.parentElement?.clientWidth ?? 0) <= 0) return;
      if (urgent) ask.urgent = true;
      if (!asked) {
        asked = true;
        // Lazily, the reach checks own the only ask a card gets, so the watching can
        // stop there. Eagerly the observer stays on: it is how a row the reader has
        // scrolled to moves up the queue.
        if (!eager) {
          observer.disconnect();
          stopWaiting();
        }
        void draw();
        return;
      }
      if (!eager || !urgent || !render || render.hasStarted()) return;
      void draw();
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        want(true);
      },
      { rootMargin: `${PREVIEW_PRELOAD_PX}px` },
    );
    observer.observe(canvas);

    /* The observer only speaks when a row's intersection *changes*, and a flick of
       the wheel can carry the list past a whole row between two frames: that row
       was never intersecting while anything was sampled, so no entry is queued for
       it and it would stay a blank, correctly-sized box until the reader scrolled
       it in again. Look once more each time the list comes to rest — the moment the
       reader is actually reading it (`previewVisibility`).

       Eagerly there is nothing to catch up on: the picture was asked for at mount,
       and a row the flick went past is already in the queue, possibly at its front
       (the observer still deals with that part). */
    if (!eager) {
      stopWaiting = whenScrollingRests(() => {
        if (previewInReach(canvas)) want();
      });
    }

    // The band fills the card up to its page's width, and the card fills whatever
    // the notes column is wide. So a resized column means the canvas is being
    // stretched past what it was painted at (soft) or squeezed (wasteful), and one
    // repaint fixes both — until the column passes the cap, where the band has
    // stopped changing size and there is nothing left to repaint.
    // Ignoring small changes keeps a drag on the panel's edge from queueing a
    // render per pixel.
    const resizeObserver = new ResizeObserver(() => {
      if (paintedWidth === 0) {
        // No picture yet. Lazily the observer above owns the first paint; eagerly
        // this is where a card in a column that has just been opened starts, since a
        // hidden tab gave it no width to paint into and the ask at mount came to
        // nothing.
        if (eager) want();
        return;
      }
      // A card with no box is not being resized: the Dashboard tab it lives in is
      // hidden behind the PDF view (it stays mounted, see `DashboardTab`), and the
      // floor `targetWidthFor` would answer with is not a width to lay this band
      // out at. The observer fires again — with the real width — when the tab comes
      // back, so nothing is missed and nothing is painted twice.
      if ((canvas.parentElement?.clientWidth ?? 0) <= 0) return;
      const width = targetWidthFor(canvas, capPx);
      if (Math.abs(width - paintedWidth) < Math.max(48, paintedWidth * 0.15)) return;
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => void draw(), 120);
    });
    resizeObserver.observe(host);

    // The eager ask: the card paints itself now, so the reader scrolling the list
    // finds pictures rather than boxes that fill in as they arrive.
    if (eager) want();

    return () => {
      cancelled = true;
      observer.disconnect();
      stopWaiting();
      resizeObserver.disconnect();
      window.clearTimeout(resizeTimer);
      render?.cancel();
    };
    // The geometry is the picture. A new mark list must not repaint the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, band.page_number, band.top, band.height, band.page_width, eager]);

  /**
   * The saved marks, multiplied into the page, and the pins drawn over them.
   *
   * The card starts again from the clean page — a mark can be removed as well as
   * added, so painting over what is already there would leave the old yellow
   * behind — and `paintHighlightsOnPage` lays the whole list on in one multiply
   * pass, so two crossing strokes are the same yellow as one. The pins come after
   * it, over the marks, the way they stand on the page in the viewer. The canvas is
   * the bitmap already on screen, so the composited result never depends on what
   * other cards are doing or on the card's own hover transform.
   */
  useEffect(() => {
    const canvas = canvasRef.current;
    const clean = cleanPageRef.current;
    if (!canvas || !clean || status !== "ready") return;
    // A repaint owns the canvas for a moment; it composites the marks itself
    // when it finishes (see `draw`), so there is nothing to do until then.
    if (clean.width !== canvas.width || clean.height !== canvas.height) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "copy";
    context.drawImage(clean, 0, 0);
    context.restore();
    paintHighlightsOnPage(canvas, marks, band);
    paintAnnotationsOnPage(canvas, pins, band, { writing: false });
  }, [marks, pins, status, band]);

  return (
    <span className={`notes-shot${status === "ready" ? " is-ready" : ""}`}>
      <span
        className="notes-shot-page"
        // The strip is shown at up to `PREVIEW_MAX_SCALE` times its page's width
        // and centred in the card: past that a wider column gives the band no more
        // paper, so what grows is the white margin beside it, not the type.
        style={widthCap === null ? undefined : { maxWidth: `${widthCap}px` }}
      >
        <canvas
          ref={canvasRef}
          aria-hidden
          // The band's own shape, held from the first frame: the picture lands in
          // a box that already has the size it will keep.
          style={aspectRatio === null ? undefined : { aspectRatio }}
          className={aspectRatio === null ? "is-unmeasured" : undefined}
        />
        {/* The pins are on the page; their writings stand over it, as markdown.
            Inside this box so they swell with it, and above the canvas so the
            typing's own shape is what is read. `inert` because a preview is a
            picture: a link or a nested note in the writing is not a control here. */}
        {status === "ready" && cards.length > 0 && (
          <span className="notes-shot-annotations" aria-hidden inert>
            {cards.map(({ annotation, mark }) => (
              <span
                key={annotation.id}
                className="notes-shot-annotation"
                style={{
                  left: `${mark.card.left}px`,
                  top: `${mark.card.top}px`,
                  width: `${mark.card.width}px`,
                  // The annotation's own type, at this preview's scale.
                  ...annotationTypeAt(scale, annotation.font_size),
                }}
              >
                <MarkdownNote markdown={annotation.text} />
              </span>
            ))}
          </span>
        )}
        {onOpen && (
          <button
            type="button"
            className="notes-shot-hit"
            aria-label={openLabel || "Open this strip"}
            onClick={onOpen}
          />
        )}
      </span>
      {status === "failed" && <span className="notes-shot-fallback">p.{band.page_number}</span>}
    </span>
  );
}
