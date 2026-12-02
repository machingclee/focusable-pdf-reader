/**
 * Opening a document, and the library beside the page.
 *
 * Open PDF asks the filesystem. Documents shows the library beside the pages
 * rail — the same folders and tags as the Dashboard, without that tab's list of
 * notes. ⌘B shows those two columns together or hides them together.
 */
import { Library } from "lucide-react";
import { useAppDispatch, useAppSelector } from "../../store/hooks";
import { selectDocumentsOpen, sideColumnsToggled } from "../../store/slices/viewerSlice";
import { SHORTCUT } from "../../shortcutHints";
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
            ? `Hide documents and pages (${SHORTCUT.chord(SHORTCUT.mod, "B")})`
            : `Show documents and pages (${SHORTCUT.chord(SHORTCUT.mod, "B")})`
        }
        onClick={() => dispatch(sideColumnsToggled())}
      >
        <Library size={14} aria-hidden />
        Documents
      </button>
    </div>
  );
}
