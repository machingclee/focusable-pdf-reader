/**
 * A window opened on one passage: open its document, then put the reader there.
 *
 * A `[note:<id>]` or `[annotation:<id>]` passage is shown where its document is. A
 * window that already has that PDF stands on the passage itself — the window the
 * reader is in when it is the one reading it, or the subwindow that has it, told over
 * the bridge (`ViewerEvent`) and not through this hook. Only a passage nothing has
 * open gets a window, and that window arrives with a request in its query string
 * (`viewerRequest.ts`); this is what turns that request into a page on screen — once,
 * after the first render, because from that point on the window is an ordinary
 * viewer.
 *
 * The order matters and is why this is one hook: the passage cannot be placed
 * before its document is loaded (its page would still be the previous document's,
 * or missing), and it must not be placed twice (a re-render after the placement
 * would drag the reader back to it every time anything changed).
 *
 * A note is placed by the viewer's own "stand on this strip" — the state a note
 * preview's click produces in a window that already has the document: the band over
 * the note's band of the page, focus mode on, the page scrolled to it, and the strip
 * remembered for the notes column so opening it lands on that card.
 *
 * An annotation is placed as a place, not as a band: nothing is parked and focus
 * mode stays off, because the reader asked to see where the pin stands, not to
 * read one band of the page. The page's own height is what turns the stored point
 * into the fraction the scroll maths wants; without it the pin cannot be placed
 * yet and the effect waits for the next render.
 *
 * Either way the *page area* has to be laid out before the scroll is a place in the
 * document, and a window created a frame ago has no size yet: `restoreScroll.ts` is
 * the gate, and the measured size arriving is what brings the placement back. A
 * scroll written into a zero-height box used to be clamped away with the request
 * already spent — the window opened on page one and never moved.
 */
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { AnnotationWithDocument, NoteWithDocument } from "../../types/dto";
import type { LoadedPdf } from "../../pdf";
import type { ViewerRequest } from "../../viewerRequest";
import { annotationPointFrac } from "../../annotation";
import { restoreReady, type RestoreArea } from "../../restoreScroll";

export type ReferenceViewerOptions = {
  /** What this window was opened for, or null for an ordinary window. */
  request: ViewerRequest | null;
  /** Open the document the window was opened on. Resolves whether it opened. */
  openDocument: (filePath: string) => Promise<boolean>;
  /** The note the window was opened on, once the backend has answered. */
  note: NoteWithDocument | undefined;
  /** The annotation it was opened on, once the backend has answered. */
  annotation: AnnotationWithDocument | undefined;
  /** The open document, whose pages the pin's fraction is measured against. */
  pdf: LoadedPdf | null;
  scrollerRef: RefObject<HTMLDivElement | null>;
  /** The page area's measured size: a pin is not placed in a box that has none. */
  area: RestoreArea;
  /** Stand the band on a saved strip. */
  parkStrip: (strip: NoteWithDocument) => void;
  /** Remember a strip for the notes column. */
  revealStrip: (id: number) => void;
  /** Put a page's point on the reading line. */
  alignPagePoint: (node: HTMLElement, fracY: number, x: number) => void;
  /** Name the page the pin stands on. */
  showPage: (page: number) => void;
  /** Ring the pin that was just found. */
  foundAnnotation: (id: number) => void;
};

export function useReferenceViewer({
  request,
  openDocument,
  note,
  annotation,
  pdf,
  scrollerRef,
  area,
  parkStrip,
  revealStrip,
  alignPagePoint,
  showPage,
  foundAnnotation,
}: ReferenceViewerOptions): void {
  /** The document is open, so a passage request can be placed on it. */
  const [documentReady, setDocumentReady] = useState(false);
  const openStarted = useRef(false);
  const notePlaced = useRef(false);
  const annotationPlaced = useRef(false);

  useEffect(() => {
    // A window torn out from a Library tab starts in Library view with that
    // document selected; do not force-parse its PDF pages on launch.
    if (!request || request.initialView === "library" || openStarted.current) return;
    openStarted.current = true;
    void (async () => {
      if (await openDocument(request.filePath)) setDocumentReady(true);
    })();
  }, [openDocument, request]);

  useEffect(() => {
    if (!documentReady || !note || notePlaced.current) return;
    notePlaced.current = true;
    revealStrip(note.id);
    parkStrip(note);
  }, [documentReady, note, parkStrip, revealStrip]);

  useEffect(() => {
    if (!documentReady || !annotation || annotationPlaced.current) return;
    if (!pdf) return;
    const page = annotation.page_number;
    const height = pdf.pages.find((candidate) => candidate.index === page)?.height ?? 0;
    if (height <= 0) return;
    const node = scrollerRef.current?.querySelector<HTMLElement>(`[data-page="${page}"]`);
    if (!node) return;
    // A window created a frame ago has no page area yet, and a scroll written into
    // one is thrown away — the request waits for the measurement instead.
    if (!restoreReady(area, { height: node.getBoundingClientRect().height })) return;
    annotationPlaced.current = true;
    alignPagePoint(node, annotationPointFrac(annotation, height), 0);
    showPage(page);
    foundAnnotation(annotation.id);
  }, [
    alignPagePoint,
    annotation,
    area,
    documentReady,
    foundAnnotation,
    pdf,
    scrollerRef,
    showPage,
  ]);
}
