/**
 * A document's pages, floating beside the pointer that asked for them.
 *
 * It is a small reader, not a picture: pages of it line the left edge the way the
 * Pages rail lines the viewer's, and the sheet beside them holds the document
 * itself — every page, stacked and scrolled, the way a document is read. The
 * scroll *is* the page turn: whichever page the top of the sheet is on is the page
 * marked in the column and counted in the bar, and the column's thumbnails and the
 * bar's arrows move that scroll rather than swapping a picture. One place says
 * which page is being read, and everything else agrees with it.
 *
 * That is why the box holds still — it is anchored on the thumbnail it was opened
 * from (`placePagePreview`), and only moves again if a page of another shape
 * changes its size.
 *
 * Portalled to `document.body` for the same reason a context menu is: the
 * document list scrolls and clips, and a preview left inside it would be cut off
 * at the column. Whether it is open at all is `DocumentsColumn`'s decision — it knows
 * which thumbnail the pointer is on, and gives this box a moment to be entered.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { getPreviewDocument, isCancelledRender, renderPreviewPage, type BandRender } from "../notesPreview";
import { pageAtScroll } from "../pageAtScroll";
import { clampPagePreview, placePagePreview } from "../placePagePreview";

/** CSS pixels across — double the width this preview had as a glance-only picture. */
const PREVIEW_WIDTH_PX = 440;

/**
 * Narrowest the sheet is squeezed to when a tall page has to fit a short window.
 * Below this the page stops being readable and the sheet is allowed to overrun.
 */
const MIN_SHEET_WIDTH_PX = 180;

/**
 * Room the card needs besides the sheet: the bar under it, its two borders, and
 * the gap it keeps to the window edge. Subtracted from the window height, this is
 * what a sheet may be tall — the box has to fit on screen, or the document inside
 * it could never be scrolled to its end.
 */
const CARD_CHROME_PX = 58;

/** Used when a page in the list cannot be measured yet — its CSS width. */
const PAGE_THUMB_WIDTH_PX = 62;

/**
 * How many pages either side of the one on screen the sheet keeps mounted.
 *
 * The stack is the document — a slot per page is what makes the scroll the page
 * turn — but a *page* is not cheap: each one is a component, a canvas and a
 * pdf.js render. A book of nine hundred pages mounted all of them the moment the
 * pointer rested on its thumbnail, which is the hitch the reader felt for a
 * preview they had not asked to read yet. The slots stay (they are how the sheet
 * is scrolled and measured); only the pages around the one on screen are drawn,
 * and the window moves with the turn, so what is mounted is what can be seen.
 */
const MOUNTED_PAGE_WINDOW = 2;

/**
 * Longest document whose page rail is built.
 *
 * The rail is the reader's Pages column shrunk: a screenful of stamps to jump
 * between. Past a few hundred pages it stops being a column to read and becomes a
 * scrollbar of nine hundred buttons — each with its own paint — so a card that
 * long keeps the sheet and the bar and drops the rail. The document is still
 * paged through by scrolling, by the arrows and by Home / End.
 */
const RAIL_MAX_PAGES = 150;

/** Letter's proportions, for the box before the document's first page has spoken. */
const LETTER_ASPECT = 1 / 1.294;

/** The sheet's box on screen: a page of a given shape, inside this window. */
type SheetSize = { width: number; height: number };

/**
 * How big to show a page of `aspect` (width ÷ height), starting at `anchorTop`.
 *
 * The width is the cap the preview has always had, unless that would make the
 * card run past the bottom of the window from the thumbnail it opens on: then
 * the page is shown smaller, because a sheet that leaves the screen cannot be
 * scrolled through.
 */
function sheetSize(aspect: number, anchorTop: number): SheetSize {
  const room = window.innerHeight - anchorTop - CARD_CHROME_PX;
  const available = Math.max(240, room);
  const wanted = Math.round(available * aspect);
  const width = Math.min(PREVIEW_WIDTH_PX, Math.max(MIN_SHEET_WIDTH_PX, wanted));
  return { width, height: Math.round(width / aspect) };
}

