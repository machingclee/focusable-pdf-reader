/**
 * The pages themselves, inside the stage's scroller: the document laid out single
 * or two-up, or the invitation when nothing is open.
 *
 * The column is a component of its own because it is the one place the page's
 * tools meet: the search hits painted on a page, the document's marks, its pins,
 * and whichever tool is armed. What it draws *of* them is defined elsewhere — the
 * marks and pins belong to the document, the hits to the find bar — and this
 * column decides which page gets which of them.
 *
 * What the reader has chosen — the zoom, the layout, the hit they are on — the
 * column reads from the store itself. That is why no zoom, layout or find state is
 * threaded down through the viewer: a zoom tick rewrites one custom property on
 * the column and re-renders the column, not the window that holds the stage.
 *
 * The zoom is handed to CSS as one custom property on the column (`--zoom`), so a
 * zoom tick rewrites a variable instead of re-rendering every page in the
 * document.
 *
 * The column also decides **which page is painted early**, and **which page is given
 * back**: the pages either side of the one being read are painted before the scroll
 * reaches them (`pageLookahead`), so a page's bitmap is ready rather than filling in
 * under the reader's eye; the ones that fall further behind are released, so a long
 * document costs a bounded amount of the webview's memory instead of a canvas per page
 * ever seen. That is a second reason the reading page is read from the store here —
 * the page the counter names is the page the reader is looking at, and it is already
 * written once a scroll frame.
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { PdfPageView } from "./PdfPageView";
import { EmptyDocument } from "../stage/EmptyDocument";
import type { LoadedPdf, PdfLinkActions } from "../../pdf";
import type { RecentDoc } from "../../prefs";
import type { SearchBox } from "../../search";
import type { DocumentHighlight, StripHighlight } from "../../stripHighlight";
import type { PageAnnotation } from "../../annotation";
import type { AnnotationContentTools, AnnotationEditTools } from "../annotation/PageAnnotation";
import { pairPages, SPREAD_GAP_PX } from "../../pageLayout";
import { pageLookahead, RENDER_AHEAD_PAGES, retainPages, withinLookahead } from "../../pageLookahead";
import { noteScroll, setReadingPage } from "../../renderScheduler";
import { perf } from "../../perfFlags";
import { useAppSelector } from "../../store/hooks";
import {
  selectCurrentPage,
  selectPageLayout,
  selectPdfDarkMode,
  selectZoom,
} from "../../store/slices/viewerSlice";
import { selectActiveHit, selectSearchHits } from "../../store/slices/searchSlice";

/**
 * How long the zoom has to sit still before every page canvas is redrawn at it.
 *
 * A live pinch never reaches this component any more — a gesture draws itself as a
 * transform on the column and commits once, at the end (`createTransientZoom`) — so
 * what this delay now absorbs is a held `⌘` + `+`, which is one commit per key
 * repeat. Short, because the reader is looking at a stretched bitmap until the
 * redraw lands; and capped, because a key held for a second would otherwise
 * postpone the redraw for the whole second.
 */
const RENDER_ZOOM_DEBOUNCE_MS = 90;
const RENDER_ZOOM_MAX_WAIT_MS = 260;

/**
 * A value that follows another after it has been still for `delay` ms, but never
 * later than `maxWait` after it started moving.
 */
function useDebouncedValue<T>(value: T, delay: number, maxWait: number): T {
  const [settled, setSettled] = useState(value);
  /** When the value now waiting began to wait; `null` when nothing is waiting. */
  const waitingSince = useRef<number | null>(null);

  useEffect(() => {
    if (Object.is(value, settled)) {
      waitingSince.current = null;
      return;
    }
    if (waitingSince.current === null) waitingSince.current = performance.now();
    const waited = performance.now() - waitingSince.current;
    const id = window.setTimeout(
      () => {
        waitingSince.current = null;
        setSettled(value);
      },
      Math.max(0, Math.min(delay, maxWait - waited)),
    );
    return () => window.clearTimeout(id);
  }, [value, delay, maxWait, settled]);

  return settled;
}

