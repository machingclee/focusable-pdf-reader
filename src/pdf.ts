import { AnnotationLayer, AnnotationType, GlobalWorkerOptions, getDocument, TextLayer } from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { isOpenablePdfUrl, spanIsLinkText } from "./pdfLinks";
import { acquire, type RenderToken } from "./renderScheduler";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

/** WKWebView's `for await (... of readableStream)` calls `.values()`, which JSC lacks. */
function installReadableStreamAsyncIteratorPolyfill() {
  const proto = ReadableStream.prototype as ReadableStream<unknown> & {
    values?: () => AsyncIterableIterator<unknown>;
    [Symbol.asyncIterator]?: () => AsyncIterableIterator<unknown>;
  };
  if (typeof proto.values === "function" && typeof proto[Symbol.asyncIterator] === "function") {
    return;
  }

  const values = function values(this: ReadableStream<unknown>) {
    const reader = this.getReader();
    const iterator = {
      next: () => reader.read() as Promise<IteratorResult<unknown>>,
      return: async () => {
        try {
          await reader.cancel();
        } catch {
          // already closed
        }
        try {
          reader.releaseLock();
        } catch {
          // already released
        }
        return { done: true as const, value: undefined };
      },
      [Symbol.asyncIterator]() {
        return this;
      },
    };
    return iterator as AsyncIterableIterator<unknown>;
  };

  proto.values = values;
  proto[Symbol.asyncIterator] ??= values;
}

installReadableStreamAsyncIteratorPolyfill();

function pdfAssetUrl(kind: "cmaps" | "standard_fonts"): string {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return `${origin}/pdfjs/${kind}/`;
}

const pageLocks = new WeakMap<PDFPageProxy, Promise<void>>();

function isCancelledRender(cause: unknown): boolean {
  const name = cause && typeof cause === "object" && "name" in cause ? String(cause.name) : "";
  return name === "RenderingCancelledException";
}

export type SearchBox = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type TextRun = {
  start: number;
  end: number;
  left: number;
  top: number;
  width: number;
  height: number;
};

export type PageTextIndex = {
  pageIndex: number;
  fullText: string;
  runs: TextRun[];
};

type PageTextContent = Awaited<ReturnType<PDFPageProxy["getTextContent"]>>;

export type LoadedPage = {
  index: number;
  pdfPage: PDFPageProxy;
  width: number;
  height: number;
  text: PageTextIndex;
  textContent: PageTextContent;
};

export type LoadedPdf = {
  sourceName: string;
  document: PDFDocumentProxy;
  pages: LoadedPage[];
};

/**
 * Open a PDF without touching its pages.
 *
 * The notes list only needs one band from one page, so it must not pay for the
 * text extraction `loadPdfFromBytes` does for the viewer; sharing the call here
 * keeps the worker, CMaps and standard-font URLs identical between the two.
 */
export async function openPdfDocument(data: Uint8Array): Promise<PDFDocumentProxy> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return getDocument({
    data: copy,
    useSystemFonts: true,
    cMapUrl: pdfAssetUrl("cmaps"),
    cMapPacked: true,
    standardFontDataUrl: pdfAssetUrl("standard_fonts"),
  }).promise;
}

export async function loadPdfFromBytes(
  data: Uint8Array,
  sourceName: string,
): Promise<LoadedPdf> {
  const document = await openPdfDocument(data);

  const pages: LoadedPage[] = [];
  for (let index = 1; index <= document.numPages; index += 1) {
    const pdfPage = await document.getPage(index);
    patchGetTextContent(pdfPage);
    const viewport = pdfPage.getViewport({ scale: 1 });
    const textContent = await readPageTextContent(pdfPage);
    pages.push({
      index,
      pdfPage,
      width: viewport.width,
      height: viewport.height,
      textContent,
      text: extractPageText(textContent, index, viewport.width, viewport.height, pdfPage),
    });
  }

  return { sourceName, document, pages };
}

let getTextContentPatched = false;