export type DocumentPagePreviewProps = {
  filePath: string;
  /** Where the card's top-left goes: just clear of the thumbnail's right edge, at its top. */
  x: number;
  y: number;
};

/*
 * It takes no callbacks about the pointer or the focus: whether it is still wanted
 * is `LibraryView`'s to decide, from where the pointer actually is — a leave event
 * fired by a repaint under a still pointer is not the reader leaving.
 */

export function DocumentPagePreview({ filePath, x, y }: DocumentPagePreviewProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  /** The sheet: the document's pages, stacked in the one scroll container. */
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [pageNumber, setPageNumber] = useState(1);
  const [failed, setFailed] = useState(false);
  /** The shape the document's pages are stacked at; letter until page one is read. */
  const [pageAspect, setPageAspect] = useState(LETTER_ASPECT);
  /** The sheet's box on screen; letter-shaped until page one has been measured. */
  const [sheet, setSheet] = useState<SheetSize>(() => sheetSize(LETTER_ASPECT, y));
  /**
   * How tall each page turned out to be, in CSS pixels.
   *
   * Only the pages around the one on screen are mounted (see `MOUNTED_PAGE_WINDOW`),
   * but every page keeps its slot — a page that leaves the window must leave its
   * height behind, or the stack would shrink above the reader and the scroll would
   * land somewhere else. The slot is what holds it.
   */
  const [pageHeights, setPageHeights] = useState<ReadonlyMap<number, number>>(
    () => new Map(),
  );
  const rememberPageHeight = useCallback((page: number, height: number) => {
    setPageHeights((current) =>
      current.get(page) === height ? current : new Map(current).set(page, height),
    );
  }, []);
  /**
   * The box, decided by the first page and then kept.
   *
   * A page of another shape is stacked at its own height inside this width instead
   * of resizing the card. A card that changed size under the pointer would slide
   * the bar out from under the very click that is turning the page, and the
   * preview would close as if the reader had moved away.
   */
  const boxRef = useRef<SheetSize | null>(null);
  /** Set once the pointer has come in: from then on the card does not move. */
  const anchoredRef = useRef(false);
  /** Where the card was last put, so a frozen one can be pushed back on screen. */
  const placedRef = useRef({ left: 0, top: 0 });
  /** The page slots in the sheet, in order — what the scroll is read against. */
  const slotsRef = useRef<HTMLElement[]>([]);
  /** The page the sheet is on, kept beside the state so the scroll handler and the
   *  arrows never disagree about it. */
  const currentRef = useRef(1);

  // Open the document once and measure its first page, which is what the box is
  // sized from: the card is as tall as a page, so a whole page fits the sheet at a
  // time and the reader scrolls between pages rather than inside one.
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    setPageNumber(1);
    currentRef.current = 1;
    setPageCount(0);
    setPdf(null);
    setPageHeights(new Map());
    boxRef.current = null;
    setSheet(sheetSize(LETTER_ASPECT, y));

    void (async () => {
      try {
        const loaded = await getPreviewDocument(filePath);
        if (cancelled) return;
        const first = await loaded.getPage(1);
        if (cancelled) return;
        const base = first.getViewport({ scale: 1 });
        const aspect = base.width / base.height;
        const box = sheetSize(aspect, y);
        boxRef.current = box;
        setPageAspect(aspect);
        setSheet(box);
        setPageCount(loaded.numPages);
        setPdf(loaded);
      } catch (cause) {
        if (!cancelled && !isCancelledRender(cause)) setFailed(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [filePath, y]);

  /** The page slots in the sheet, in order — what the scroll is read against. */
  // Read again whenever the stack's shape changes. A page that crosses the window's
  // edge is drawn by another element (a painter, or the card's own empty slot), so
  // React replaces that slot's element: a list captured once would keep nodes that
  // are no longer in the sheet, and their offsets are not the stack's offsets.
  useLayoutEffect(() => {
    const scroller = sheetRef.current;
    slotsRef.current = scroller
      ? Array.from(scroller.querySelectorAll<HTMLElement>("[data-preview-page]"))
      : [];
  }, [pdf, pageCount, pageNumber, pageHeights]);

  // A new document starts at its first page rather than where the last one was left.
  useLayoutEffect(() => {
    const scroller = sheetRef.current;
    if (scroller) scroller.scrollTop = 0;
  }, [pdf, pageCount]);

  /**
   * The page holding the top of the sheet, read from the scroll rather than kept
   * in state: scrolling is the page turn, so the position is the truth and the
   * column and the bar only report it.
   *
   * Read on the scroll event itself, not in a frame: a window that is not drawing
   * (hidden behind another app) still scrolls, and a mark that silently stopped
   * following would be wrong the moment the card came back. The rule itself —
   * which page a scroll position means — is `pageAtScroll`, where it is tested.
   */
  const readCurrentPage = useCallback(() => {
    const scroller = sheetRef.current;
    const slots = slotsRef.current;
    if (!scroller || slots.length === 0) return;

    const page = pageAtScroll(
      slots.length,
      (index) => slots[index]?.offsetTop ?? 0,
      { top: scroller.scrollTop, height: scroller.clientHeight, content: scroller.scrollHeight },
    );
    if (page !== currentRef.current) {
      currentRef.current = page;
      setPageNumber(page);
    }
  }, []);

  useEffect(() => {
    const scroller = sheetRef.current;
    if (!scroller) return;
    scroller.addEventListener("scroll", readCurrentPage, { passive: true });
    return () => scroller.removeEventListener("scroll", readCurrentPage);
  }, [readCurrentPage, pdf, pageCount]);

  // The box opens on the thumbnail and stays there. It is placed again when a
  // page of a different shape changes the sheet's height, because a box that grew
  // off the bottom of the window has to come back onto it.
  const place = useCallback(() => {
    const node = rootRef.current;
    if (!node) return;
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    const viewport = { width: window.innerWidth, height: window.innerHeight };

    // Once the pointer is inside, the position is the reader's: the card stays
    // where it was put and only comes back if a page of another shape made it too
    // big for that spot. Jumping it to the other side of the cursor would take the
    // bar out from under the click that is turning the page.
    if (anchoredRef.current) {
      const kept = clampPagePreview(
        placedRef.current.left,
        placedRef.current.top,
        width,
        height,
        viewport.width,
        viewport.height,
      );
      if (kept.left !== placedRef.current.left || kept.top !== placedRef.current.top) {
        placedRef.current = kept;
        node.style.left = `${kept.left}px`;
        node.style.top = `${kept.top}px`;
      }
      return;
    }

    const next = placePagePreview(x, y, width, height, viewport.width, viewport.height);
    placedRef.current = next;
    node.style.left = `${next.left}px`;
    node.style.top = `${next.top}px`;
  }, [x, y]);

  useLayoutEffect(() => {
    place();
  }, [place, sheet, pageCount]);

  // Closed while one of its buttons has the focus: hand the focus back rather than
  // letting it die with the element.
  useEffect(
    () => () => {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && rootRef.current?.contains(focused)) focused.blur();
    },
    [],
  );

  /**
   * Put a page at the top of the sheet.
   *
   * An instant scroll, not a smooth one: the page turn is one step, and a smooth
   * scroll would report every page it passed on the way — the column would flick
   * through the document and the count would spin to say the same thing twice.
   * The page is also marked here rather than waiting for the scroll event, so a
   * click answers at once.
   */
  const turnTo = (next: number) => {
    const total = Math.max(1, pageCount);
    const target = Math.min(Math.max(1, next), total);
    const scroller = sheetRef.current;
    const page = scroller?.querySelector<HTMLElement>(`[data-preview-page="${target}"]`);
    if (scroller && page) scroller.scrollTop = page.offsetTop;
    currentRef.current = target;
    setPageNumber(target);
  };

  // The arrows step, Home and End jump, and PageUp/PageDown take a screenful —
  // the way a long document is skimmed. They work whenever the focus is anywhere
  // in the box, which is where it lands after the first click on its bar.
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const steps: Record<string, number> = {
      ArrowUp: -1,
      ArrowLeft: -1,
      ArrowDown: 1,
      ArrowRight: 1,
      PageUp: -5,
      PageDown: 5,
    };
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      turnTo(event.key === "Home" ? 1 : pageCount);
      return;
    }
    const step = steps[event.key];
    if (step === undefined) return;
    event.preventDefault();
    turnTo(pageNumber + step);
  };

  return createPortal(
    <div
      ref={rootRef}
      className="notes-doc-preview"
      // Entering freezes the card where it is; from then on the reader owns its
      // position. Leaving is the caller's call — it watches the pointer's
      // coordinates, not the enter/leave pairs, which a repaint can fake.
      onMouseEnter={() => {
        anchoredRef.current = true;
      }}
      onKeyDown={onKeyDown}
    >
      {/* The body is exactly the sheet's height: that definite height is what lets
          the column beside it scroll, and what gives the sheet its own scroll
          instead of stretching the card to the document's length. */}
      <div className="notes-doc-preview-body" style={{ height: `${sheet.height}px` }}>
        {/* One page is not a document to flick through, and a book is not a column
            of stamps to scroll: the bar's arrows are the navigation in both cases
            (see `RAIL_MAX_PAGES`). */}
        {pdf && pageCount > 1 && pageCount <= RAIL_MAX_PAGES && (
          <PageLibrary pdf={pdf} pageCount={pageCount} pageNumber={pageNumber} onPick={turnTo} />
        )}

        {/* The document: every page, stacked in the sheet's own scroll. This is
            the one scrollable box in the card, and its position is the page the
            column marks (see `readCurrentPage`). */}
        <div
          ref={sheetRef}
          className="notes-doc-preview-sheet"
          style={{ width: `${sheet.width}px`, height: `${sheet.height}px` }}
          role="group"
          // A scrollable box is reachable by keyboard: focused here, the arrows step
          // the pages through the card's own handler (see `onKeyDown`) and the rest
          // of the keys scroll the sheet the way they would anywhere.
          tabIndex={0}
          aria-label={pageCount > 0 ? `Document, ${pageCount} pages` : "Document"}
        >
          {pdf &&
            Array.from({ length: pageCount }, (_, index) => {
              const page = index + 1;
              if (Math.abs(page - pageNumber) <= MOUNTED_PAGE_WINDOW) {
                return (
                  <SheetPage
                    key={page}
                    pdf={pdf}
                    pageNumber={page}
                    aspect={pageAspect}
                    onMeasured={rememberPageHeight}
                  />
                );
              }
              // Out of the window: the page's own box, with nothing drawn in it. It
              // is the same paper a page wears before its paint arrives, so the stack
              // reads as the document either way.
              const height = pageHeights.get(page);
              return (
                <div
                  key={page}
                  className="notes-doc-preview-page-sheet is-pending"
                  data-preview-page={page}
                  aria-hidden
                  style={
                    height === undefined
                      ? { aspectRatio: String(pageAspect) }
                      : { height: `${height}px` }
                  }
                />
              );
            })}
          {!pdf && !failed && <span className="spinner notes-doc-preview-spinner" />}
          {failed && <span className="notes-doc-preview-fallback">No preview</span>}
        </div>
      </div>

      {!failed && (
        <div className="notes-doc-preview-bar" role="group" aria-label="Preview pages">
          {/* `aria-disabled` rather than `disabled`: a disabled button drops the
              focus it had, so stepping back to page one would take the keyboard
              path away for the rest of the box's life. The press is harmless —
              `turnTo` holds the page inside the document. */}
          <button
            type="button"
            className="notes-doc-preview-step"
            aria-label="Previous page"
            aria-disabled={pageNumber <= 1}
            onClick={() => turnTo(pageNumber - 1)}
          >
            <ChevronLeft size={16} aria-hidden />
          </button>
          <span className="notes-doc-preview-count">
            {pageCount > 0 ? `${pageNumber} / ${pageCount}` : "…"}
          </span>
          <button
            type="button"
            className="notes-doc-preview-step"
            aria-label="Next page"
            aria-disabled={pageCount === 0 || pageNumber >= pageCount}
            onClick={() => turnTo(pageNumber + 1)}
          >
            <ChevronRight size={16} aria-hidden />
          </button>
        </div>
      )}
    </div>,
    document.body,
  );
}

