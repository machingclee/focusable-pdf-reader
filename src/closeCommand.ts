/**
 * What one ⌘W press closes.
 *
 * The chord puts away the thing in front, so it steps back **one layer** per
 * press, the way Escape does (`escapeDismiss.ts`) — but its layers are the
 * window's, not the page's: the popup, the document, the window. Innermost first:
 *
 * - **the markdown popup** — a note's, or a pin's **Edit with preview**. It is
 *   modal and holds writing nobody has saved, and it answers ⌘W itself
 *   (`useMarkdownShortcuts`). So the answer here is "not the tab's": the viewer
 *   *declines* the press rather than claiming it, exactly as it declines Escape
 *   while a popup is up (`escapeKeptByEditor`).
 * - **the PDF on screen** — the tab the strip marks as active, closed the way the
 *   tab's own ✕ and the middle button close it, with ⌘⇧T to bring it back. A
 *   document opened while the backend was down has no tab to remove (the open
 *   never reached the library), and it is still the document in front, so it is
 *   closed the same way. Two things keep the chord from doing this at all: the
 *   Library being the view on screen, because the tab strip is the PDF view's and
 *   a document the reader cannot see is not "in front"; and the window being one
 *   opened on a single passage.
 * - **the window** — a window opened on a passage (or on a document alone) *is*
 *   that document: it has no tabs to walk, so emptying it would leave a window
 *   with nothing to be for. It closes instead, the way the traffic light does.
 *
 * The main window with no PDF open lands here too. That is the app's own
 * invitation state, which is what ⌘W leaves behind when it closes the last tab —
 * so the chord takes the document first and the window second, and never
 * conflates the two.
 *
 * The order lives here, apart from the DOM, so it can be read and tested on its
 * own; `ViewerWindow` supplies the facts and applies the answer.
 */
import type { AppTab } from "./components/TitleBar";

/** Which layer a ⌘W press takes away. */
export type CloseCommandLayer = "note-dialog" | "pdf-tab" | "library-tab" | "window";

/** What the rule below needs: the window, and what is open in it. */
export type CloseCommandFacts = {
  /** The view on screen. */
  view: AppTab;
  /** Opened on one passage, or on a document alone: the window is the document. */
  isWindowOfItsOwn: boolean;
  /** A PDF is on screen. */
  pdfOpen: boolean;
  /** The tab the PDF strip marks as active, or null when the document has none. */
  activeTabId: number | null;
  /** The tab the Library strip marks as active, or null when none is open. */
  activeLibraryTabId?: number | null;
  /** A markdown popup is mounted, whether or not it still has the caret. */
  noteDialogOpen: boolean;
};

/** The one layer this press closes. */
export function closedByCommandW({
  view,
  isWindowOfItsOwn,
  pdfOpen,
  activeTabId,
  activeLibraryTabId = null,
  noteDialogOpen,
}: CloseCommandFacts): CloseCommandLayer {
  if (noteDialogOpen) return "note-dialog";
  if (isWindowOfItsOwn) return "window";
  if (view === "library") {
    return activeLibraryTabId !== null ? "library-tab" : "window";
  }
  return activeTabId !== null || pdfOpen ? "pdf-tab" : "window";
}