function patchGetTextContent(page: PDFPageProxy) {
  if (getTextContentPatched) return;
  const proto = Object.getPrototypeOf(page) as PDFPageProxy & { getTextContent: PDFPageProxy["getTextContent"] };
  proto.getTextContent = function patchedGetTextContent(params = {}) {
    return consumeTextContentStream(this.streamTextContent(params));
  };
  getTextContentPatched = true;
}

async function consumeTextContentStream(stream: ReadableStream): Promise<PageTextContent> {
  const textContent: PageTextContent = {
    items: [],
    styles: Object.create(null),
    lang: null,
  };
  const reader = stream.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      textContent.lang ??= value.lang ?? null;
      Object.assign(textContent.styles, value.styles);
      textContent.items.push(...value.items);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // already released
    }
  }
  return textContent;
}

async function readPageTextContent(pdfPage: PDFPageProxy): Promise<PageTextContent> {
  try {
    return await consumeTextContentStream(
      pdfPage.streamTextContent({
        includeMarkedContent: true,
        disableNormalization: true,
      }),
    );
  } catch (cause) {
    console.error("Failed to read page text content", cause);
    return { items: [], styles: Object.create(null), lang: null };
  }
}

function isTextItem(item: unknown): item is {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
} {
  return Boolean(item && typeof item === "object" && "str" in item && "transform" in item);
}

function multiply(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function extractPageText(
  content: Awaited<ReturnType<PDFPageProxy["getTextContent"]>>,
  pageIndex: number,
  fallbackWidth: number,
  fallbackHeight: number,
  pdfPage: PDFPageProxy,
): PageTextIndex {
  try {
    const viewport = pdfPage.getViewport({ scale: 1 });
    let fullText = "";
    const runs: TextRun[] = [];

    for (const item of content.items) {
      if (!isTextItem(item)) continue;
      const str = item.str;
      if (!str) {
        if (item.hasEOL) fullText += "\n";
        continue;
      }

      const start = fullText.length;
      fullText += str;
      try {
        const tx = multiply(viewport.transform, item.transform);
        const fontHeight = Math.hypot(tx[2] ?? 0, tx[3] ?? 0) || item.height || 10;
        const width = item.width || fontHeight * Math.max(1, str.length * 0.5);
        runs.push({
          start,
          end: start + str.length,
          left: clampBox(tx[4] ?? 0, fallbackWidth),
          top: clampBox((tx[5] ?? 0) - fontHeight, fallbackHeight),
          width: Math.max(4, width),
          height: Math.max(10, fontHeight * 1.2),
        });
      } catch {
        // Keep the searchable text even if this glyph has no usable box.
      }
      if (item.hasEOL) fullText += "\n";
    }

    return { pageIndex, fullText, runs };
  } catch (cause) {
    console.error(`Failed to extract text for page ${pageIndex}`, cause);
    return { pageIndex, fullText: "", runs: [] };
  }
}

function clampBox(value: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(0, value), Math.max(0, max));
}

