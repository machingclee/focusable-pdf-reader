/**
 * Strip thumbnails for the Dashboard tab, rendered from the PDF itself.
 *
 * A saved strip is a page number plus a band of that page in PDF points, so the
 * notes list does not need a stored picture: it can render the page small and
 * show only the band. That keeps the database free of duplicated pixels, keeps
 * the thumbnail as sharp as the document, and means a strip saved at 400 % zoom
 * looks exactly like one saved at 100 %.
 *
 * Two consequences worth naming:
 *
 *  - the file has to be reachable. A moved or deleted PDF simply has no
 *    thumbnail; the row falls back to its text excerpt (the component handles
 *    that, this module just rejects).
 *  - reading a book-sized PDF costs ~100-200 ms, so documents are cached across
 *    rows and tab switches (LRU, disposed on eviction), and paints are run two at
 *    a time through one queue (`takePaintSlot`). Who asks, and when, is the
 *    list's decision: a card asks as soon as it is mounted, and the row the
 *    reader has scrolled to asks again `urgent` so it is not left behind the
 *    cards above it.
 *
 * The crop keeps the page's **full width** and only the strip's height: a narrow
 * column crop is unreadable at thumbnail size, while the full-width band still
 * reads as the shape of the page at that place.
 */
import { readFile } from "@tauri-apps/plugin-fs";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { openPdfDocument } from "./pdf";
import { stripBandLayout } from "./stripBand";

/**
 * Open documents kept in memory.
 *
 * Three covered a hovered row and the strips beside it. The Documents rail now
 * paints every row's first page, so the ceiling has to cover a screenful of them
 * or scrolling back up would re-read each PDF it passed; it stays a ceiling,
 * because what each open document holds is a whole file.
 */
const MAX_CACHED_DOCUMENTS = 10;

/**
 * How long an open document is safe from eviction, however many are open.
 *
 * A caller that asked for a document a moment ago is the one likely to be
 * painting it right now, and `destroy()` under a render in progress turns a live
 * row into "no preview". Such entries are skipped, and the map is allowed to sit
 * above the ceiling until the next open finds something it may free.
 */
const EVICT_GRACE_MS = 4000;

type CacheEntry = {
  promise: Promise<PDFDocumentProxy>;
  usedAt: number;
};

const documents = new Map<string, CacheEntry>();

async function openDocument(path: string): Promise<PDFDocumentProxy> {
  const bytes = await readFile(path);
  return openPdfDocument(bytes);
}

/**
 * Cached document for `path`, opened on first use.
 *
 * Failures are not cached: a file that is temporarily unreadable should be
 * retried the next time a row asks for it, not remembered as broken.
 */
export function getPreviewDocument(path: string): Promise<PDFDocumentProxy> {
  const hit = documents.get(path);
  if (hit) {
    hit.usedAt = Date.now();
    return hit.promise;
  }

  const entry: CacheEntry = { promise: openDocument(path), usedAt: Date.now() };
  entry.promise.catch(() => {
    if (documents.get(path) === entry) documents.delete(path);
  });
  documents.set(path, entry);

  if (documents.size > MAX_CACHED_DOCUMENTS) {
    const now = Date.now();
    let oldestPath: string | null = null;
    let oldestAt = Infinity;
    for (const [candidate, candidateEntry] of documents) {
      if (candidate === path) continue;
      // Whoever asked for this one is still holding it (see `EVICT_GRACE_MS`).
      if (now - candidateEntry.usedAt < EVICT_GRACE_MS) continue;
      if (candidateEntry.usedAt < oldestAt) {
        oldestAt = candidateEntry.usedAt;
        oldestPath = candidate;
      }
    }
    if (oldestPath !== null) {
      const evicted = documents.get(oldestPath);
      documents.delete(oldestPath);
      // `destroy` frees the worker-side document and its parsed page tree.
      void evicted?.promise
        // `destroy()` lives on the loading task in pdfjs-dist 6; the document
        // proxy only allows `cleanup()`, which would leave the worker-side copy
        // of a whole PDF alive.
        .then((document) => document.loadingTask.destroy())
        .catch(() => undefined);
    }
  }

  return entry.promise;
}

