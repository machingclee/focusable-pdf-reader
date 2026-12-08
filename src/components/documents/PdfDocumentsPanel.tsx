/**
 * The documents overlay: the library, raised over the page from the left edge.
 *
 * The toolbar's Open PDF button puts it here — over the pages rail and the page
 * beside it — and the same button takes it away. It is the Library's documents
 * column: folders, tags, rename, open, without that tab's list of notes. It
 * carries no backend status line of its own: the one at the pages rail's foot is
 * the window's, and a panel that stands over the page has nothing to say about the
 * port it is talking to.
 *
 * Which folders the reader opened is remembered; the panel is what is late to show
 * them. It slides in with every folder shut and puts the reader's folds back once
 * the slide is over (`foldsRevealSignal`), so the animation carries an empty column
 * instead of a library's worth of rows and page thumbnails.
 *
 * It is a drawer, and it closes like one: a press on the page outside it (and
 * outside its own menus and previews) puts it away, together with the button that
 * raised it (`onDismiss`).
 *
 * An overlay rather than a column: it takes no room from the page, so raising it
 * mid-read does not reflow the document under the reader's eyes. The width is the
 * viewer's; a drag writes it as the pointer moves, and the window's own half is
 * the ceiling, so the page behind it is never covered whole.
 */
import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { endDragOnBlur } from "../../windowDrag";
import { useAppDispatch } from "../../store/hooks";
import {
  MAX_DOCUMENTS_PANEL,
  MIN_DOCUMENTS_PANEL,
  documentsPanelOpened,
  documentsPanelWidthChanged,
} from "../../store/slices/viewerSlice";
import type { PdfDocumentListItem } from "../../types/dto";
import { DocumentsColumn } from "./DocumentsColumn";

export type PdfDocumentsPanelProps = {
  /** Drawn. Hidden, it stays mounted so the folders and the filter survive a glance at the pages. */
  shown: boolean;
  /**
   * The PDF view is the tab on screen and this overlay is drawn.
   *
   * Hidden, its menus and its keys step aside: they are portalled to the body,
   * where the `display: none` on the view cannot reach them.
   */
  active: boolean;
  width: number;
  /** The PDF on screen, so its row is the one marked. */
  preferredDocumentId?: number | null;
  onOpenDocument: (document: PdfDocumentListItem) => void;
  onOpenDocumentInNewWindow?: (document: PdfDocumentListItem) => void;
  onOpenDocumentInLibrary?: (document: PdfDocumentListItem) => void;
  onDocumentDeleted?: (document: PdfDocumentListItem) => void;
  onStatus?: (message: string) => void;
};

/** A dragged width, kept inside the overlay's own limits and inside half the workspace. */
function clampPanelWidth(width: number, workspaceWidth: number): number {
  const half = workspaceWidth > 0 ? Math.round(workspaceWidth * 0.5) : MAX_DOCUMENTS_PANEL;
  const ceiling = Math.max(MIN_DOCUMENTS_PANEL, Math.min(MAX_DOCUMENTS_PANEL, half));
  return Math.min(ceiling, Math.max(MIN_DOCUMENTS_PANEL, Math.round(width)));
}

export function PdfDocumentsPanel({
  shown,
  active,
  width,
  preferredDocumentId,
  onOpenDocument,
  onOpenDocumentInNewWindow,
  onOpenDocumentInLibrary,
  onDocumentDeleted,
  onStatus,
}: PdfDocumentsPanelProps) {
  const dispatch = useAppDispatch();
  const paneRef = useRef<HTMLElement>(null);

  const onResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pane = paneRef.current;
    if (!pane) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    handle.setPointerCapture(pointerId);
    const startX = event.clientX;
    const startWidth = pane.getBoundingClientRect().width;
    const workspace = pane.parentElement?.getBoundingClientRect().width ?? 0;

    const onMove = (move: PointerEvent) => {
      dispatch(documentsPanelWidthChanged(clampPanelWidth(startWidth + (move.clientX - startX), workspace)));
    };
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      stopOnBlur();
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    };
    const stopOnBlur = endDragOnBlur(onUp);
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };

  return (
    <aside
      className={`pdf-documents-pane${shown ? "" : " is-hidden"}`}
      ref={paneRef}
      style={{ width }}
    >
      <DocumentsColumn
        visible={active}
        preferredDocumentId={preferredDocumentId}
        onOpenDocument={onOpenDocument}
        onOpenDocumentInNewWindow={onOpenDocumentInNewWindow}
        onOpenDocumentInLibrary={onOpenDocumentInLibrary}
        onDocumentDeleted={onDocumentDeleted}
        onStatus={onStatus}
        // A press on the page closes the drawer (see `onDismiss`).
        onDismiss={() => dispatch(documentsPanelOpened(false))}
        // The folds the reader chose are drawn once the panel has finished sliding
        // in, so raising the overlay never carries the rows across the page with it.
        foldsRevealSignal={shown}
      />
      <div
        className="pdf-documents-resizer"
        onPointerDown={onResizeStart}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize documents"
      />
    </aside>
  );
}
