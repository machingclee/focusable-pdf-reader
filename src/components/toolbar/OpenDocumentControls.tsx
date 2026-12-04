/**
 * Opening a document: the documents overlay, and the library it holds.
 *
 * Open PDF raises the documents column from the window's left edge, over the page
 * and the pages rail, and puts it away again on the next press. It opens the
 * *library* rather than the filesystem, so the reader picks a document they
 * already have — or imports one with the column's own Import PDF button.
 *
 * The button stands in the title strip, in the gutter the traffic lights leave
 * (`TitleBar`), rather than in the toolbar under it: it is the window's door, not
 * a control on the page the reader is looking at. The cluster wrapper is kept for
 * the strip's layout and for the Library tab's empty slot — see `.titlebar` in
 * the stylesheet.
 *
 * The column is not part of the pages rail: ⌘B is the pages rail's chord and
 * nothing else's, so there is no second button here to show the two together.
 */
import { useAppDispatch, useAppSelector } from "../../store/hooks";
import { documentsPanelToggled, selectDocumentsOpen } from "../../store/slices/viewerSlice";

export function OpenDocumentControls() {
  const dispatch = useAppDispatch();
  const documentsOpen = useAppSelector(selectDocumentsOpen);

  return (
    <div className="toolbar-cluster">
      <button
        className={`primary${documentsOpen ? " active" : ""}`}
        // The panel dismisses itself on a press outside it; this button is the one
        // press that is not outside — it owns the toggle, and a dismissal here as
        // well would shut the panel on the press and open it again on the click.
        data-overlay-toggle
        aria-pressed={documentsOpen}
        aria-expanded={documentsOpen}
        title={
          documentsOpen
            ? "Hide the documents library"
            : "Open a PDF — from the documents library"
        }
        onClick={() => dispatch(documentsPanelToggled())}
      >
        Open PDF
      </button>
    </div>
  );
}