export type BandRender = {
  /** Resolves when the band is painted, or rejects if the render was cancelled. */
  promise: Promise<void>;
  cancel: () => void;
  /**
   * Whether pdf.js has begun this paint.
   *
   * A paint still waiting for a slot can be given up and asked for again — at the
   * front of the queue — without throwing away any work, which is what a card the
   * reader has scrolled to does (`StripThumbnail`'s `urgent`). A paint that has
   * begun must be left to finish instead.
   */
  hasStarted: () => boolean;
};

/**
 * pdf.js allows one live `render` per page object. Strip thumbnails and the
 * document hover preview share one cached document, so a page-1 strip and the
 * first-page popover would otherwise start two renders of the same page.
 */
const pageRenderChain = new WeakMap<object, Promise<void>>();

function enqueuePageRender(page: object, work: () => Promise<void>): Promise<void> {
  const previous = pageRenderChain.get(page) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(work);
  pageRenderChain.set(page, run.then(() => undefined, () => undefined));
  return run;
}

/**
 * How many paints may be inside pdf.js at once.
 *
 * A frame's worth of cards asks for its picture at the same moment — a folder
 * opened on a list of a hundred notes, or a scroll that brings six rows into view
 * together — and pdf.js paints on the main thread. Every paint in flight is work
 * the scroll has to wait behind, so a screenful of them turns a flick into a
 * stutter, and each one also holds a canvas of its own. Two keeps the machine busy
 * without taking the frame away from the reader.
 *
 * They wait in the order they asked, and the list asks top to bottom, so the queue
 * reads like the page. One exception is worth the bookkeeping: a paint may ask as
 * `urgent`, which means the reader is looking at that row *now*. It goes to the
 * front of the queue instead of behind the cards above it, because the list may
 * have asked for a hundred pictures in one go (every card paints as it is mounted,
 * so scrolling finds the picture already there) and the row someone has just
 * scrolled to is the one card whose blank box they can actually see.
 */
const MAX_CONCURRENT_PAINTS = 2;

/** Paints inside pdf.js now, and the ones waiting for their turn. */
let activePaints = 0;
/**
 * The queue, oldest ask first — except that an `urgent` ask is put in front of the
 * ordinary ones. Urgent asks keep their own order among themselves, so two rows
 * scrolled over in one gesture still paint in the order they were read.
 */
const waitingForPaint: Array<{ wake: () => void; urgent: boolean }> = [];

function takePaintSlot(urgent = false): Promise<void> {
  if (activePaints < MAX_CONCURRENT_PAINTS) {
    activePaints += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const waiter = { wake: resolve, urgent };
    if (!urgent) {
      waitingForPaint.push(waiter);
      return;
    }
    // Just past the urgent ones already waiting, not in front of them.
    const firstOrdinary = waitingForPaint.findIndex((queued) => !queued.urgent);
    if (firstOrdinary === -1) waitingForPaint.push(waiter);
    else waitingForPaint.splice(firstOrdinary, 0, waiter);
  });
}

function givePaintSlot(): void {
  const next = waitingForPaint.shift();
  // Handed over rather than freed, so the queue keeps its place in line.
  if (next) {
    next.wake();
    return;
  }
  activePaints -= 1;
}

/**
 * The rejection a torn-down paint uses: the name pdf.js gives its own cancelled
 * renders, so callers can tell "stopped" apart from "broken" with one check.
 */
function cancelledRender(): Error {
  return Object.assign(new Error("cancelled"), { name: "RenderingCancelledException" });
}

/**
 * The same check from the outside: a paint that was stopped — the row unmounted,
 * scrolled away, the preview closed — is not a failure and must not leave a
 * "no preview" mark behind it.
 */
export function isCancelledRender(cause: unknown): boolean {
  return Boolean(cause && typeof cause === "object" && "name" in cause && cause.name === "RenderingCancelledException");
}

/**
 * Paint `strip`'s band into `canvas` at `targetWidthPx` wide.
 *
 * The render is offset so the band lands at the canvas origin; pdf.js clips the
 * rest of the page away, so the canvas — not the page — is what the browser
 * keeps in memory.
 *
 * The canvas does not have to be in the document: the HTML export paints into a
 * canvas it never attaches, only to read its pixels back. What stops a paint is
 * `cancel`, not where the canvas lives — a row scrolled away cancels, and the
 * queued work then never starts.
 *
 * `options.urgent` puts the paint in front of the ordinary ones waiting for a slot:
 * the list sets it for a row the reader is looking at (see `MAX_CONCURRENT_PAINTS`).
 */
