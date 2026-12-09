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
 * An annotation is placed by the viewer's own "spot this annotation" — nothing is
 * parked and focus mode stays off, because the reader asked to see where the pin
 * stands, not to read one band of the page. Both requests hand off to
 * `usePlaceRestore`, so an annotation waits for the initial fit-to-width zoom,
 * overwrites the document open's default page restore, retries until the scroll
 * actually lands (`restoreScroll.ts`), and holds its 1/5 viewport alignment across
 * post-open resizes exactly the way a note reference does.
 */
import { useEffect, useRef, useState } from "react";
import type { AnnotationWithDocument, NoteWithDocument } from "../../types/dto";
import type { ViewerRequest } from "../../viewerRequest";

export type ReferenceViewerOptions = {
  /** What this window was opened for, or null for an ordinary window. */
  request: ViewerRequest | null;
  /** Open the document the window was opened on. Resolves whether it opened. */
  openDocument: (filePath: string) => Promise<boolean>;
  /** The note the window was opened on, once the backend has answered. */
  note: NoteWithDocument | undefined;
  /** The annotation it was opened on, once the backend has answered. */
  annotation: AnnotationWithDocument | undefined;
  /** Stand the band on a saved strip. */
  parkStrip: (strip: NoteWithDocument) => void;
  /** Remember a strip for the notes column. */
  revealStrip: (id: number) => void;
  /** Scroll to a referenced annotation pin on the 1/5 reading line and ring it. */
  spotAnnotation: (annotation: AnnotationWithDocument) => void;
};

export function useReferenceViewer({
  request,
  openDocument,
  note,
  annotation,
  parkStrip,
  revealStrip,
  spotAnnotation,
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
    annotationPlaced.current = true;
    spotAnnotation(annotation);
  }, [annotation, documentReady, spotAnnotation]);
}
