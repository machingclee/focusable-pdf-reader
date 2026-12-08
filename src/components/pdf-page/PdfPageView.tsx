/**
 * One page of the open PDF, as the reader sees it.
 *
 * The page draws itself and everything that belongs to it: the canvas, the text
 * layer the links and the selection live on, the document's saved marks, the
 * annotations, the search hits, and whichever tool is armed on it (the highlight
 * pen, the annotation catch). It is a component of its own because the page is
 * the one place all of those spaces meet, and because a page must not re-render
 * the reader's zoom: its sizes go to CSS as custom properties, so a zoom tick
 * rewrites one variable on the column instead of re-rendering every page.
 *
 * The page takes no pointer of its own beyond the tools: a press passes through
 * to the words, so text stays selectable and a drag still scrolls. What it does
 * answer is a right-click, matched by hit test against the marks and pins it is
 * drawing (`markAtPoint`, `annotationAtPoint`) rather than by DOM targets, so the
 * slack of a hit is a length on screen and is as forgiving at 400% as at 100%.
 */
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import {
  renderPageAnnotationLayer,
  renderPageToCanvas,
  renderPageTextLayer,
  type LoadedPage,
  type PdfLinkActions,
} from "../../pdf";
import type { SearchBox } from "../../search";
import { bindPageHighlightDraft, unbindPageHighlightDraft } from "../../pageHighlightDraft";
import {
  MARK_HIT_SLACK_PX,
  markAtPoint,
  type StripHighlight,
} from "../../stripHighlight";
import {
  ANNOTATION_HIT_SLACK_PX,
  annotationAtPoint,
  type PageAnnotation,
} from "../../annotation";
import { distanceFromReader } from "../../renderScheduler";
import { PdfPagePen } from "../highlight/PdfPagePen";
import { PdfPageAnnotationCatch } from "../annotation/PdfPageAnnotationCatch";
import { PageAnnotationView, type AnnotationContentTools, type AnnotationEditTools } from "../annotation/PageAnnotation";

/** Stands in for a page that owns no pins, so the common case allocates nothing. */
export const NO_ANNOTATIONS: readonly PageAnnotation[] = [];

/**
 * The floor under the column's lookahead: a page this close to the window is painted
 * whatever the reading page says.
 *
 * The lookahead is the plan — four pages either side of the reader, counted in pages
 * (`pageLookahead`) — but it is read from the page the reader is *on*, and that
 * answer can lag the scroll: it is written once a page boundary is crossed, and a
 * jump holds it on the page being left until the scroller lands. This band is what
 * covers the gap: a page that is on screen, or within a page height of it, paints
 * itself now. Vertical first, because the reader moves down the page column; the
 * sides are wider only for a spread wider than the window.
 *
 * A page height at 1:1, and shorter than that at a large zoom — which is all right,
 * because the lookahead's page count still reaches further than any fixed margin
 * could, and an on-screen page is inside this band at every zoom.
 *
 * It is the floor under the *release* as well: a page in this band is on screen, and
 * no answer about where the reader is supposed to be is allowed to take the page out
 * from under them.
 */
const PAGE_NEAR_WINDOW = "1200px 800px";