export function fileNameFromPath(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/**
 * pdf.js allows only one live render per page; queue and cancel safely.
 *
 * `priority` decides when the render may start, and it is asked every time the queue is
 * re-sorted — a page in the band around the window passes a negative number and runs at
 * once, a page a few further off passes its distance and waits for the scroll to go
 * quiet. See `renderScheduler`.
 */
export function renderPageToCanvas(
  pdfPage: PDFPageProxy,
  canvas: HTMLCanvasElement,
  scale: number,
  priority: () => number = () => 0,
): { cancel: () => void } {
  const token: RenderToken = { cancelled: false };
  let task: RenderTask | null = null;
  /** The off-screen buffer, when the page had a bitmap worth protecting. */
  let scratch: HTMLCanvasElement | null = null;
  let releaseJob: (() => void) | null = null;

  const previous = pageLocks.get(pdfPage) ?? Promise.resolve();
  let releaseLock = () => {};
  const currentLock = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  pageLocks.set(pdfPage, currentLock);

  void previous
    .catch(() => undefined)
    .then(async () => {
      if (token.cancelled || !canvas.isConnected) return;

      const dpr = window.devicePixelRatio || 1;
      const viewport = pdfPage.getViewport({ scale: scale * dpr });
      const width = Math.max(1, Math.floor(viewport.width));
      const height = Math.max(1, Math.floor(viewport.height));

      /* Permission before an allocation: a render that is going to wait must not be
         holding a page-sized canvas while it does. The token can be flipped while this
         waits, so it is asked again on the way out. */
      releaseJob = await acquire("canvas", priority, token);
      if (token.cancelled || !canvas.isConnected) return;

      /* Two kinds of paint, told apart by whether the page already holds a bitmap.
         `data-painted` is written below and the release path zeroes the canvas, so a
         released page counts as fresh again — the marker never has to be cleared. */

      /* A page with no bitmap has nothing to protect: it is paper now, and a paint that
         lands in it can only ever be an improvement. So the cheap path draws straight
         into the visible canvas — no second buffer, and no copy of a whole page bitmap —
         and hides it until the first slice of the render has filled the sheet, because
         assigning `canvas.width` empties the canvas and `alpha: false` makes an empty
         surface black. The hide is one frame of paper, which is what was there anyway.
         This halves the allocation per page during a scroll: the pages the reader is
         moving into are all fresh ones. */
      if (canvas.width <= 1 || canvas.dataset.painted !== "1") {
        canvas.width = width;
        canvas.height = height;
        canvas.dataset.painting = "";
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) return;
        try {
          task = pdfPage.render({ canvasContext: context, canvas, viewport });
          await task.promise;
          if (token.cancelled) return;
          canvas.dataset.painted = "1";
        } finally {
          delete canvas.dataset.painting;
        }
        return;
      }

      /* A repaint — a settled zoom, or a page handed back and wanted again — must not
         show the reader a half-drawn sheet, and pdf.js has no way to swap a bitmap in.
         So this paints into a canvas of its own and hands the finished bitmap over in
         one step: assigning `canvas.width` clears the visible canvas, so rendering in
         place would empty the page for as long as pdf.js takes, and with `alpha: false`
         the empty surface is black — every zoom step used to flash the pages black.
         `renderZoom` is debounced, so this costs one buffer per settled zoom.

         The buffer is given back in `finally`, on every path including cancellation:
         a full page bitmap is ~5 MB at 100% on a retina screen, and left to the garbage
         collector it is still resident the next time the reader scrolls. */
      scratch = document.createElement("canvas");
      scratch.width = width;
      scratch.height = height;
      const context = scratch.getContext("2d", { alpha: false });
      if (!context) return;

      task = pdfPage.render({
        canvasContext: context,
        canvas: scratch,
        viewport,
      });
      await task.promise;
      if (token.cancelled || !canvas.isConnected) return;

      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d", { alpha: false })?.drawImage(scratch, 0, 0);
      canvas.dataset.painted = "1";
    })
    .catch((cause: unknown) => {
      if (!isCancelledRender(cause)) {
        console.error(cause);
      }
    })
    .finally(() => {
      if (scratch) {
        // A canvas gives its memory back when it is resized, and only then.
        scratch.width = 0;
        scratch.height = 0;
        scratch = null;
      }
      releaseJob?.();
      releaseLock();
    });

  return {
    cancel: () => {
      token.cancelled = true;
      task?.cancel();
    },
  };
}

const textLayerEnds = new Map<HTMLElement, HTMLElement>();
let textSelectionAbort: AbortController | null = null;

function resetTextLayerSelection(end: HTMLElement, layer: HTMLElement) {
  if (end.parentNode !== layer) layer.append(end);
  end.style.width = "";
  end.style.height = "";
  layer.classList.remove("selecting");
}

function ensureTextSelectionListener() {
  if (textSelectionAbort) return;
  textSelectionAbort = new AbortController();
  const { signal } = textSelectionAbort;

  const resetAll = () => {
    textLayerEnds.forEach(resetTextLayerSelection);
  };
  document.addEventListener("pointerup", resetAll, { signal });
  window.addEventListener("blur", resetAll, { signal });
  document.addEventListener("selectionchange", () => {
    const selection = document.getSelection();
    if (!selection || selection.rangeCount === 0) {
      resetAll();
      return;
    }
    const active = new Set<HTMLElement>();
    for (let index = 0; index < selection.rangeCount; index += 1) {
      const range = selection.getRangeAt(index);
      for (const layer of textLayerEnds.keys()) {
        if (range.intersectsNode(layer)) active.add(layer);
      }
    }
    for (const [layer, end] of textLayerEnds) {
      if (active.has(layer)) layer.classList.add("selecting");
      else resetTextLayerSelection(end, layer);
    }
  }, { signal });
}

