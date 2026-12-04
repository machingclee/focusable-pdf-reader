/**
 * The panel shortcuts, kept out of the app's key handler so the matching can be
 * tested on its own.
 *
 * All of them are matched on `event.code`, the physical key, not on `event.key`.
 * On macOS, Option remaps `key` (⌥B arrives as "∫"), so a shortcut that carries
 * Option would never match by letter. Code also means the shortcut follows the
 * key's position on non-US layouts, which is what people expect of a chord.
 */

/** What a panel shortcut does: open or close a panel, or pop one out. */
export type PanelShortcut = "pages" | "notes-panel" | "notes-window";

export type ShortcutKey = {
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
};

/**
 * Which panel shortcut this keystroke is, or null.
 *
 * - ⌘B turns the Pages rail on or off — the rail alone: the documents overlay
 *   has its own button in the toolbar and is not part of this chord.
 * - ⌘⌥B toggles the "Notes of this PDF" column.
 * - ⌘⌥⇧B shows those notes in a window of their own — the column's pop-out
 *   button by another route.
 *
 * ⇧⌘B stays unbound: the rail's chord does not grow that way, and Shift is the
 * axis the notes chords grow along.
 *
 * The markdown editor also uses ⌘⌥B, for its preview pane, but not ⌘⌥⇧B. That
 * chord only exists while the note dialog is open, and the callers yield when the
 * press starts inside `.note-backdrop`, so the editor keeps it there.
 */
export function panelShortcut(event: ShortcutKey): PanelShortcut | null {
  const meta = event.metaKey || event.ctrlKey;
  if (!meta || event.code !== "KeyB") return null;

  if (event.altKey) return event.shiftKey ? "notes-window" : "notes-panel";
  return event.shiftKey ? null : "pages";
}

/**
 * ⌘⇧T brings back the PDF tab that was closed last.
 *
 * Matched on `code`, like the other chords. Shift is required, Option is not:
 * ⌘T stays free, and ⌘⇧T is the browser's own "reopen closed tab".
 */
export function reopenTabShortcut(event: ShortcutKey): boolean {
  const meta = event.metaKey || event.ctrlKey;
  return meta && event.shiftKey && !event.altKey && event.code === "KeyT";
}

/**
 * ⌘W closes the PDF on screen — the window's active tab (`closeCommand.ts`).
 *
 * Matched on `code`, and Shift is left out on purpose: ⇧⌘W is the *window's*,
 * the File menu's "Close Window", and the two chords must never be one press.
 *
 * ⌘W is in no menu at all, which is what lets the viewer see it: the system
 * answers a menu item's key equivalent before the webview is asked for the key,
 * so the `CloseWindow` item the File menu used to carry closed the window on the
 * way past. The window's own chord is the shortcut with the Shift on it
 * (`appMenu.ts` says why).
 */
export function closeTabShortcut(event: ShortcutKey): boolean {
  const meta = event.metaKey || event.ctrlKey;
  return meta && !event.altKey && !event.shiftKey && event.code === "KeyW";
}

/**
 * Which way ⌥← / ⌥→ walks the PDF's scroll marks, or null.
 *
 * Matched on `code`. Option remaps `key` on macOS, and a text field keeps the
 * chord for its own word-by-word movement. Command and Shift stay free.
 */
export function scrollHistoryShortcut(event: ShortcutKey): -1 | 1 | null {
  const meta = event.metaKey || event.ctrlKey;
  if (!event.altKey || meta || event.shiftKey) return null;
  if (event.code === "ArrowLeft") return -1;
  if (event.code === "ArrowRight") return 1;
  return null;
}

/** Which of the viewer's surfaces a press started in. */
export type PressSurface = "page" | "notes" | "dialog" | "log";

/**
 * Where a press started, as the page's own chords care about it.
 *
 * The viewer's columns are told apart by the class their container carries
 * (`.doc-notes` is the docked column, `.notes` the Library's pane, and
 * `.pdf-documents-pane` the library raised over the page), the
 * markdown popup by `.note-backdrop`, and the event log by its own panel. A press
 * on the page — or on anything outside those — started on the paper.
 */
export function pressSurface(target: Element | null): PressSurface {
  if (!target) return "page";
  if (target.closest(".note-backdrop")) return "dialog";
  if (target.closest(".event-log-panel")) return "log";
  if (target.closest(".doc-notes, .notes, .pdf-documents-pane")) return "notes";
  return "page";
}

/**
 * Whether a surface keeps ⌥← / ⌥→ for itself.
 *
 * The notes surfaces do **not**: a card clicked in the column leaves the reader
 * standing there — the page it just moved is the one in front of the window — so
 * walking back through the page's places has to work without clicking the paper
 * first. The markdown popup is modal over the page, and the event log is a column
 * watched while the page is used: both keep their own keyboards, as they do for
 * every other viewer key.
 */
export function surfaceKeepsScrollHistory(surface: PressSurface): boolean {
  return surface === "dialog" || surface === "log";
}

/**
 * Whether a box that is being written in owns this keystroke.
 *
 * The viewer answers bare letters — `T`, `H`, `A`, `[`, `]` — and every one of them
 * would be a letter of the sentence being written if the caret were where it was put.
 * So while a pin is being written the keyboard is the box's, and a press with no
 * Command or Control on it is not the viewer's **whether or not** the box's field is
 * what the browser says has the caret.
 *
 * That last part is the point. A box can be open and empty with the caret somewhere
 * else — the notes column's parked editor still holding it, WebKit having moved it to
 * `<body>` when the menu item the box opened from was removed — and then the letters
 * of a sentence reach the viewer's own handler. `A` there would put the annotation tool
 * down and take the box with it, which from the reader's side is "the editor ate my
 * first letter and then closed itself". A writing box owns the letters; the chords are
 * still the app's, and `Escape` is answered before this is ever asked.
 */
export function draftOwnsKey(event: ShortcutKey, writing: boolean): boolean {
  if (!writing) return false;
  return !(event.metaKey || event.ctrlKey);
}