/** The document's saved strokes, and the pen that can add or remove one. */
export type HighlightToolsProps = {
  marks: DocumentHighlight[];
  penDown: boolean;
  onStroke: (page: number, mark: StripHighlight) => void;
  /** A stroke was right-clicked: open its menu at the pointer. */
  onMenu: (page: number, mark: StripHighlight, x: number, y: number) => void;
};

/** The document's pins, and the tool that can place, move or edit one. */
export type AnnotationToolsProps = {
  /** The pins one page draws, including the one being dragged. */
  ofPage: (page: number) => readonly PageAnnotation[];
  toolArmed: boolean;
  onPlace: (page: number, point: { x: number; y: number }, clientX: number, clientY: number) => void;
  /** A pin was right-clicked, and where the press fell. */
  onMenu: (annotation: PageAnnotation, x: number, y: number) => void;
  foundId: number | null;
  movingId: number | null;
  onPress: (annotation: PageAnnotation, clientX: number, clientY: number) => void;
  /** The writing's own needs: document, references, and the two writes it makes. */
  content: AnnotationContentTools | null;
  /**
   * The writing being changed in place: which pin, and the four facts to draw it.
   *
   * It is one edit at a time and it stands *on* the page it belongs to, so the column
   * only has to pass it down: the page whose pin it names is the one that draws the
   * editor, and every other page is handed `null` by `PdfPageView`.
   */
  edit: AnnotationEditTools | null;
};

/** What the column shows when there is no document. */
export type EmptyColumnProps = {
  busy: boolean;
  onOpenPicker: () => void;
  onOpenRecent: (doc: RecentDoc) => void;
};

export type PagesColumnProps = {
  pdf: LoadedPdf | null;
  scrollerRef: RefObject<HTMLDivElement | null>;
  highlights: HighlightToolsProps;
  annotations: AnnotationToolsProps;
  empty: EmptyColumnProps;
  /** Clicks on a page's link annotations; stable for the life of the viewer. */
  linkActionsRef: { readonly current: PdfLinkActions };
};

const NO_HITS: Array<{ index: number; boxes: SearchBox[] }> = [];
/** Stands in for a page with no saved stroke, so the common case allocates nothing. */
const NO_MARKS: readonly StripHighlight[] = [];

