/**
 * The Library tab: every document the backend knows, and the strips of the one you
 * pick.
 *
 * The documents column is `DocumentsColumn` — the same column the PDF view raises
 * over its page. This tab is what adds the notes: the list of the document that
 * column has marked, in the pane beside it. Opening a strip is the page's job, so
 * that arrives as one callback.
 *
 * The split between the two panes is draggable and remembered like the docked
 * columns' seams: the width lives in this component, and the app state keeps it
 * across launches (`notesViewSplit.ts` holds the numbers).
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { appStateApi } from "../store/api/appStateApi";
import {
  DEFAULT_NOTES_VIEW_DOCUMENTS,
  clampNotesViewDocumentsWidth,
  maxNotesViewDocumentsWidth,
} from "../notesViewSplit";
import type { AnnotationWithDocument, Note, NoteWithDocument, PdfDocumentListItem } from "../types/dto";
import { endDragOnBlur } from "../windowDrag";
import { DocumentsColumn } from "./documents/DocumentsColumn";
import { StripList } from "./StripList";

export type LibraryViewProps = {
  /**
   * On screen, or kept mounted behind the PDF view.
   *
   * The tab is hidden rather than unmounted (see `LibraryTab`), so the view has
   * to know the difference: while it is hidden its layers that follow the pointer
   * would stand over the page — portalled to the window's body, out of reach of
   * the `display: none` that hides the tab — and its keys would be taken from the
   * viewer. Everything the tab is *about* stays either way.
   */
  visible: boolean;
  /** Make this document the PDF on screen. */
  onOpenDocument: (document: PdfDocumentListItem) => void;
  /** Single-click selection of a document in the Library column. */
  onSelectDocument?: (document: PdfDocumentListItem) => void;
  /** Controlled selected document id (driven by the active Library tab when present). */
  selectedDocumentId?: number | null;
  /**
   * Open this document in a viewer window of its own, beside this one.
   *
   * Left out where there is no second window to open (the plain web build), so
   * the menu item can say why instead of doing nothing.
   */
  onOpenDocumentInNewWindow?: (document: PdfDocumentListItem) => void;
  /** The row is gone. The viewer resolves its path and closes the PDF when the file is gone. */
  onDocumentDeleted?: (document: PdfDocumentListItem) => void;
  /**
   * A note's preview was clicked: show it in a window of its own.
   *
   * The tab is where the library is browsed, not the page being read, so the answer
   * is never "here": the note is shown in the subwindow that has its document, or in
   * one opened for it (`showPassageInViewer` in `windowBridge.ts`, asked with
   * `selfMayAnswer: false`). That holds for the PDF this window happens to have open
   * too — leaving the tab for its PDF view is what a click here must not do.
   */
  onOpenStrip: (document: PdfDocumentListItem, strip: Note) => void;
  /**
   * A `[note:<id>]` reference was clicked inside a note: show that note.
   *
   * It is the same request a note's preview makes — the note standing on its strip in
   * a window of its own — so this tab only passes it on, the way the cards' own list
   * does. The reference's document is its own business: note X₁ of PDF X may point at
   * a note of PDF Y, and the answer is a window on Y either way, never this window's
   * PDF view even when Y is the PDF already on screen here.
   */
  onRevealNote?: (strip: NoteWithDocument) => void;
  /**
   * A `[annotation:<id>]` reference was clicked: show that pin in a window of its own.
   *
   * The rule is the one the two note gestures get, because a pin is the third thing a
   * note can point at: the tab browses the library rather than reading a page, so the
   * pin's viewer window is raised and scrolled onto it, or one is opened — never this
   * window's PDF view, and never a second window on a PDF that already has one.
   */
  onRevealAnnotation?: (annotation: AnnotationWithDocument) => void;
  /** Page-level status line, for backend errors and confirmations. */
  onStatus?: (message: string) => void;
  revealDocumentId?: number | null;
  onRevealDocumentHandled?: () => void;
  pendingEditId?: number | null;
  onPendingEditHandled?: () => void;
};

