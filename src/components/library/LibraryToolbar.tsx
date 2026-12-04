/**
 * The Library tab's chrome row: the window's second drag surface, and the home
 * of the controls that act on the backend rather than on a page — the flow
 * drawn, and the flow recorded.
 *
 * Both are tools for looking at the backend, so a packaged build does not show
 * them; a development build does. The row itself is drawn in every build either
 * way. It is the same strip the PDF view puts over its workspace, and the two
 * views swap one for the other, so a row that vanished with its buttons — or that
 * was a pill shorter than the PDF's — would step the panes every time the tab
 * changed. The height is therefore the chrome's own number rather than the
 * controls' (see `.toolbar` in the stylesheet): the buttons ride in a row of that
 * height, and a build that draws none still has the row.
 *
 * The row is also where the next app-level control goes: it is already the
 * window's drag surface and already the right height.
 */
import { Workflow } from "lucide-react";
import { openEventStorming } from "./openEventStorming";

export type LibraryToolbarProps = {
  /** The backend's own tools — the flow diagram and the event log — belong to a development build. */
  showBackendTools: boolean;
  eventLogOpen: boolean;
  onToggleEventLog: () => void;
  /** The window's error line, when there is one. */
  error: string | null;
};

export function LibraryToolbar({
  showBackendTools,
  eventLogOpen,
  onToggleEventLog,
  error,
}: LibraryToolbarProps) {
  return (
    <header className="toolbar" data-tauri-drag-region="deep">
      {/* The same centred group the PDF row uses: the two rows are one piece of
          chrome, and a row whose controls hung off the left would step every time
          the tab changed. */}
      <div className="toolbar-main">
        <div className="toolbar-cluster">
          {showBackendTools && (
            <>
              <button
                className="ghost ghost-with-icon"
                onClick={() => void openEventStorming()}
                title="Open the event-storming diagram"
              >
                <Workflow size={14} aria-hidden />
                Flow
              </button>
              <button
                className={`ghost${eventLogOpen ? " active" : ""}`}
                onClick={() => onToggleEventLog()}
                aria-pressed={eventLogOpen}
                title="Event log — the backend's commands and events, beside the notes"
              >
                Events
              </button>
            </>
          )}
          {error && <span className="status-error">{error}</span>}
        </div>
      </div>
    </header>
  );
}
