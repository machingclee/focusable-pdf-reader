/**
 * The PDF view's second chrome row: everything that acts on the open document.
 *
 * The row is also the window's second drag surface, on the same terms as the
 * title strip above it: `data-tauri-drag-region="deep"` moves the window on a
 * press anywhere in the row that is not a control — the gaps between clusters,
 * the page readout, the zoom percentage. Tauri's handler refuses to drag when
 * the press's path crosses a clickable element, so the steppers still step and
 * the pen still toggles; see `TitleBar`.
 *
 * Open PDF is not here. The app's door stands in the strip above, in the gutter
 * the traffic lights leave (`TitleBar`), so this row belongs to the document that
 * is already open — from the page number it is standing on to the marks it
 * carries.
 *
 * With the door gone, the row's controls are centred rather than left-aligned:
 * they used to hang off Open PDF, and with nothing at the start to hang from a
 * left-aligned row left a void the width of the page area on its right. The notes
 * toggle is not one of them — it opens a column docked to the window's right
 * edge, so it stays at that edge, outside the centred group.
 *
 * Each cluster is a component of its own, and each reads the state it shows from
 * the store and the moves it makes from the viewer's commands. The row itself
 * takes no props: it says only what belongs beside what.
 */
import { PageReadout } from "./PageReadout";
import { ScrollHistoryControls } from "./ScrollHistoryControls";
import { MarkupControls } from "./MarkupControls";
import { ZoomControls } from "./ZoomControls";
import { NotesToggle } from "./NotesToggle";

export function PdfToolbar() {
  return (
    <header className="toolbar" data-tauri-drag-region="deep">
      <div className="toolbar-main">
        <PageReadout />
        <ScrollHistoryControls />
        <MarkupControls />
        <ZoomControls />
      </div>
      <NotesToggle />
    </header>
  );
}