export const PdfPageView = memo(function PdfPageView({
  page,
  renderZoom,
  active = true,
  lookahead = false,
  retain = true,
  hits,
  activeHit,
  marks = [],
  annotations = NO_ANNOTATIONS,
  highlighting = false,
  onStroke,
  onMarkContextMenu,
  annotating = false,
  onAnnotationPoint,
  onAnnotationMenu,
  foundAnnotationId = null,
  movingAnnotationId = null,
  onAnnotationPress,
  annotationContent = null,
  annotationEdit = null,
  linkActionsRef,
  viewportRef = null,
}: {
  page: LoadedPage;
  renderZoom: number;
  /**
   * Whether this page's PDF is the currently visible tab.
   *
   * Inactive PDFs stay mounted so switching back is instant: while inactive,
   * neither the render latch nor the release latch changes, so already-painted
   * canvases and layers stay intact and no background renders start.
   */
  active?: boolean;
  /**
   * The column's lookahead has this page in it: the reader is a few pages away, and
   * the bitmap should be ready by the time the window reaches it.
   *
   * A request to paint *early*, not the right to paint — a page that has already
   * painted and is still wanted has nothing to do about being asked again.
   */
  lookahead?: boolean;
  /**
   * This page is still close enough to the reader to keep what it has painted.
   *
   * Past this window the page is given back: the canvas goes to zero (a bitmap is ~5MB
   * at 100% on retina), the two layers are emptied, and pdf.js's per-page cache is
   * dropped with them. A long document read to the end would otherwise hold all of that
   * for every page it ever showed — which is not merely a number: at ~1.2GB the webview
   * stops being able to paint the tiles a scroll asks for, and the page area tears open
   * onto the stage under the reader's eyes.
   */
  retain?: boolean;
  hits: Array<{ index: number; boxes: SearchBox[] }>;
  activeHit: number;
  /** This page's marks, in PDF points. They belong to the document. */
  marks?: readonly StripHighlight[];
  /** This page's annotations, in PDF points. The document owns them too. */
  annotations?: readonly PageAnnotation[];
  /** The toolbar pen is down, so a drag on this page lays a stroke. */
  highlighting?: boolean;
  /**
   * These four take this page's number because the page is what binds them.
   *
   * A handler closed over `page.index` here would be a new function on every
   * render of the column, which is a new prop — and a new prop is `memo` deciding
   * to redraw this page. Passing the page instead lets the column hand down the one
   * function it already has, so a zoom that changes nothing about a page's content
   * leaves every page alone. `memo` on this component only pays for itself this way.
   */
  onStroke?: (page: number, mark: StripHighlight) => void;
  /** Open this stroke's menu at the pointer. The pen is what offers it. */
  onMarkContextMenu?: (page: number, mark: StripHighlight, x: number, y: number) => void;
  /** The annotation tool is armed, so a click on this page places a pin. */
  annotating?: boolean;
  onAnnotationPoint?: (
    page: number,
    point: { x: number; y: number },
    clientX: number,
    clientY: number,
  ) => void;
  /**
   * A pin was right-clicked: open its menu at the pointer.
   *
   * No page: a pin is found by its own identity, so this one is already the same
   * function for every page and needs no binding at all.
   */
  onAnnotationMenu?: (annotation: PageAnnotation, x: number, y: number) => void;
  /** The pin a reference just scrolled to, pulsed once so it can be found. */
  foundAnnotationId?: number | null;
  /** The pin being moved: it is drawn where the drag left it until it is placed. */
  movingAnnotationId?: number | null;
  /**
   * A left press on a pin: the start of a drag, or of nothing at all.
   *
   * The page does not decide which — it reports where the press landed, and `App`
   * waits for the pointer to travel before calling the piece a drag.
   */
  onAnnotationPress?: (annotation: PageAnnotation, clientX: number, clientY: number) => void;
  /**
   * What the writing inside a pin needs: its document, the two reveal handlers, and
   * the two writes an edit made inside the content makes.
   */
  annotationContent?: AnnotationContentTools | null;
  /**
   * The pin whose writing is being changed in place, and the answers an edit gives.
   *
   * The edit is a page's own business to *draw* — it stands at the annotation's
   * corner, at the page's zoom — while which pin it is and where the text goes are
   * the viewer's, so only the fact is threaded down here.
   */
  annotationEdit?: AnnotationEditTools | null;
  /** Clicks on this page's link annotations. Stable for the life of the viewer. */
  linkActionsRef: { readonly current: PdfLinkActions };
  /**
   * The scroll box the pages ride in, which is the observer's root.
   *
   * Not the viewport, which is the default and the wrong one here. An intersection
   * is the target's box clipped by *every* ancestor that clips — and this page's
   * clipping ancestor is the scroller, not the window. A `rootMargin` on the window
   * as the root therefore cannot reach a page that sits below the scroller's own
   * bottom edge, so the margin written for it did nothing: every page began painting
   * only once it was already on screen, which is the blank sheet that filled in as
   * the reader scrolled past it.
   *
   * With the scroller as the root, the margin is measured against the box the pages
   * actually move in, and it means what it says.
   */
  viewportRef?: RefObject<HTMLDivElement | null> | null;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const annotationLayerRef = useRef<HTMLDivElement>(null);
  const highlightDraftRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  /**
   * Whether this page holds a bitmap, a text layer and a link layer right now.
   *
   * Two-way, unlike the latch this replaced. It rises when the page is worth painting
   * — inside the column's lookahead, or close enough to the window to be about to be
   * seen — and falls only when the page is past the *retaining* window, which is the
   * one thing that keeps a long document from holding a canvas for every page it has
   * ever shown.
   */
  const [shouldRender, setShouldRender] = useState(false);
  /**
   * Whether the page is in the band around the window — on screen, or a page height
   * from it.
   *
   * State rather than a ref, because it answers two questions that are both rendered
   * from: it is the floor under painting, and the thing that keeps a page the reader can
   * actually see from being released.
   */
  const [near, setNear] = useState(false);
  /** `near` for the render priorities, which are read long after the render that made them. */
  const nearRef = useRef(near);
  nearRef.current = near;

  /* Painting: the column's lookahead asks for the bitmap before the scroll needs it,
     and the band around the window is the floor under that plan. Together they are the
     whole of the difference between a page that is there when it arrives and one that
     fills in. Inactive PDFs hold their current latch steady so hidden tabs never steal
     render slots or drop painted bitmaps. */
  useEffect(() => {
    if (!active) return;
    if (lookahead || near) setShouldRender(true);
  }, [active, lookahead, near]);

  /* Giving back: past the retaining window, and not in the band around the window, the
     page becomes what it was before it was ever reached. Nothing in the reader's way is
     released — a page the observer can still see keeps its bitmap whatever the reading
     page says, which covers the frame a jump spends before it lands (see
     `PAGE_NEAR_WINDOW`). */
  useEffect(() => {
    if (!active) return;
    if (retain || near) return;
    setShouldRender(false);
  }, [active, retain, near]);

  useEffect(() => {
    if (!active) return;
    const node = highlightDraftRef.current;
    if (!node) return;
    bindPageHighlightDraft(page.index, node);
    return () => unbindPageHighlightDraft(page.index, node);
  }, [active, page.index]);

  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        // Two-way, because the band is now both the paint floor and the release guard: a
        // page that has left it stops holding the release off, and one that comes back
        // into it paints again.
        setNear(entry?.isIntersecting ?? false);
      },
      // Measured from the scroller's own box, see `viewportRef`. The lookahead is the
      // plan and this is the floor under it: whatever the reading page says, a page
      // this close to the window paints now. See `PAGE_NEAR_WINDOW`.
      { root: viewportRef?.current ?? null, rootMargin: PAGE_NEAR_WINDOW },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [viewportRef]);

  useEffect(() => {
    if (!shouldRender) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const task = renderPageToCanvas(page.pdfPage, canvas, renderZoom, () =>
      !activeRef.current
        ? 10_000 + page.index
        : nearRef.current
          ? -2
          : distanceFromReader(page.index),
    );
    return () => task.cancel();
  }, [page, renderZoom, shouldRender]);

  useEffect(() => {
    if (!shouldRender) return;
    const container = textLayerRef.current;
    if (!container) return;
    const task = renderPageTextLayer(page.pdfPage, container, page.textContent, () =>
      !activeRef.current
        ? 11_000 + page.index
        : nearRef.current
          ? -1
          : 1_000 + distanceFromReader(page.index),
    );
    return () => task.cancel();
  }, [page, shouldRender]);

  useEffect(() => {
    if (!shouldRender) return;
    const container = annotationLayerRef.current;
    if (!container) return;
    const task = renderPageAnnotationLayer(page.pdfPage, container, linkActionsRef, () =>
      !activeRef.current
        ? 11_000 + page.index
        : nearRef.current
          ? -1
          : 1_000 + distanceFromReader(page.index),
    );
    return () => task.cancel();
  }, [page, shouldRender, linkActionsRef]);

  /* The give-back itself, and the reason it is a pass of its own: the three effects
     above release their tasks when `shouldRender` falls, and this runs after them, so
     the bitmap is never freed under a render still writing into it.

     A canvas gives its memory back only when it is resized, so the page goes to nothing
     rather than being cleared — the CSS box is what holds the page's place in the
     column, and it is the shell that owns it, not the canvas. The two layers are
     emptied for the same reason: a page that has been released must cost the document
     nothing at all, and its text layer is thousands of spans.

     The last of it is pdf.js's own cache, and it is the half a page does not own: after
     a page has been drawn, pdf.js keeps the page's operator list and its decoded images
     alive (`_intentStates`, `objs`) until `cleanup()` is called, and nothing else ever
     calls it. That cache is why moving through a long document grew the webview by
     megabytes a page even after the bitmap was given back. `cleanup()` is safe to call
     at any time: with a render in flight it only sets a pending flag and cleans up when
     that render ends, and a page asked for again is re-sent by the worker — a little
     worker CPU on the way back, and nothing on screen.

     Not `document.cleanup()`: that one throws while any page is rendering, and it would
     drop the whole document's cache for a reader who is still in it. */
  useEffect(() => {
    if (shouldRender) return;
    const canvas = canvasRef.current;
    if (canvas && (canvas.width !== 0 || canvas.height !== 0)) {
      canvas.width = 0;
      canvas.height = 0;
      delete canvas.dataset.painted;
    }
    textLayerRef.current?.replaceChildren();
    annotationLayerRef.current?.replaceChildren();
    page.pdfPage.cleanup();
  }, [shouldRender, page]);

  const highlightMarks = useMemo(() => {
    return marks.flatMap((mark, index) => {
      const width = Math.abs(mark.x1 - mark.x0);
      if (width < 0.5) return [];
      return [{
        key: `${page.index}-${index}`,
        x: Math.min(mark.x0, mark.x1),
        y: mark.y,
        w: width,
        h: mark.size,
      }];
    });
  }, [marks, page.index]);

  /**
   * The saved mark under the pointer, as an index into `marks`.
   *
   * The marks themselves take no pointer — the words under them stay selectable
   * — so a right-click is matched against them by hit test instead: the pointer's
   * place is put back into PDF points through the page's current box, the space
   * the marks live in. The slack is a length on screen, so a stroke's edge is as
   * forgiving at 400% as at 100%.
   */
  const markUnderPointer = (clientX: number, clientY: number): number | null => {
    const host = wrapRef.current;
    if (!host || marks.length === 0) return null;
    const rect = host.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const scale = rect.width / (page.width > 0 ? page.width : 1);
    return markAtPoint(
      marks,
      { x: (clientX - rect.left) / scale, y: (clientY - rect.top) / scale },
      MARK_HIT_SLACK_PX / scale,
    );
  };

  /**
   * The pin under the pointer, as an index into `annotations`.
   *
   * Measured the same way a mark is: the pointer's place is put back into PDF
   * points through the page's current box, and the slack is a length on screen so a
   * pin's edge answers the same at every zoom.
   */
  const annotationUnderPointer = (clientX: number, clientY: number): number | null => {
    const host = wrapRef.current;
    if (!host || annotations.length === 0) return null;
    const rect = host.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const scale = rect.width / (page.width > 0 ? page.width : 1);
    return annotationAtPoint(
      annotations,
      { x: (clientX - rect.left) / scale, y: (clientY - rect.top) / scale },
      { width: page.width },
      ANNOTATION_HIT_SLACK_PX / scale,
    );
  };

  const annotationAt = (clientX: number, clientY: number): PageAnnotation | null => {
    const index = annotationUnderPointer(clientX, clientY);
    if (index == null) return null;
    return annotations[index] ?? null;
  };

  /**
   * Right-clicking a stroke is how one is removed.
   *
   * The stroke's whole length is the target, so there is no control to aim at on
   * the page. It is the pen's menu: with the pen put down a right-click keeps its
   * reading meaning (the strip's own menu in focus mode), and no delete path is
   * invented on the page while reading.
   *
   * A pin is the exception, and it comes first: it is a small thing with its own
   * identity, so a right-click that lands on one is about that annotation whatever
   * tool happens to be armed.
   */
  const onPageContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    // A move is placed by the next right-click, wherever it lands — so the page
    // lets the press through to the stage, which is what answers it.
    if (movingAnnotationId != null) return;
    const annotation = onAnnotationMenu ? annotationAt(event.clientX, event.clientY) : null;
    if (annotation && onAnnotationMenu) {
      event.preventDefault();
      event.stopPropagation();
      onAnnotationMenu(annotation, event.clientX, event.clientY);
      return;
    }
    if (!highlighting || !onMarkContextMenu) return;
    const index = markUnderPointer(event.clientX, event.clientY);
    if (index == null) return;
    const mark = marks[index];
    if (!mark) return;
    // The menu is what answered this press; the stage's own right-click must not
    // open the strip's menu behind it as well.
    event.preventDefault();
    event.stopPropagation();
    onMarkContextMenu(page.index, mark, event.clientX, event.clientY);
  };

  return (
    <div
      ref={wrapRef}
      className="page-shell"
      data-page={page.index}
      onContextMenu={onPageContextMenu}
      style={{
        /* Sizes live in CSS as `calc(var(--page-w) * var(--zoom))`, so a zoom
           tick only rewrites one custom property on the column instead of
           re-rendering every page in the document. */
        ["--page-w" as string]: String(page.width),
        ["--page-h" as string]: String(page.height),
      }}
    >
      <canvas ref={canvasRef} />
      {/* One multiply group for every mark on this page, saved or still being
          drawn. The shapes are one yellow, so a crossing stays that yellow, and
          the group multiplies it into the paper. The same list is what the
          note preview paints.

          The group is only worn when it has something to blend — a saved mark, or the
          pen being down (a stroke being drawn is not in `marks` until it is saved, and
          its draft shows inside this group). A blend mode costs the page its own
          composition pass on every tile a scroll rasterizes, and a page with no marks
          would be blending an empty group, which is the same pixels as no group at all. */}
      <div
        className={
          highlightMarks.length > 0 || highlighting ? "page-highlights is-blending" : "page-highlights"
        }
        aria-hidden
      >
        {highlightMarks.map((mark) => (
          <div
            key={mark.key}
            className="page-highlight"
            style={{
              ["--hit-x" as string]: String(mark.x),
              ["--hit-y" as string]: String(mark.y),
              ["--hit-w" as string]: String(mark.w),
              ["--hit-h" as string]: String(mark.h),
            }}
          />
        ))}
        <div
          className="page-highlight"
          ref={highlightDraftRef}
          hidden
        />
      </div>
      <div ref={textLayerRef} className="textLayer" />
      {/* Link annotations sit above the text so a click hits the link, and
          after the text layer so a drag that is selecting words can pass
          through them (see `.textLayer.selecting ~ .annotationLayer`). */}
      <div ref={annotationLayerRef} className="annotationLayer" />
      {hits.length > 0 && (
        <div className="search-layer" aria-hidden>
          {hits.map((hit) =>
            hit.boxes.map((box, boxIndex) => (
              <div
                key={`${hit.index}-${boxIndex}`}
                data-hit={hit.index}
                className={hit.index === activeHit ? "search-hit current" : "search-hit"}
                style={{
                  ["--hit-x" as string]: String(box.left),
                  ["--hit-y" as string]: String(box.top),
                  ["--hit-w" as string]: String(box.width),
                  ["--hit-h" as string]: String(box.height),
                }}
              />
            )),
          )}
        </div>
      )}
      {/* The annotations, drawn over the marks so they are not multiplied into the
          paper. Each piece draws itself (`PageAnnotation`): the pin and the card of
          text beside it, laid out by the same function a note's preview paints.
          They take no left click — a press passes through to the words underneath —
          and the press they answer is a right-click, which the page reports from its
          own hit test. The exception is the piece being moved, which is the thing in
          the reader's hand for as long as the move lasts. */}
      {annotations.length > 0 && (
        <div className="page-annotations">
          {annotations.map((annotation) => (
            <PageAnnotationView
              key={annotation.id}
              annotation={annotation}
              pageWidth={page.width}
              pageHeight={page.height}
              found={annotation.id === foundAnnotationId}
              moving={annotation.id === movingAnnotationId}
              editing={annotationEdit?.editingId === annotation.id ? annotationEdit : null}
              onPress={
                onAnnotationPress
                  ? (clientX, clientY) => onAnnotationPress(annotation, clientX, clientY)
                  : undefined
              }
              content={annotationContent}
            />
          ))}
        </div>
      )}
      {highlighting && onStroke && (
        <PdfPagePen
          pageWidth={page.width}
          pageHeight={page.height}
          onStroke={(mark) => onStroke(page.index, mark)}
        />
      )}
      {annotating && onAnnotationPoint && (
        <PdfPageAnnotationCatch
          pageWidth={page.width}
          pageHeight={page.height}
          onPoint={(point, clientX, clientY) =>
            onAnnotationPoint(page.index, point, clientX, clientY)
          }
        />
      )}
      <span className="page-index">{page.index}</span>
    </div>
  );
});
