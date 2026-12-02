/**
 * The documents column standing where the pages rail stands.
 *
 * The toolbar's Documents button puts it here in place of the page thumbnails.
 * It is the Dashboard's documents column — folders, tags, rename, open — without
 * that tab's list of notes. The backend's status line stays at its foot, which
 * is where the pages rail kept it.
 *
 * The width is the viewer's. A drag writes it as the pointer moves, and the
 * window's own half is the ceiling, so the page beside the column keeps a half
 * of its own.
 */
import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { BackendStatusChip } from "../BackendStatusBar";
import { endDragOnBlur } from "../../windowDrag";
import { useAppDispatch } from "../../store/hooks";
import {
  MAX_DOCUMENTS_PANEL,
  MIN_DOCUMENTS_PANEL,
  documentsPanelWidthChanged,
} from "../../store/slices/viewerSlice";
import type { PdfDocumentListItem } from "../../types/dto";
import { DocumentsColumn } from "./DocumentsColumn";

export type PdfDocumentsPanelProps = {
  /** Drawn. Hidden, it stays mounted so the folders and the filter survive a glance at the pages. */
  shown: boolean;
  /**
   * The PDF view is the tab on screen and this column is the one drawn.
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
  onDocumentDeleted?: (document: PdfDocumentListItem) => void;
  onStatus?: (message: string) => void;
};

/** A dragged width, kept inside the column's own limits and inside half the workspace. */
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
        onDocumentDeleted={onDocumentDeleted}
        onStatus={onStatus}
      />
      <div className="rail-status">
        <BackendStatusChip compact />
      </div>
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