/**
 * One page of the document, in the sheet's stack.
 *
 * At the sheet's full width, with its own height from its own shape: the stack is
 * the document, so a landscape page is a short slice of it and a tall one takes
 * more than the sheet shows.
 *
 * Mounted only while it is one of the pages around the one on screen (see
 * `MOUNTED_PAGE_WINDOW`), which is what makes it painted while it is here and
 * unpainted once it is not: a full-width page at 2× is a few megabytes of bitmap,
 * and a book scrolled from cover to cover would otherwise keep all of them. Its
 * height is handed to the card (`onMeasured`), so the slot it leaves behind is the
 * height it was — the stack does not reflow and scrolling back up finds paper in
 * the right place while the paint catches up.
 */
function SheetPage({
  pdf,
  pageNumber,
  aspect,
  onMeasured,
}: {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  /** The document's page shape, for the box before this page has been painted. */
  aspect: number;
  /** The height this page turned out to be, kept for the slot it leaves behind. */
  onMeasured: (page: number, height: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState<"pending" | "ready" | "failed">("pending");
  /** This page's height on screen, in CSS pixels, once it has been painted once. */
  const [pageHeight, setPageHeight] = useState<number | null>(null);

  // Another document's pages are another shape and another set of bitmaps.
  useEffect(() => {
    setPageHeight(null);
    setStatus("pending");
  }, [pdf]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const slot = canvas?.parentElement;
    if (!canvas || !slot) return;

    let stopped = false;
    let render: BandRender | null = null;

    const draw = async () => {
      try {
        // The page's own shape sets the slot's height, so a page of another shape is
        // as tall as it is rather than as tall as the document's first page.
        const page = await pdf.getPage(pageNumber);
        if (stopped) return;
        const base = page.getViewport({ scale: 1 });
        // Painted at the width the stack gives it, so the page is sharp on a retina
        // screen without a second copy of that number here.
        const width = Math.max(1, Math.round(slot.clientWidth || PREVIEW_WIDTH_PX));
        const height = Math.round(width / (base.width / base.height));
        setPageHeight(height);
        onMeasured(pageNumber, height);

        const next = renderPreviewPage(canvas, pdf, pageNumber, width);
        render = next;
        next.promise.catch(() => undefined);
        await next.promise;
        if (stopped) return;
        setStatus("ready");
      } catch (cause) {
        if (!stopped && !isCancelledRender(cause)) setStatus("failed");
      }
    };

    void draw();

    // Unmounted is released: the element and its bitmap go with it, and the card
    // keeps the height (see `pageHeights`).
    return () => {
      stopped = true;
      render?.cancel();
    };
  }, [onMeasured, pdf, pageNumber]);

  return (
    <div
      className={`notes-doc-preview-page-sheet is-${status}`}
      data-preview-page={pageNumber}
      // Before the first paint the height comes from the document's own shape, so
      // the stack does not grow under the reader as pages arrive.
      style={pageHeight === null ? { aspectRatio: String(aspect) } : { height: `${pageHeight}px` }}
      aria-hidden
    >
      <canvas ref={canvasRef} />
      {status === "failed" && <span className="notes-doc-preview-page-fallback">No preview</span>}
    </div>
  );
}

/**
 * The document's pages, in a column down the left edge.
 *
 * The reader's own Pages rail, shrunk: one small render per page, the page that is
 * at the top of the sheet picked out, and the column scrolling on its own so a
 * hundred pages stay a column instead of a wall. It is where a page is *chosen*;
 * the sheet beside it is where the document is read.
 */
function PageLibrary({
  pdf,
  pageCount,
  pageNumber,
  onPick,
}: {
  pdf: PDFDocumentProxy;
  pageCount: number;
  pageNumber: number;
  onPick: (page: number) => void;
}) {
  const railRef = useRef<HTMLDivElement | null>(null);

  // Scrolling the sheet moves the mark, and a mark that scrolled out of the column
  // has to come back: this follows the page instead of only the bar's arrows. Done
  // by hand rather than `scrollIntoView`, which would also offer to scroll the
  // window behind the floating card.
  useLayoutEffect(() => {
    const rail = railRef.current;
    const current = rail?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!rail || !current) return;
    const railBox = rail.getBoundingClientRect();
    const pageBox = current.getBoundingClientRect();
    if (pageBox.top < railBox.top) rail.scrollTop += pageBox.top - railBox.top - 6;
    else if (pageBox.bottom > railBox.bottom) rail.scrollTop += pageBox.bottom - railBox.bottom + 6;
  }, [pageNumber]);

  return (
    <div className="notes-doc-preview-library" ref={railRef} role="group" aria-label="Pages">
      {Array.from({ length: pageCount }, (_, index) => index + 1).map((page) => (
        <button
          key={page}
          type="button"
          // The bar is the box's keyboard path; a hundred tab stops down the side
          // of a hover preview would be a maze for anyone who got there.
          tabIndex={-1}
          className="notes-doc-preview-page"
          aria-current={page === pageNumber}
          aria-label={`Page ${page}`}
          onClick={() => onPick(page)}
        >
          <PagePreview pdf={pdf} pageNumber={page} />
        </button>
      ))}
    </div>
  );
}