function bindTextLayerSelection(container: HTMLElement): () => void {
  const end = document.createElement("div");
  end.className = "endOfContent";
  container.append(end);
  const onMouseDown = () => container.classList.add("selecting");
  container.addEventListener("mousedown", onMouseDown);
  textLayerEnds.set(container, end);
  ensureTextSelectionListener();
  return () => {
    container.removeEventListener("mousedown", onMouseDown);
    textLayerEnds.delete(container);
    end.remove();
    container.classList.remove("selecting");
  };
}

export function renderPageTextLayer(
  pdfPage: PDFPageProxy,
  container: HTMLElement,
  textContent: PageTextContent,
  priority: () => number = () => 0,
): { cancel: () => void } {
  const token: RenderToken = { cancelled: false };
  let layer: TextLayer | null = null;
  let unbind: (() => void) | undefined;
  let releaseJob: (() => void) | null = null;

  void (async () => {
    if (token.cancelled || !container.isConnected) return;
    /* A text layer is thousands of spans inserted into the live DOM, which is a layout of
       everything below them — so it waits for the canvas renders and, unless the page is
       in the band around the window, for the scroll to go quiet. See `renderScheduler`. */
    releaseJob = await acquire("layer", priority, token);
    try {
      if (token.cancelled || !container.isConnected) return;
      container.replaceChildren();
      layer = new TextLayer({
        textContentSource: textContent,
        container,
        viewport: pdfPage.getViewport({ scale: 1 }),
      });
      await layer.render();
      if (token.cancelled || !container.isConnected) {
        layer.cancel();
        return;
      }
      unbind = bindTextLayerSelection(container);
      paintLinkWords(container);
    } finally {
      releaseJob?.();
      releaseJob = null;
    }
  })().catch((cause: unknown) => {
    if (!token.cancelled) console.error(cause);
  });

  return {
    cancel: () => {
      token.cancelled = true;
      unbind?.();
      unbind = undefined;
      layer?.cancel();
    },
  };
}

/**
 * What a click on a link annotation does. The rectangles are pdf.js's; the
 * viewer supplies the jump, so a destination scrolls this document and a URL
 * is handed to the OS instead of navigating the webview.
 */
export type PdfLinkActions = {
  goToDestination: (dest: unknown) => void;
  executeNamedAction: (action: string) => void;
  openExternal: (url: string) => void;
};

function linkServiceFor(actions: { readonly current: PdfLinkActions }) {
  return {
    addLinkAttributes(link: HTMLAnchorElement, url: string) {
      // Never a real href. In this webview a navigation replaces the viewer.
      link.href = "#";
      link.title = url;
      link.rel = "noopener noreferrer nofollow";
      link.onclick = (event: MouseEvent) => {
        event.preventDefault();
        if (isOpenablePdfUrl(url)) actions.current.openExternal(url);
        return false;
      };
    },
    getDestinationHash() {
      return "#";
    },
    getAnchorUrl() {
      return "#";
    },
    goToDestination(dest: unknown) {
      actions.current.goToDestination(dest);
    },
    executeNamedAction(action: string) {
      actions.current.executeNamedAction(action);
    },
    async getAttachmentContent() {
      return null;
    },
    executeSetOCGState() {},
  };
}

function isLinkAnnotation(item: { annotationType?: number; subtype?: string }): boolean {
  return item.annotationType === AnnotationType.LINK || item.subtype === "Link";
}

/**
 * Paint the words inside a link in the link colour.
 *
 * The glyphs on the canvas stay black. The text layer repeats them, so the
 * spans that sit in a link rectangle are marked and the stylesheet turns that
 * ink blue. Both layers finish on their own, so whichever lands second is the
 * one that can see the other.
 */