export function LibraryView({
  visible,
  onOpenDocument,
  onSelectDocument,
  selectedDocumentId,
  onOpenDocumentInNewWindow,
  onOpenStrip,
  onRevealNote,
  onRevealAnnotation,
  onDocumentDeleted,
  onStatus,
  revealDocumentId = null,
  onRevealDocumentHandled,
  pendingEditId = null,
  onPendingEditHandled,
}: LibraryViewProps) {
  const [documentsWidth, setDocumentsWidth] = useState(DEFAULT_NOTES_VIEW_DOCUMENTS);
  const { data: appState } = appStateApi.endpoints.getAppState.useQuery();
  const [updateAppState] = appStateApi.endpoints.updateAppState.useMutation();
  /** The tab the two panes divide: the ceiling is measured from it. */
  const notesRef = useRef<HTMLDivElement>(null);
  const documentsRef = useRef<HTMLElement>(null);
  /** A width is remembered, so the stored one is applied once — see the effect below. */
  const documentsWidthLoaded = useRef(false);

  // The remembered split, read once. A later invalidation must not fight a drag
  // that is already under way, so the first answer is the only one applied.
  useEffect(() => {
    if (documentsWidthLoaded.current || !appState) return;
    documentsWidthLoaded.current = true;
    const stored = appState.notes_documents_width;
    if (stored == null || stored <= 0) return;
    setDocumentsWidth(
      clampNotesViewDocumentsWidth(
        stored,
        maxNotesViewDocumentsWidth(notesRef.current?.getBoundingClientRect().width ?? 0),
      ),
    );
  }, [appState]);

  // A width is remembered, the window is not: a rail dragged wide on a large
  // screen would leave the notes a sliver on a small one, so the ceiling is
  // re-applied whenever the tab changes size. A width that already fits is left
  // untouched.
  //
  // Only while the tab is drawn: hidden, it has no width at all, and a ceiling
  // read off a box that is not there would pull a rail dragged wide on a large
  // screen in to the unmeasured limit. Showing the tab starts the observer again,
  // and it is what fits the rail to the window it comes back to.
  useEffect(() => {
    if (!visible) return;
    const tab = notesRef.current;
    if (!tab || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const max = maxNotesViewDocumentsWidth(tab.getBoundingClientRect().width);
      setDocumentsWidth((width) => (width > max ? max : width));
    });
    observer.observe(tab);
    return () => observer.disconnect();
  }, [visible]);

  /**
   * Drag the seam between the two panes. The rail takes room from the notes and
   * gives it back; unlike a docked column it never closes, because it is the only
   * way to pick a document. The width lives in state while dragging (so the notes
   * reflow live) and is written once, on release.
   */
  const onDocumentsResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rail = documentsRef.current;
    const tab = notesRef.current;
    if (!rail || !tab) return;
    event.preventDefault();
    const handle = event.currentTarget;
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      // The pointer can already be gone; the listeners below still work.
    }
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startWidth = rail.getBoundingClientRect().width;
    // Measured once, at the press: the tab cannot change size mid-drag.
    const maxWidth = maxNotesViewDocumentsWidth(tab.getBoundingClientRect().width);
    let width = startWidth;

    const onMove = (move: PointerEvent) => {
      // Dragging right widens the rail: the seam follows the pointer, and the
      // notes give up what it takes.
      width = clampNotesViewDocumentsWidth(startWidth + (move.clientX - startX), maxWidth);
      setDocumentsWidth(width);
    };
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      stopOnBlur();
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      if (Math.abs(width - startWidth) < 1) return;
      // Fire and forget: forgetting the width only means the next launch starts
      // at the default.
      void updateAppState({ notes_documents_width: Math.round(width) });
    };
    // Interrupted, the rail settles where the drag left it: the width is already
    // that on screen, and `onUp` is what writes it down.
    const stopOnBlur = endDragOnBlur(onUp);
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };

  return (
    <div className="notes" ref={notesRef}>
      <DocumentsColumn
        ref={documentsRef}
        visible={visible}
        width={documentsWidth}
        onResizeStart={onDocumentsResize}
        selectFirst={selectedDocumentId === undefined}
        selectedDocumentId={selectedDocumentId}
        onSelectDocument={onSelectDocument}
        onOpenDocument={onOpenDocument}
        onOpenDocumentInNewWindow={onOpenDocumentInNewWindow}
        revealDocumentId={revealDocumentId}
        onRevealDocumentHandled={onRevealDocumentHandled}
        onDocumentDeleted={onDocumentDeleted}
        onStatus={onStatus}
        notes={(selectedDocument) => (
          <section className="notes-strips" aria-label="Saved strips">
            <header className="notes-head">
              <span
                className="notes-head-title"
                title={selectedDocument ? selectedDocument.original_path ?? selectedDocument.file_path : undefined}
              >
                {selectedDocument?.name ?? "Strips"}
              </span>
            </header>

            {selectedDocument ? (
              <StripList
                // A different document is a different list: remount so local editing
                // state and the pending-edit request do not leak across documents. What
                // must survive the remount — the folders the reader had opened and where
                // the list was scrolled — is kept per document in `notesListPlace.ts`,
                // so coming back to a document does not start its list over.
                key={selectedDocument.id}
                pdfDocumentId={selectedDocument.id}
                filePath={selectedDocument.file_path}
                documentName={selectedDocument.name}
                // The tab stays mounted behind the PDF view, and the list is where
                // most of the tab's layers are: it puts its own away while hidden.
                visible={visible}
                emptyMessage="This document has no saved strips."
                onOpenStrip={(strip) => onOpenStrip(selectedDocument, strip)}
                onRevealNote={onRevealNote}
                onRevealAnnotation={onRevealAnnotation}
                onStatus={onStatus}
                pendingEditId={pendingEditId}
                onPendingEditHandled={onPendingEditHandled}
              />
            ) : (
              <p className="notes-message">Pick a document to see its notes.</p>
            )}
          </section>
        )}
      />
    </div>
  );
}
