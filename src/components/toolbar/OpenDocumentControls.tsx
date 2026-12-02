/**
 * Opening a document, and the library beside the page.
 *
 * Open PDF asks the filesystem. Documents replaces the pages rail with the
 * library — the same folders and tags as the Dashboard, without that tab's list
 * of notes — so a document already read is opened from there. The two sit
 * together because they answer the same question: which PDF.
 */
import { Library } from "lucide-react";
import { useAppDispatch, useAppSelector } from "../../store/hooks";
import { documentsPanelToggled, selectDocumentsOpen } from "../../store/slices/viewerSlice";
import { useViewerCommands } from "../app/viewerCommands";

export function OpenDocumentControls() {
  const dispatch = useAppDispatch();
  const documentsOpen = useAppSelector(selectDocumentsOpen);
  const { openPicker } = useViewerCommands();

  return (
    <div className="toolbar-cluster">
      <button className="primary" onClick={() => openPicker()}>
        Open PDF
      </button>
      <button
        type="button"
        className={`ghost ghost-with-icon${documentsOpen ? " active" : ""}`}
        aria-pressed={documentsOpen}
        title={
          documentsOpen
            ? "Show the pages"
            : "Documents — folders and tags, in place of the pages"
        }
        onClick={() => dispatch(documentsPanelToggled())}
      >
        <Library size={14} aria-hidden />
        Documents
      </button>
    </div>
  );
}