/**
 * One page in the library, painted when it comes near the visible part of the
 * column — a hundred-page document must not read a hundred pages to show a screen
 * of them.
 */
function PagePreview({ pdf, pageNumber }: { pdf: PDFDocumentProxy; pageNumber: number }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState<"pending" | "ready" | "failed">("pending");

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let cancelled = false;
    let render: BandRender | null = null;

    const draw = async () => {
      // The page is painted at the width the column gives it, so it is sharp on a
      // retina screen without a second copy of that number here.
      const width = Math.max(1, Math.round(canvas.parentElement?.clientWidth || PAGE_THUMB_WIDTH_PX));
      try {
        const next = renderPreviewPage(canvas, pdf, pageNumber, width);
        render = next;
        next.promise.catch(() => undefined);
        await next.promise;
        if (!cancelled) setStatus("ready");
      } catch (cause) {
        if (!cancelled && !isCancelledRender(cause)) setStatus("failed");
      }
    };

    // The column is a scroll container, so a page scrolled out of it is clipped
    // and stops intersecting: this paints what is near, and the rest when it is
    // reached. The box is watched, not the canvas, which is hidden until painted.
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        void draw();
      },
      { rootMargin: "240px" },
    );
    observer.observe(canvas.parentElement ?? canvas);

    return () => {
      cancelled = true;
      observer.disconnect();
      render?.cancel();
    };
  }, [pdf, pageNumber]);

  return (
    <span className={`notes-doc-preview-page-shot is-${status}`} aria-hidden>
      <canvas ref={canvasRef} />
    </span>
  );
}