export function renderStripBand(
  canvas: HTMLCanvasElement,
  document: PDFDocumentProxy,
  band: { page_number: number; top: number; height: number; page_width: number },
  targetWidthPx: number,
  options: { urgent?: boolean } = {},
): BandRender {
  let task: { cancel: () => void } | null = null;
  let stopped = false;
  /** pdf.js has the paint: from here on it is work to finish, not to re-queue. */
  let started = false;

  const promise = (async () => {
    const page = await document.getPage(band.page_number);
    if (stopped) throw cancelledRender();
    const base = page.getViewport({ scale: 1 });
    const pageWidth = band.page_width > 0 ? band.page_width : base.width;
    const layout = stripBandLayout(pageWidth, { top: band.top, height: band.height }, targetWidthPx);

    canvas.width = layout.width;
    canvas.height = layout.height;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("A 2D canvas context is required for a strip thumbnail.");

    // PDF pages are paper: paint white first, otherwise the transparent canvas
    // shows the app's dark surface through the glyph gaps. The shift that brings
    // the band to the canvas origin is undone afterwards: a highlight painted
    // onto this same canvas has to land in canvas pixels, not in the shifted
    // page space pdf.js just used.
    context.save();
    try {
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, layout.width, layout.height);
      context.translate(0, layout.translateY);

      const viewport = page.getViewport({ scale: layout.scale });
      await enqueuePageRender(page, async () => {
        if (stopped) return;
        // A paint that is already cancelled never takes a slot, so a row that
        // scrolled away does not hold the row behind it back.
        await takePaintSlot(options.urgent === true);
        try {
          if (stopped) return;
          started = true;
          const renderTask = page.render({ canvasContext: context, canvas, viewport });
          task = renderTask;
          await renderTask.promise;
        } finally {
          givePaintSlot();
        }
      });
    } finally {
      context.restore();
    }
  })();

  return {
    promise,
    // Also marks the queued work stopped: `task` is null until that work starts,
    // so cancelling a render that has not begun would otherwise be a no-op.
    cancel: () => {
      stopped = true;
      task?.cancel();
    },
    hasStarted: () => started,
  };
}

/**
 * Paint one whole page into `canvas`, `targetWidthPx` wide.
 *
 * The height follows the page, so a landscape sheet stays short and a letter
 * page stays tall. Device pixels stop at 2×: a hover preview is glanced at,
 * and a 3× buffer of a full page is a lot of bitmap for that.
 */
export function renderPreviewPage(
  canvas: HTMLCanvasElement,
  document: PDFDocumentProxy,
  pageNumber: number,
  targetWidthPx: number,
): BandRender {
  let cancelled = false;
  let task: { cancel: () => void } | null = null;
  let started = false;

  const promise = (async () => {
    const page = await document.getPage(pageNumber);
    if (cancelled) throw cancelledRender();

    const base = page.getViewport({ scale: 1 });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const viewport = page.getViewport({ scale: (targetWidthPx / base.width) * dpr });
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("A 2D canvas context is required for a page preview.");

    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);

    await enqueuePageRender(page, async () => {
      // A canvas may be detached and still wanted (the HTML export reads pixels
      // back from one); only `cancel` means the paint is no longer wanted.
      if (cancelled) return;
      // Urgent, because a whole page preview is always asked for by a reader — a
      // row of the documents rail, a hovered page — where a strip card may be
      // painting itself off-screen in advance. The one on screen goes first.
      await takePaintSlot(true);
      try {
        if (cancelled) return;
        started = true;
        const renderTask = page.render({ canvasContext: context, canvas, viewport });
        task = renderTask;
        await renderTask.promise;
      } finally {
        givePaintSlot();
      }
    });
  })();

  return {
    promise,
    cancel: () => {
      cancelled = true;
      task?.cancel();
    },
    hasStarted: () => started,
  };
}