function paintLinkWords(container: HTMLElement) {
  const page = container.closest(".page-shell");
  if (!(page instanceof HTMLElement)) return;
  const links = Array.from(page.querySelectorAll<HTMLElement>(".annotationLayer .linkAnnotation"), (el) => {
    const rect = el.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  });
  for (const span of page.querySelectorAll<HTMLElement>(".textLayer span:not(.pdf-link-ink)")) {
    const rect = span.getBoundingClientRect();
    const hit = links.some((link) => spanIsLinkText(
      { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      link,
    ));
    if (hit) markLinkSpan(span);
    else unmarkLinkSpan(span);
  }
}

/**
 * The link rectangle is often taller than the words, so a line along its
 * bottom floats in the space under the sentence. The underline belongs to
 * the words: the span keeps it, and an inner span carries the blue ink.
 * The ink is what blends; the line must not, or the paper washes it out.
 */
function markLinkSpan(span: HTMLElement) {
  span.classList.add("pdf-link-text");
  if (span.querySelector(":scope > .pdf-link-ink")) return;
  const ink = document.createElement("span");
  ink.className = "pdf-link-ink";
  ink.textContent = span.textContent;
  span.textContent = "";
  span.append(ink);
}

function unmarkLinkSpan(span: HTMLElement) {
  const ink = span.querySelector(":scope > .pdf-link-ink");
  if (ink) {
    span.textContent = ink.textContent ?? "";
  }
  span.classList.remove("pdf-link-text");
}

/**
 * Paint the page's link annotations over the text layer.
 *
 * The rectangles are percentages of this box, and the box fills the page
 * shell, so a zoom tick does not rebuild them. pdf.js sizes the layer in its
 * own pixels; that size is cleared so the shell's box is the one that counts.
 * Only link annotations are drawn — highlights and form fields belong to
 * other layers this viewer already has.
 */
export function renderPageAnnotationLayer(
  pdfPage: PDFPageProxy,
  container: HTMLDivElement,
  actions: { readonly current: PdfLinkActions },
  priority: () => number = () => 0,
): { cancel: () => void } {
  const token: RenderToken = { cancelled: false };
  let layer: AnnotationLayer | null = null;
  let stopClick: (() => void) | undefined;
  let releaseJob: (() => void) | null = null;

  const onClick = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Element) || !target.closest("a")) return;
    // The anchors point at "#". Following that would scroll the webview.
    event.preventDefault();
  };

  void (async () => {
    const annotations = await pdfPage.getAnnotations({ intent: "display" });
    if (token.cancelled || !container.isConnected) return;
    /* A layer, like the text one: it inserts into the live DOM, so it waits for the
       canvas renders and, unless the page is in the band, for the scroll to go quiet. */
    releaseJob = await acquire("layer", priority, token);
    try {
      const links = annotations.filter(isLinkAnnotation);
      container.replaceChildren();
      container.style.width = "";
      container.style.height = "";
      if (links.length === 0) {
        paintLinkWords(container);
        return;
      }

      const viewport = pdfPage.getViewport({ scale: 1 });
      const linkService = linkServiceFor(actions);
      const built = new AnnotationLayer({
        div: container,
        accessibilityManager: null,
        annotationCanvasMap: null,
        annotationEditorUIManager: null,
        page: pdfPage,
        viewport,
        structTreeLayer: null,
        commentManager: null,
        linkService,
        annotationStorage: null,
      });
      layer = built;
      if (token.cancelled) {
        built.destroy();
        return;
      }
      await built.render({
        viewport,
        div: container,
        annotations: links,
        page: pdfPage,
        linkService: linkService as never,
        renderForms: false,
        enableScripting: false,
      });
      if (token.cancelled || !container.isConnected) {
        built.destroy();
        return;
      }
      container.style.width = "";
      container.style.height = "";
      container.addEventListener("click", onClick, true);
      stopClick = () => container.removeEventListener("click", onClick, true);
      paintLinkWords(container);
    } finally {
      releaseJob?.();
      releaseJob = null;
    }
  })().catch((cause: unknown) => {
    if (!token.cancelled) console.error(cause);
  });

  return {
    cancel: () => {
      token.cancelled = true;
      stopClick?.();
      stopClick = undefined;
      layer?.destroy();
      layer = null;
    },
  };
}
