import { OpenDocumentControls } from "./toolbar/OpenDocumentControls";
import { WindowControls } from "./WindowControls";

/**
 * Frameless window title strip, with the PDF / Library switch at its right edge.
 *
 * The native macOS title bar is turned off in `src-tauri/tauri.conf.json`
 * (`titleBarStyle: "Overlay"` + `hiddenTitle: true`): the window keeps its
 * traffic lights, but they float over the content and no title chrome is drawn.
 * That is the same trick the shell-script-manager project uses.
 *
 * The catch is that the title bar was also the thing you dragged the window by,
 * so the whole strip takes that job over. `data-tauri-drag-region="deep"` is read
 * by Tauri's built-in handler, which starts a window drag on a press anywhere in
 * the element's subtree and toggles maximize on a double click (matching the
 * system double-click behaviour).
 *
 * The attribute sits on the strip rather than on the middle of it, so the
 * traffic-light gutter and the gaps around the view switch drag the window too —
 * that is what makes the *whole* bar behave like the title bar it replaces.
 *
 * The tabs keep working because the handler walks the press's composed path and
 * declines to drag when the path crosses a clickable element — `BUTTON`,
 * `INPUT`, `SELECT`, `TEXTAREA`, `LABEL` and the interactive ARIA roles — unless
 * that element carries the attribute itself. A press on a tab therefore switches
 * view; a press on the strip around it moves the window. (See
 * `tauri/src/window/scripts/drag.js`, 2.11. A bare
 * `data-tauri-drag-region="true"` would only fire for a press landing on the
 * element itself, which is why the value is `deep`.)
 *
 * Both drag behaviours are gated by capabilities rather than by this file:
 * `core:window:allow-start-dragging` and
 * `core:window:allow-internal-toggle-maximize` in
 * `src-tauri/capabilities/default.json`. Remove either and the window silently
 * stops moving.
 *
 * The one control up here besides the view switch is Open PDF, at the strip's
 * left end: the traffic lights already keep that end clear, and the documents
 * library it raises is the app's door — the first thing a reader with nothing
 * open is looking for (see `EmptyDocument`). It stands in the gutter they leave,
 * to the right of the three buttons, rather than under it in the toolbar where it
 * read as one more control on the page's row.
 *
 * The strip is the PDF view's shutter as well: that button belongs to the PDF
 * view (the overlay it raises is drawn there), so the Library tab keeps its slot
 * but not its button. The slot is kept so the centred title does not slide every
 * time the tab is changed.
 *
 * Nothing else lives up here. The strip is window chrome — a name, the app's
 * door and a view switch — so the controls that *do* something to the page or to
 * the backend sit in the toolbar below it, beside Find. That row is a drag
 * surface on the same terms (see `App`), so the two rows read as one piece of
 * window furniture instead of as a grabbable sliver above a wall of buttons.
 *
 * Windows gets the same treatment from the other side: the window is created
 * undecorated (`tauri.windows.conf.json`, and `src-tauri/src/win32.rs` for what
 * the frame is left needing), so there are no system buttons left and this strip
 * has to carry them (`WindowControls`, which renders nothing on macOS). It also
 * needs no traffic-light gutter there, which is why the strip's padding is stated
 * per platform in `App.css` rather than fixed here.
 *
 * Undecorated is also what puts this strip on the window's own top edge, corner
 * included: the close button's hover fill runs into the corner Windows rounds and
 * is clipped by it. That is the visible difference between an app that fills the
 * window and one that sits in a frame with a bar of something else painted above
 * it — and the reason `win32.rs` takes the caption out of the style bits on top
 * of the platform flag (it is what keeps that last 8px of frame down to 2px).
 */

export type AppTab = "pdf" | "library";

const TABS: Array<{ id: AppTab; label: string }> = [
  { id: "pdf", label: "PDF" },
  { id: "library", label: "Library" },
];

export function TitleBar({
  title,
  tab,
  onTabChange,
}: {
  title: string;
  tab: AppTab;
  onTabChange: (tab: AppTab) => void;
}) {
  return (
    <div
      className={`titlebar${tab === "pdf" ? "" : " is-library"}`}
      data-tauri-drag-region="deep"
    >
      <div className="titlebar-left">
        <OpenDocumentControls />
      </div>
      <div className="titlebar-center">
        <span className="titlebar-title">{title}</span>
      </div>
      <div className="titlebar-right">
        <div className="titlebar-tabs" role="tablist" aria-label="View">
          {TABS.map((entry) => {
            const active = entry.id === tab;
            return (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`titlebar-tab${active ? " is-active" : ""}`}
                onClick={() => onTabChange(entry.id)}
              >
                {entry.label}
              </button>
            );
          })}
        </div>
        <WindowControls />
      </div>
    </div>
  );
}