export function PDFPages({
  pdf,
  scrollerRef,
  highlights,
  annotations,
  empty,
  linkActionsRef,
}: PagesColumnProps) {
  const zoom = useAppSelector(selectZoom);
  const layout = useAppSelector(selectPageLayout);
  const pdfDarkMode = useAppSelector(selectPdfDarkMode);
  const currentPage = useAppSelector(selectCurrentPage);
  const renderZoom = useDebouncedValue(zoom, RENDER_ZOOM_DEBOUNCE_MS, RENDER_ZOOM_MAX_WAIT_MS);
  const activeHit = useAppSelector(selectActiveHit);
  const searchHits = useAppSelector(selectSearchHits);

  /**
   * The hits of each page, with the index of the hit in the whole document.
   *
   * A page is told which of its boxes belong to the hit the reader is on, so the
   * map has to keep the document-wide index rather than a page-local one.
   */
  const hitsByPage = useMemo(() => {
    const map = new Map<number, Array<{ index: number; boxes: SearchBox[] }>>();
    searchHits.forEach((hit, index) => {
      const list = map.get(hit.pageIndex) ?? [];
      list.push({ index, boxes: hit.boxes });
      map.set(hit.pageIndex, list);
    });
    return map;
  }, [searchHits]);

  /* The marks, grouped by page once rather than filtered per page per render.
     `PdfPageView` is memoized, and a new array for a page that did not change is a
     new prop, which is the memo deciding to redraw it — so a zoom step used to
     rebuild every page in the document for a list of strokes none of them gained. */
  const marksByPage = useMemo(() => {
    const map = new Map<number, StripHighlight[]>();
    for (const mark of highlights.marks) {
      const list = map.get(mark.page) ?? [];
      list.push(mark);
      map.set(mark.page, list);
    }
    return map;
  }, [highlights.marks]);

  /* Pairing is a walk of the whole document: worth keeping while nothing about it
     has changed, since this component re-renders on every zoom tick. */
  const spreads = useMemo(() => (pdf ? pairPages(pdf.pages) : []), [pdf]);

  /* The pages painted before the scroll reaches them, counted from the page being
     read. Rebuilt when the reading page changes — that is, once per page crossed,
     which is the rate the window is meant to slide at — and not per scroll frame. */
  const lookahead = useMemo(
    () => pageLookahead(pdf?.pages.length ?? 0, currentPage, RENDER_AHEAD_PAGES),
    [pdf, currentPage],
  );

  /* What the render scheduler admits, and when: which page the far work counts its
     distance from, and when the page area last moved (far work stands down while the
     reader is moving it). Both are one line each — the policy itself lives in
     `renderScheduler`, which has no React in it. */
  useEffect(() => setReadingPage(currentPage), [currentPage]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !pdf) return;
    const onScroll = () => noteScroll();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [pdf, scrollerRef]);

  /* The wider window a page keeps its bitmap inside; past it, the page is given back
     to the document. Wider than the lookahead on purpose: the gap between the two is
     what makes a return over a spread or two free, while still bounding what a long
     document costs (see `retainPages`, which shortens it as the zoom grows — a bitmap
     is four times the size at 200%). */
  const retained = useMemo(
    () => pageLookahead(pdf?.pages.length ?? 0, currentPage, retainPages(renderZoom)),
    [pdf, currentPage, renderZoom],
  );

  return (
    <div className="scroller" ref={scrollerRef}>
      {pdf ? (
        <div
          className={[
            "pages",
            layout === "two" && "is-spread",
            pdfDarkMode && "is-dark",
          ]
            .filter(Boolean)
            .join(" ")}
          /* The column a zoom offsets when the scroller has nowhere to move it
             (`zoomPan`); the viewer writes `--pan-x` / `--pan-y` here. */
          data-pages=""
          style={{
            ["--zoom" as string]: String(zoom),
            ["--spread-gap" as string]: `${SPREAD_GAP_PX}px`,
          }}
        >
          {spreads.map((pair) => (
            <div className="page-spread" key={`${pdf.sourceName}-spread-${pair[0]!.index}`}>
              {pair.map((page) => (
                <PdfPageView
                  key={`${pdf.sourceName}-${page.index}`}
                  page={page}
                  renderZoom={renderZoom}
                  lookahead={!perf("no-lookahead") && withinLookahead(lookahead, page.index)}
                  retain={withinLookahead(retained, page.index)}
                  hits={hitsByPage.get(page.index) ?? NO_HITS}
                  activeHit={activeHit}
                  marks={marksByPage.get(page.index) ?? NO_MARKS}
                  annotations={annotations.ofPage(page.index)}
                  highlighting={highlights.penDown}
                  onStroke={highlights.onStroke}
                  onMarkContextMenu={highlights.onMenu}
                  annotating={annotations.toolArmed}
                  onAnnotationPoint={annotations.onPlace}
                  onAnnotationMenu={annotations.onMenu}
                  foundAnnotationId={annotations.foundId}
                  movingAnnotationId={annotations.movingId}
                  onAnnotationPress={annotations.onPress}
                  annotationContent={annotations.content}
                  annotationEdit={annotations.edit}
                  linkActionsRef={linkActionsRef}
                  viewportRef={scrollerRef}
                />
              ))}
            </div>
          ))}
        </div>
      ) : (
        <EmptyDocument
          busy={empty.busy}
          onOpenPicker={empty.onOpenPicker}
          onOpenRecent={empty.onOpenRecent}
        />
      )}
    </div>
  );
}
