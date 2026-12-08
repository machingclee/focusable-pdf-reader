/**
 * The two windows this app can have, and the messages they pass.
 *
 * Each Tauri window is a separate webview: its own JS realm, React tree, Redux
 * store and RTK Query cache. Nothing is shared except the same-origin
 * `localStorage` and the backend, so the docked notes column and the window it
 * can be popped out into have to talk to each other explicitly.
 *
 * Two rules keep that conversation small:
 *
 * - The **main window owns the context** (which PDF is open, which strip a badge
 *   asked to see, which card should open its remark field). It pushes a snapshot
 *   whenever that changes, and again whenever the notes window says it is ready.
 * - The **backend owns the data**. Each window keeps its own cache; mutations
 *   forward their tag invalidations instead of their results.
 *
 * Every call here is a no-op outside Tauri, so the plain `vite` web build can
 * import this module and render the same components without a bridge.
 */
import { invoke } from "@tauri-apps/api/core";
import { emit, emitTo, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { WebviewWindow, getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { NotesWindowRect } from "./notesWindowGeometry";
import {
  listViewers,
  pruneViewers,
  recordViewer,
  referencePlacement,
  touchViewer,
  withdrawViewer,
  type ReferencePlacement,
} from "./openViewers";
import { IS_WINDOWS } from "./platform";
import type { Note } from "./types/dto";

export const MAIN_LABEL = "main";
export const NOTES_LABEL = "notes";

/**
 * A full second copy of the app, as opposed to a reference viewer.
 *
 * A reference window (`viewer-note-…`) is this app opened on one note. A window
 * with this prefix is the app itself again: no document yet, its own menu, its
 * own notes window. The label is unique, the same way a reference's is, so
 * opening another never focuses the one already there.
 */
export const APP_WINDOW_PREFIX = "app-";

/**
 * The label prefix of the viewer windows a note reference opens.
 *
 * One window per click: a reference is a link, and a link followed twice is two
 * places to read the same passage. The label is unique — a counter plus the
 * moment it was made — so a window is never mistaken for the one opened before
 * it, and nothing is ever focused instead of opened.
 *
 * The Rust side closes every window with this prefix when the main window goes:
 * see `src-tauri/src/lib.rs`.
 */
export const REFERENCE_VIEWER_PREFIX = "viewer-note-";

/**
 * The label prefix of a document opened in a window of its own.
 *
 * This is the documents column's "Open PDF in new window": the same viewer as a
 * reference window, on the document alone — nothing parked, nothing revealed.
 *
 * One window per document, unlike a reference (a link followed twice is two
 * looks at one passage): a PDF opened twice is the same reading, so the label is
 * the document's id and asking again raises the window that is already up. The
 * label is unique *across documents*, so two of them never collide.
 *
 * It is not in `REFERENCE_VIEWER_PREFIX`'s family on purpose: those windows are
 * looks at a passage the main window owns, so Rust closes them with it. A window
 * the reader opened to read a document is their own, and outlives the main
 * window the way File → Open in New Window does.
 */
export const DOCUMENT_VIEWER_PREFIX = "viewer-doc-";
export const LIBRARY_VIEWER_PREFIX = "viewer-library-";

export const NotesEvent = {
  /** notes → main: the window mounted (or reloaded); please send the context. */
  Ready: "notes:ready",
  /** main → notes: full snapshot, sent on every change. */
  Context: "notes:context",
  /** notes → main: the reader clicked a card; show that strip in a window. */
  OpenStrip: "notes:open-strip",
  /**
   * notes → main: show the note a `[note:<id>]` reference inside another note
   * points at.
   *
   * It has to travel: the referenced note can be in *another* PDF, and only the
   * main window can open one — resolve the document, read it, and ask the column
   * for the card. A same-document reference is revealed in the window it was
   * clicked in, without a round trip.
   */
  ShowNote: "notes:show-note",
  /**
   * notes → main: scroll onto the pin a `[annotation:<id>]` reference points at.
   *
   * Same reason `ShowNote` travels: the annotation may be pinned to another PDF,
   * and only the main window can open one — resolve the document, read it, and put
   * the pin's point on the reading line. The main window answers it itself when it
   * has the document open (the click scrolls its own page) and opens a viewer when
   * it does not.
   */
  ShowAnnotation: "notes:show-annotation",
  /** notes → main: the card a badge asked for has been placed. */
  RevealHandled: "notes:reveal-handled",
  /** notes → main: the new strip's remark field has taken the caret. */
  PendingEditHandled: "notes:pending-edit-handled",
  /**
   * either → every other window: your cache may be stale.
   *
   * A notification, not a payload: whichever window wrote something does not say
   * *what* it wrote — it cannot, without a second description of the endpoints —
   * so every window answers by invalidating everything it has cached
   * (`invalidateEveryTag`). `source` is the sender's label, and it is the only
   * thing the receiving side reads: a window does not need to refetch what it
   * just wrote.
   */
  CacheStale: "notes:cache-stale",
} as const;

/**
 * Viewer → viewer: stand on this passage, you are the window that has its document.
 *
 * A `[note:<id>]` or `[annotation:<id>]` reference does not always need a new
 * window: if a subwindow already has that document open, following the reference
 * means moving *that* window onto the passage — the band over the note, the card
 * marked in its column, the pin ringed — the same answer the pass gets when a
 * reference viewer is opened on it. `openViewers.ts` is how the sender finds the
 * window, and this is the one thing left to say to it.
 *
 * Not in `NotesEvent`, which is what a notes column says to the window that owns
 * it: these two are two viewers talking, and the difference shows in what the
 * receiving window believes about itself — nothing about its notes column changes,
 * it is simply asked to look at a place.
 *
 * The passage travels *with* the request rather than as an id to look up. The
 * receiving window would have to fetch it, and could not place it before that
 * fetch landed; the sender already holds the row it is pointing at.
 */
export const ViewerEvent = {
  /** Stand on a saved strip: `ShowNoteRequest`. */
  ShowNote: "viewer:show-note",
  /** Put a pin on the reading line and ring it: `ShowAnnotationRequest`. */
  ShowAnnotation: "viewer:show-annotation",
} as const;

/**
 * Rust → main: a detached PDF viewer window is being dragged by its top bar.
 *
 * The coordinates are in the main window's CSS viewport pixels so the tab bar
 * can hit-test directly against its own DOM rects without another round trip.
 */
export const WindowDockEvent = {
  /** Cursor moved while dragging a detached viewer window past the drag threshold. */
  Move: "window-dock:move",
  /** Primary mouse button released after dragging a detached viewer window. */
  Drop: "window-dock:drop",
  /** The tracked drag ended without a drop (e.g. the dragged window closed). */
  Cancel: "window-dock:cancel",
} as const;

export type WindowDockPayload = {
  sourceLabel: string;
  documentId: number | null;
  filePath: string;
  documentName: string;
  clientX: number;
  clientY: number;
  moved: boolean;
};

/**
 * The part of a saved strip a reading band stands on.
 *
 * All a window needs to park the band: which row it is (so a resize writes back
 * to it rather than saving another), and where on which page. The note's writing
 * is not sent with it — the band shows the page, and the column reads the note
 * from the backend like any other card.
 */
export type StripBand = Pick<Note, "id" | "page_number" | "top" | "height" | "page_height">;

/** The part of a pin that says where it stands: its page and how far down it. */
export type AnnotationSpot = { id: number; page_number: number; y: number };

/**
 * viewer → viewer: stand on this strip. `filePath` is what the sender believed.
 *
 * The window that receives it answers the way a window *opened* on the note would:
 * the band over the strip, focus mode on, the page scrolled so the strip's centre
 * sits on the reading line. `showPassageInViewer` is what decides which window
 * gets it, and a window that is opened instead is given the same place by its own
 * `useReferenceViewer` pass — so the reader cannot tell which answer they got.
 */
export type ShowNoteRequest = { filePath: string; strip: StripBand };

/** viewer → viewer: show this pin. `filePath` is what the sender believed. */
export type ShowAnnotationRequest = { filePath: string; annotation: AnnotationSpot };

/** What the detached panel needs to render; `document === null` means no storable PDF. */
export type NotesContext = {
  document: { filePath: string; documentName: string; pageCount?: number } | null;
  /** True when a PDF is open but has no path (opened from bytes). */
  pathless: boolean;
  revealId: number | null;
  pendingEditId: number | null;
};

/** What a cache-stale announcement carries: who sent it, so it can skip itself. */
export type CacheStalePayload = { source: string };

/** notes → main: show this strip in a viewer window. */
export type OpenStripRequest = {
  filePath: string;
  strip: Note;
  /**
   * Whether the viewer that answers should also put the card on the column's line.
   *
   * Absent means yes, which is right for a press the column cannot see answered — the
   * answer lands beside it, in the viewer's own column. The popped-out column sends
   * `false`: the card it pressed is on screen, in that column, and the viewer's answer
   * would come back as a reveal that scrolls the column out from under the pointer
   * still on the picture.
   */
  placeCard?: boolean;
};

/**
 * The default this window is created with, before any size has been saved.
 * Matches the geometry module's floor, so a fresh window is always usable.
 */
const DEFAULT_NOTES_WIDTH = 380;
const DEFAULT_NOTES_HEIGHT = 760;

/** How far each additional reference window steps down and right, in px. */
const REFERENCE_CASCADE_PX = 26;
/** How many steps the cascade takes before the windows start sharing a corner. */
const MAX_REFERENCE_CASCADE = 3;
/** How large a reference viewer is, unless the display is smaller. */
const REFERENCE_VIEWER_WIDTH = 1100;
const REFERENCE_VIEWER_HEIGHT = 880;
/** Makes each reference viewer's label unique within a session. */
let referenceViewerSeq = 0;
/** Makes each File → Open in New Window unique within a session. */
let appWindowSeq = 0;
/** Set for the whole creation, so a shortcut and the menu cannot open two. */
let appWindowOpening = false;

/** The same size the main window is created with (`tauri.conf.json`). */
const APP_WINDOW_WIDTH = 1200;
const APP_WINDOW_HEIGHT = 860;

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function isNotesWindow(
  search: string = typeof window === "undefined" ? "" : window.location.search,
): boolean {
  return new URLSearchParams(search).get("view") === "notes";
}

/**
 * The label of the webview this code is running in.
 *
 * Read from Tauri's own metadata rather than from the URL, so a notes window
 * that was reloaded before its query string was parsed still knows what it is.
 * The URL is the fallback for the (impossible in the app) case of a webview with
 * no metadata, and it is what the unit tests exercise.
 */
export function currentLabel(): string {
  if (isTauri()) {
    try {
      return getCurrentWebviewWindow().label;
    } catch {
      // Fall through to the URL, which is always there.
    }
  }
  return isNotesWindow() ? NOTES_LABEL : MAIN_LABEL;
}

/**
 * The notes window that belongs to a viewer.
 *
 * The original window keeps the label `notes`. Every later copy of the app gets
 * its own, `notes-` plus that window's label, so popping the column out of one
 * does not replace the column another window already has open.
 */
export function notesWindowLabel(owner: string): string {
  return owner === MAIN_LABEL ? NOTES_LABEL : `notes-${owner}`;
}

/**
 * Which viewer a notes window reports back to.
 *
 * Read from the query string the window was created with. A missing owner is the
 * original window: that is the URL the first notes window has always had.
 */
export function notesOwnerLabel(search: string): string {
  const owner = new URLSearchParams(search).get("owner");
  return owner && owner.length > 0 ? owner : MAIN_LABEL;
}

export async function getNotesWindow(): Promise<WebviewWindow | null> {
  if (!isTauri()) return null;
  return WebviewWindow.getByLabel(notesWindowLabel(currentLabel()));
}

export async function getMainWindow(): Promise<WebviewWindow | null> {
  if (!isTauri()) return null;
  return WebviewWindow.getByLabel(MAIN_LABEL);
}

/**
 * Close the window the reader is looking at.
 *
 * The app menu belongs to the app, not to a window: an item's action runs in the
 * webview that installed the menu, which is the full window that came forward
 * last. That is not always the window in front — a notes column popped out, a
 * viewer opened on a passage and a document opened in a window of its own all
 * come forward without ever installing a menu — so "Close Window" asks which
 * window has the focus rather than assuming it is this one.
 *
 * A predefined `CloseWindow` item would answer the same question natively. This
 * app builds the item itself so the window's chord can be ⇧⌘W: ⌘W closes the PDF
 * tab on screen (`closeCommand.ts`), and that only works while no menu item
 * claims the key. A predefined item cannot be given another accelerator from the
 * webview.
 *
 * Returns whether a window was closed. Outside Tauri there is nothing to close.
 */
export async function closeFocusedWindow(): Promise<boolean> {
  if (!isTauri()) return false;
  const own = getCurrentWebviewWindow();
  const target = (await isFocused(own)) ? own : await firstFocusedWindow(own.label);
  if (!target) return false;
  try {
    await target.close();
    return true;
  } catch (cause) {
    // A window on its way out can refuse; nothing else is left to do about it.
    console.error(cause);
    return false;
  }
}

/** `isFocused`, answered false rather than thrown for a window that has gone. */
async function isFocused(win: WebviewWindow): Promise<boolean> {
  return win.isFocused().catch(() => false);
}

/** The one window other than `ownLabel` that has the focus, if any. */
async function firstFocusedWindow(ownLabel: string): Promise<WebviewWindow | null> {
  const windows = await WebviewWindow.getAll().catch(() => []);
  for (const win of windows) {
    if (win.label === ownLabel) continue;
    if (await isFocused(win)) return win;
  }
  return null;
}

/** Emit to one window by label; resolves without a bridge. */
export function emitToWindow<T>(label: string, event: string, payload: T): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  return emitTo(label, event, payload).catch((cause) => console.error(cause));
}

/**
 * Emit to the notes window that belongs to *this* viewer.
 *
 * A second copy of the app has its own notes window, so this must not always
 * be the original `notes` label.
 */
export function emitToNotes<T>(event: string, payload: T): Promise<void> {
  return emitToWindow(notesWindowLabel(currentLabel()), event, payload);
}

/** Emit to the main window only; resolves without a bridge. */
export function emitToMain<T>(event: string, payload: T): Promise<void> {
  return emitToWindow(MAIN_LABEL, event, payload);
}

/**
 * Tell every window that its cache may be stale.
 *
 * This is the whole cross-window protocol: a window that wrote something says so,
 * and the other windows refetch. Emitted to the app as a whole rather than to one
 * label, because the app has as many windows as the reader has notes open; the
 * `source` in the payload is how a window recognises its own announcement.
 *
 * With no other window open the emit lands nowhere, which costs nothing.
 */
export async function broadcastCacheStale(): Promise<void> {
  if (!isTauri()) return;
  try {
    await emit(NotesEvent.CacheStale, { source: currentLabel() } satisfies CacheStalePayload);
  } catch (cause) {
    // Losing one announcement only means the other windows are a refetch behind.
    console.error(cause);
  }
}

/**
 * `listen` that is safe under StrictMode's double mount: the returned cleanup is
 * synchronous, so `useEffect(() => subscribe(…), [])` cannot leak a listener
 * whose registration was still in flight when the effect was torn down.
 *
 * The listener is registered against *this* webview's label rather than
 * globally. `emitTo(label, …)` reaches global listeners too — Tauri matches any
 * `Any`-targeted listener irrespective of the event's target — so a global
 * listener in the main window would also hear the messages main sends to the
 * notes window.
 */
export function subscribe<T>(event: string, handler: (payload: T) => void): () => void {
  if (!isTauri()) return () => {};
  let cancelled = false;
  let unlisten: UnlistenFn | undefined;
  void listen<T>(event, (received) => handler(received.payload), {
    target: { kind: "AnyLabel", label: currentLabel() },
  }).then((fn) => {
    if (cancelled) fn();
    else unlisten = fn;
  });
  return () => {
    cancelled = true;
    unlisten?.();
  };
}

/**
 * Snapshot guard: this payload crosses a process boundary, so it is parsed
 * rather than trusted.
 */
export function parseNotesContext(value: unknown): NotesContext | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<NotesContext>;

  const document = (candidate as { document?: unknown }).document;
  let parsedDocument: NotesContext["document"] = null;
  if (document !== null) {
    // A missing `document` is not the same as the explicit `null` the main
    // window sends for "no storable PDF", so it fails the guard.
    if (!document || typeof document !== "object") return null;
    const { filePath, documentName, pageCount } = document as {
      filePath?: unknown;
      documentName?: unknown;
      pageCount?: unknown;
    };
    if (typeof filePath !== "string" || filePath.length === 0) return null;
    if (typeof documentName !== "string") return null;
    if (pageCount !== undefined && (typeof pageCount !== "number" || !Number.isFinite(pageCount))) {
      return null;
    }
    parsedDocument = { filePath, documentName, ...(pageCount === undefined ? {} : { pageCount }) };
  }

  if (typeof candidate.pathless !== "boolean") return null;
  if (!isOptionalId(candidate.revealId)) return null;
  if (!isOptionalId(candidate.pendingEditId)) return null;

  return {
    document: parsedDocument,
    pathless: candidate.pathless,
    revealId: candidate.revealId ?? null,
    pendingEditId: candidate.pendingEditId ?? null,
  };
}

function isOptionalId(value: unknown): value is number | null | undefined {
  if (value === null || value === undefined) return true;
  return typeof value === "number" && Number.isInteger(value);
}

/* ── The passage a viewer is asked to show ───────────────────────────────── */

/**
 * A passage request, parsed rather than trusted: it crosses a process boundary,
 * and a band parked from a malformed one would be a band in the wrong place.
 *
 * The receiving window also checks `filePath` against the document it has open —
 * the sender read the registry a moment ago, and a window can change documents in
 * between. A request for a document this window is not showing is dropped rather
 * than obeyed: parking a strip of another PDF would put the band on a page number
 * that means nothing here.
 */
export function parseShowNoteRequest(value: unknown): ShowNoteRequest | null {
  if (!value || typeof value !== "object") return null;
  const request = value as { filePath?: unknown; strip?: unknown };
  if (typeof request.filePath !== "string" || request.filePath.length === 0) return null;
  const strip = parseStripBand(request.strip);
  if (!strip) return null;
  return { filePath: request.filePath, strip };
}

export function parseShowAnnotationRequest(value: unknown): ShowAnnotationRequest | null {
  if (!value || typeof value !== "object") return null;
  const request = value as { filePath?: unknown; annotation?: unknown };
  if (typeof request.filePath !== "string" || request.filePath.length === 0) return null;
  const annotation = parseAnnotationSpot(request.annotation);
  if (!annotation) return null;
  return { filePath: request.filePath, annotation };
}

/** Parse a `window-dock:*` payload emitted by the Rust drag watcher. */
export function parseWindowDockPayload(value: unknown): WindowDockPayload | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<WindowDockPayload>;
  if (typeof candidate.sourceLabel !== "string" || candidate.sourceLabel.length === 0) return null;
  if (typeof candidate.filePath !== "string" || candidate.filePath.length === 0) return null;
  if (typeof candidate.documentName !== "string") return null;
  if (typeof candidate.clientX !== "number" || !Number.isFinite(candidate.clientX)) return null;
  if (typeof candidate.clientY !== "number" || !Number.isFinite(candidate.clientY)) return null;
  if (typeof candidate.moved !== "boolean") return null;
  const documentId = candidate.documentId ?? null;
  if (documentId !== null && !isPositiveInteger(documentId)) return null;
  return {
    sourceLabel: candidate.sourceLabel,
    documentId,
    filePath: candidate.filePath,
    documentName: candidate.documentName,
    clientX: candidate.clientX,
    clientY: candidate.clientY,
    moved: candidate.moved,
  };
}

/**
 * Start a native window drag that also reports cursor position relative to the
 * main window so dropping on the main window's PDF tab bar docks the document.
 */
export async function startDockableWindowDrag(document: {
  documentId: number | null;
  filePath: string;
  documentName: string;
}): Promise<void> {
  if (!isTauri()) return;
  await invoke("start_dockable_window_drag", { document });
}

/**
 * Collapse (make transparent) or restore a dragged subwindow while it hovers
 * inside the main window's PDF tab bar, without breaking the OS drag loop.
 */
export async function setDockDragCollapsed(label: string, collapsed: boolean): Promise<void> {
  if (!isTauri()) return;
  await invoke("set_dock_drag_collapsed", { label, collapsed }).catch((cause) => console.error(cause));
}

/** Close another webview window by its label, if it is still open. */
export async function closeWindowByLabel(label: string): Promise<void> {
  if (!isTauri()) return;
  const win = await WebviewWindow.getByLabel(label);
  if (!win) return;
  await win.close().catch((cause) => console.error(cause));
}

/** Bring this window to the front. */
export async function focusCurrentWindow(): Promise<void> {
  if (!isTauri()) return;
  await getCurrentWebviewWindow().setFocus().catch((cause) => console.error(cause));
}

/** Convert a CSS viewport point in this window to logical screen coordinates. */
export async function clientToScreenPoint(client: {
  x: number;
  y: number;
}): Promise<{ x: number; y: number } | null> {
  if (!isTauri()) return null;
  try {
    const win = getCurrentWebviewWindow();
    const [pos, scale] = await Promise.all([win.innerPosition(), win.scaleFactor()]);
    const origin = pos.toLogical(scale);
    return {
      x: Math.round(origin.x + client.x),
      y: Math.round(origin.y + client.y),
    };
  } catch (cause) {
    console.error(cause);
    return null;
  }
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function parseStripBand(value: unknown): StripBand | null {
  if (!value || typeof value !== "object") return null;
  const strip = value as Partial<StripBand>;
  const { id, page_number: page, top, height, page_height: pageHeight } = strip;
  if (!isPositiveInteger(id) || !isPositiveInteger(page)) return null;
  if (typeof top !== "number" || !Number.isFinite(top)) return null;
  if (typeof height !== "number" || !Number.isFinite(height)) return null;
  if (typeof pageHeight !== "number" || !Number.isFinite(pageHeight)) return null;
  return { id, page_number: page, top, height, page_height: pageHeight };
}

function parseAnnotationSpot(value: unknown): AnnotationSpot | null {
  if (!value || typeof value !== "object") return null;
  const spot = value as Partial<AnnotationSpot>;
  if (!isPositiveInteger(spot.id) || !isPositiveInteger(spot.page_number)) return null;
  if (typeof spot.y !== "number" || !Number.isFinite(spot.y)) return null;
  return { id: spot.id, page_number: spot.page_number, y: spot.y };
}

/** The options every "Notes of this PDF" window is created with. */
type NotesWindowOptions = ConstructorParameters<typeof WebviewWindow>[1];

function notesWindowOptions(url: string, rect: NotesWindowRect | null): NotesWindowOptions {
  return {
    // The same entry point as the main window; `main.tsx` picks the root from
    // the query string, so no second Vite page is needed.
    url,
    title: "Notes of this PDF",
    width: rect?.width ?? DEFAULT_NOTES_WIDTH,
    height: rect?.height ?? DEFAULT_NOTES_HEIGHT,
    // Omitting both is what centres the window on the first launch.
    ...(rect ? { x: rect.x, y: rect.y } : {}),
    minWidth: 280,
    minHeight: 320,
    titleBarStyle: "overlay",
    hiddenTitle: true,
    // Same as the main window: a notes card is not a link preview.
    allowLinkPreview: false,
    focus: true,
  };
}

/**
 * The window frame, for the platform that does not hand one over.
 *
 * Every window this module opens draws its own title strip
 * (`src/components/TitleBar.tsx`), so on Windows none of them can keep the
 * system caption. `decorations: false` is what removes it — and it is set here
 * rather than in `tauri.conf.json` because these windows are not in the config
 * at all: they are created on demand, by this file.
 *
 * It costs nothing on Windows 11: the window keeps `WS_THICKFRAME`, so DWM still
 * rounds the corners, still draws the drop shadow, and the resize borders still
 * answer the pointer. `shadow` is stated rather than left to its default because
 * an undecorated window is the only case where it changes anything, and the
 * frame `src-tauri/src/win32.rs` then finishes needs it set.
 *
 * macOS keeps its decorations — they are the traffic lights — and gets the
 * overlay title bar from the options each caller already passes.
 */
const WINDOW_CHROME: NotesWindowOptions = IS_WINDOWS
  ? { decorations: false, shadow: true }
  : {};

/** Create a webview window and wait until the OS has it. */
async function createNotesWindow(label: string, options: NotesWindowOptions): Promise<WebviewWindow> {
  // The chrome last: a caller states what its window *is*, and the frame it
  // wears is not one of those choices.
  const win = new WebviewWindow(label, { ...options, ...WINDOW_CHROME });

  await new Promise<void>((resolve, reject) => {
    void win.once("tauri://created", () => resolve());
    void win.once("tauri://error", (event) => {
      reject(new Error(typeof event.payload === "string" ? event.payload : "could not create the notes window"));
    });
  });

  return win;
}

/**
 * Create (or re-focus) the "Notes of this PDF" window.
 *
 * It is not in `tauri.conf.json`: it exists only while the reader wants it
 * popped out, and it is created on demand so a session that never detaches never
 * pays for a second webview. The geometry is the last one this module saved.
 */
export async function openNotesWindow(rect: NotesWindowRect | null): Promise<WebviewWindow> {
  const owner = currentLabel();
  const label = notesWindowLabel(owner);
  const existing = await WebviewWindow.getByLabel(label);
  if (existing) {
    await existing.setFocus();
    return existing;
  }
  const query = new URLSearchParams({ view: "notes", owner });
  return createNotesWindow(label, notesWindowOptions(`index.html?${query.toString()}`, rect));
}

/**
 * Where a new window sits so it is not exactly on top of the previous one.
 *
 * `occupied` is how many steps down and right it takes: a reference's first
 * window uses 0 and opens centred, and each one after steps. A new copy of the
 * app counts the original window too, so the first copy is already one step over.
 */
function cascadedOrigin(
  occupied: number,
  width: number,
  height: number,
): { x: number; y: number; width: number; height: number } {
  const step = Math.min(occupied, MAX_REFERENCE_CASCADE) * REFERENCE_CASCADE_PX;
  const screen = {
    width: window.screen?.availWidth || 1440,
    height: window.screen?.availHeight || 900,
  };
  return {
    width,
    height,
    x: Math.round((screen.width - width) / 2) + step,
    y: Math.round((screen.height - height) / 2) + step,
  };
}

/**
 * Open another full copy of the app.
 *
 * This is File → Open in New Window (⌘N). The Dock's right-click item of the
 * same name opens this same window; that item is built in Rust (`dock_menu.rs`),
 * and the size and cascade step here are the ones that file uses.
 *
 * It is the same kind of window a note reference opens — another webview running
 * this app, with its own pages and its own store — without the reference's
 * document. A reference window is opened *on a note*. This one starts where the
 * app starts, and closing the original window leaves it up.
 *
 * The guard is synchronous on purpose: a second press while the window is still
 * being created would otherwise open two.
 */
export async function openAppWindow(): Promise<void> {
  if (!isTauri() || appWindowOpening) return;
  appWindowOpening = true;
  try {
    appWindowSeq += 1;
    const label = `${APP_WINDOW_PREFIX}${Date.now().toString(36)}-${appWindowSeq}`;
    const open = (await WebviewWindow.getAll()).filter((win) =>
      win.label.startsWith(APP_WINDOW_PREFIX),
    ).length;
    const screen = {
      width: window.screen?.availWidth || 1440,
      height: window.screen?.availHeight || 900,
    };
    const frame = cascadedOrigin(
      open + 1,
      Math.min(APP_WINDOW_WIDTH, Math.round(screen.width * 0.92)),
      Math.min(APP_WINDOW_HEIGHT, Math.round(screen.height * 0.9)),
    );
    await createNotesWindow(label, {
      url: "index.html",
      title: "PDF Focus Viewer",
      ...frame,
      minWidth: 720,
      minHeight: 480,
      titleBarStyle: "overlay",
      hiddenTitle: true,
      allowLinkPreview: false,
      focus: true,
    });
  } finally {
    appWindowOpening = false;
  }
}

/**
 * Open a viewer window on a passage.
 *
 * This is the last step of a note or pin click: the window itself. It is *not* the
 * first — a click asks the windows that are already up first
 * (`showPassageInViewer`), and only one that finds no window with that document gets
 * here.
 *
 * The new window shows the document the passage belongs to, standing on it: the
 * reading strip parked on a note's band, or the page scrolled to a pin's point. It
 * opens in single page mode with the notes column folded — the passage is one page,
 * and the column is a click away rather than already open. Every other window is left
 * exactly where the reader had it.
 *
 * The labels are unique, so nothing collides and nothing is silently focused
 * instead of opened; whether a second window on the same document is wanted is decided
 * by the caller, from the registry, not here.
 */
export async function openReferenceViewerWindow(request: {
  filePath: string;
  noteId?: number;
  /**
   * The annotation to open on instead of a note. A window names one at most: the
   * two are different answers to "where in this PDF", and the query string says
   * which one it was.
   */
  annotationId?: number;
}): Promise<void> {
  if (!isTauri()) return;

  referenceViewerSeq += 1;
  const label = `${REFERENCE_VIEWER_PREFIX}${Date.now().toString(36)}-${referenceViewerSeq}`;
  const query = new URLSearchParams({ view: "viewer", document: request.filePath });
  if (request.annotationId !== undefined) query.set("annotation", String(request.annotationId));
  else if (request.noteId !== undefined) query.set("note", String(request.noteId));

  // A window per reference is only useful while the reader can still see where
  // one ends and the next begins: each one steps down and right from the last,
  // up to a point, instead of opening exactly on top of it.
  const open = (await WebviewWindow.getAll()).filter((win) =>
    win.label.startsWith(REFERENCE_VIEWER_PREFIX),
  ).length;
  const screen = {
    width: window.screen?.availWidth || 1440,
    height: window.screen?.availHeight || 900,
  };
  const frame = cascadedOrigin(
    open,
    Math.min(REFERENCE_VIEWER_WIDTH, Math.round(screen.width * 0.72)),
    Math.min(REFERENCE_VIEWER_HEIGHT, Math.round(screen.height * 0.85)),
  );

  await createNotesWindow(label, {
    url: `index.html?${query.toString()}`,
    title: "PDF Focus Viewer",
    ...frame,
    minWidth: 480,
    minHeight: 420,
    titleBarStyle: "overlay",
    hiddenTitle: true,
    // Same as the main window: a note is not a link preview.
    allowLinkPreview: false,
    focus: true,
  });
}

/* ── The window that already has the document ─────────────────────────────── */

/**
 * Publish the document this window is showing, or that it is showing none.
 *
 * Called by every viewer window whenever its document changes, which is what
 * makes the registry (`openViewers.ts`) a picture of the app rather than of the
 * window that happened to be asked. `null` withdraws this window's line — the
 * reader closed the document but kept the window.
 *
 * The pruning that follows is opportunistic: a window that was closed cannot
 * withdraw its own line, and opening a document is the moment the app knows what
 * windows it has, so that is when the dead ones are swept. It is fired and
 * forgotten — a failed sweep costs a stale line, not the publish.
 */
export function publishViewerDocument(filePath: string | null): void {
  if (!isTauri()) return;
  const label = currentLabel();
  if (filePath === null) {
    withdrawViewer(label);
    return;
  }
  recordViewer(label, filePath, Date.now());
  void (async () => {
    const live = (await WebviewWindow.getAll()).map((win) => win.label);
    pruneViewers(live);
  })().catch((cause) => console.error(cause));
}

/**
 * What a click on a passage should do: show it here, hand it to a subwindow, or
 * open one.
 *
 * The rule is `referencePlacement`'s, in `openViewers.ts` — one function for both
 * kinds of reference, so a note and a pin are never answered differently. What
 * this adds is the facts: which window this is and what it has open, every
 * window's published document, and which of those labels Tauri still has.
 *
 * The only windows that may answer are **viewer subwindows** — the ones this app
 * opened beside another to show a PDF (`viewer-note-…`, `viewer-doc-…`). They are
 * one per document: a click for a PDF that one of them has open moves that window
 * onto the passage rather than stacking a second window on the same file.
 *
 * Every *original* window is excluded: the main one, a full copy and the notes
 * column read beside a passage rather than being moved by it, and they may hold
 * the same PDF as a subwindow at the same time. So a click made in one of them
 * resolves to the subwindow that has the document, or to a new one — never to the
 * window the reader clicked in.
 *
 * `selfMayAnswer` is what lets the clicked window answer: a passage whose document is
 * the one in front of the reader is shown there, instead of in a subwindow that
 * happens to have the same file. A list read *beside* a page passes it — a card in
 * the column of the open PDF, a nested note inside one — so all of those are
 * answered by the same rule. A host that is not reading beside the page leaves it
 * off: the Library tab, which is a place to browse the library rather than the
 * document on screen, always has a passage shown away from itself (see
 * `showPassageInViewer`).
 *
 * A failure reads as "open one": that is the safe answer, and it is what this app
 * did before there was a registry at all.
 */
export async function referencePlacementFor(
  filePath: string,
  selfPath: string | null,
  options: { selfMayAnswer?: boolean } = {},
): Promise<ReferencePlacement> {
  if (!isTauri()) return { kind: "open" };
  try {
    const live = (await WebviewWindow.getAll()).map((win) => win.label);
    return referencePlacement({
      filePath,
      self: { label: currentLabel(), filePath: selfPath },
      viewers: listViewers(),
      live,
      // Everything that is not a viewer subwindow: the original windows, which are
      // allowed to hold the same PDF as a subwindow and are never moved by a click.
      exclude: [...originalWindowLabels(live), MAIN_LABEL],
      selfMayAnswer: options.selfMayAnswer === true,
    });
  } catch (cause) {
    console.error(cause);
    return { kind: "open" };
  }
}

/**
 * Is this the label of a viewer subwindow: one the app opened *beside* another
 * window to show a document in?
 *
 * These are the windows a passage can be handed to, and the ones that are never
 * duplicated: one per PDF. Everything else — the main window, a full copy of the
 * app, the popped-out notes column — is an original window: it reads beside a
 * passage, so it is never told to stand on one, and it may hold the same PDF as a
 * subwindow at the same time.
 */
export function isViewerSubwindowLabel(label: string): boolean {
  return label.startsWith(REFERENCE_VIEWER_PREFIX) || label.startsWith(DOCUMENT_VIEWER_PREFIX);
}

/**
 * The windows a passage may not be handed to: every one that is not a viewer
 * subwindow.
 *
 * The main window, a full copy of the app and the popped-out notes column are
 * *original* windows — the reader's own places to read, which a note click must not
 * move out from under them. Read off the live labels rather than listed by prefix,
 * so a window kind added later is an original unless it is explicitly one of the two
 * subwindow families.
 */
export function originalWindowLabels(live: readonly string[]): string[] {
  return live.filter((label) => !isViewerSubwindowLabel(label));
}

/**
 * Ask one window to show a passage, and bring it forward.
 *
 * Resolves `false` when that window is gone — the registry said it had the
 * document, and it closed between that read and this call — which is the one case
 * where the caller still has to open a window. Coming forward matters as much as
 * the passage: the click happened in another window, and a band that moves behind
 * it looks like nothing happened.
 *
 * The registry line is touched here rather than in the receiving window, because
 * this is the moment the choice was made: the window that answers is the window
 * the next click should find.
 */
async function askViewerWindow<T>(label: string, event: string, request: T): Promise<boolean> {
  if (!isTauri()) return false;
  const win = await WebviewWindow.getByLabel(label);
  if (!win) return false;
  try {
    await win.setFocus();
  } catch (cause) {
    // Destroyed in the meantime: the caller opens a window instead.
    console.error(cause);
    return false;
  }
  touchViewer(label, Date.now());
  await emitToWindow(label, event, request);
  return true;
}

/** Stand a window on a note. `false` means open one instead. */
export function showNoteInViewerWindow(
  label: string,
  request: ShowNoteRequest,
): Promise<boolean> {
  return askViewerWindow(label, ViewerEvent.ShowNote, request);
}

/** The same for a pin: the window is brought forward, then its point put on the line. */
export function showAnnotationInViewerWindow(
  label: string,
  request: ShowAnnotationRequest,
): Promise<boolean> {
  return askViewerWindow(label, ViewerEvent.ShowAnnotation, request);
}

/**
 * Where a passage's click was answered.
 *
 * - `here` — the window the click came from has the passage's document, so the passage
 *   is shown in it. That is the ordinary case for the notes column of a PDF the reader
 *   is looking at, for a nested note or pin pointing into the same document, and for
 *   the Library listing the document already on screen.
 * - `shown` — a viewer subwindow that has that document was told to stand on the
 *   passage, and brought forward.
 * - `opened` — no window had the document, so one was opened on the passage.
 * - `failed` — no window could be opened. Outside Tauri there is no second window at
 *   all, and the caller falls back to reading the passage where it is.
 */
export type PassageOutcome = "here" | "shown" | "opened" | "failed";

/** The document a note or a pin belongs to, as this app knows it. */
export type PassageDocument = {
  /** Its library path, as the backend stores it. */
  filePath: string;
  /**
   * The row's id, when the caller has it.
   *
   * The id is what says "the same document": two paths can name one file (a legacy
   * path upgraded to its library copy, a normalisation difference), and a passage of
   * the file already on screen belongs on that screen. Null falls back to the path.
   */
  id: number | null;
};

/** What a passage is: a note's band, or a pin's point on a page. */
export type PassageTarget =
  | { kind: "note"; strip: StripBand }
  | { kind: "annotation"; annotation: AnnotationSpot };

/**
 * Do these two name the same document?
 *
 * Either answer is enough: the same path, or the same row id. The path is what a window
 * is literally showing; the id is what survives the one case the path cannot cover —
 * a legacy path upgraded to its library copy during the open, and a window that has
 * only just opened the file and has no row id yet.
 */
export function samePassageDocument(
  passage: PassageDocument,
  self: { filePath: string | null; id: number | null },
): boolean {
  // The path first: a window holding that file is showing that document, whatever row
  // it was filed under. The id then covers the paths that differ for one file — a
  // legacy path upgraded to its library copy during the open is the everyday case.
  if (self.filePath != null && self.filePath === passage.filePath) return true;
  return passage.id != null && self.id != null && passage.id === self.id;
}

/**
 * Show a passage where its document already is.
 *
 * A note *preview* — the page picture on a card, in the Library's strips pane, in
 * the docked column or in the popped-out column — a `[note:<id>]` reference nested
 * inside another note, and an `[annotation:<id>]` reference nested in a note or in a
 * pin all come through here, and they all follow one rule, the document's:
 *
 * - **The document on screen here** — the passage is shown in this window, which is
 *   the answer a list read *beside* the page wants: a card in the column of the PDF
 *   being read does that, and so does a nested note or pin that points into the same
 *   document. It is only an answer where the host says so (`selfMayAnswer`).
 * - **A document a subwindow has** — that window is told to stand on the passage and
 *   brought forward. Subwindows are one per document, so following several passages
 *   into one PDF stays in one window instead of gathering a window per click.
 * - **A document nobody has** — one window is opened on the passage.
 *
 * `selfMayAnswer: false` is the Library tab's answer, and it is the same for a
 * note, for a nested note inside one and for the pin a chip in one names: browsing
 * the library is not reading the document in the window, so a click there is shown
 * *beside* the tab rather than taking the tab away to the PDF view. The document in
 * front of the reader is not an answer then — not even for a passage of it, which
 * would otherwise pull the reader out of the Library and look exactly like the
 * gestures disagreeing.
 *
 * A **subwindow** is the one exception, and it is not really one: a subwindow that
 * has the document *is* that document's window, so a click made inside its Library
 * is answered by raising it and standing on the passage. Excluding it would open a
 * second window on the same PDF, and a PDF is never given two.
 *
 * The read and the creation are two moments, so the registry is asked again right
 * before opening: a click that lands while a window is being created for the same
 * document finds it rather than stacking another on the same file.
 */
export async function showPassageInViewer(request: {
  /** The document the passage belongs to. */
  document: PassageDocument;
  /** What the window that made the request is showing. */
  self: { filePath: string | null; id: number | null };
  target: PassageTarget;
  /**
   * Whether the window the click came from may show the passage itself.
   *
   * Default true, the list-beside-the-page answer. The Library passes false so a
   * click there opens a window of its own whatever document the click names — with
   * the subwindow exception described above, so a PDF never ends up with two.
   */
  selfMayAnswer?: boolean;
}): Promise<PassageOutcome> {
  if (!isTauri()) return "failed";
  const { document, target } = request;
  // Whether this window may answer its own click: the host's say-so, or being one of
  // the document's subwindows. A subwindow is one per document, so a click made
  // inside one raises that window and stands on the passage instead of opening a
  // second on the same file.
  const selfAnswers = request.selfMayAnswer !== false || isViewerSubwindowLabel(currentLabel());
  // The document in front of the reader is the answer, before any window is asked:
  // this is the ordinary case for a column of the open PDF, and the one the registry
  // could only guess at (a path can differ from the one the window opened). A host
  // that must not answer its own click skips it and asks the registry for another
  // window — or for one to be opened.
  if (selfAnswers && samePassageDocument(document, request.self)) return "here";

  const showNote: ShowNoteRequest | null =
    target.kind === "note" ? { filePath: document.filePath, strip: target.strip } : null;
  const showAnnotation: ShowAnnotationRequest | null =
    target.kind === "annotation"
      ? { filePath: document.filePath, annotation: target.annotation }
      : null;
  const send = (label: string): Promise<boolean> =>
    showNote
      ? showNoteInViewerWindow(label, showNote)
      : showAnnotationInViewerWindow(label, showAnnotation!);

  const placement = await referencePlacementFor(document.filePath, request.self.filePath, {
    selfMayAnswer: selfAnswers,
  });
  if (placement.kind === "window" && (await send(placement.label))) return "shown";

  // The window the registry named can have closed between the read and the message,
  // and another click can have opened one for this document meanwhile. One more look
  // settles both, and either way no document ends up with two subwindows.
  const again = await referencePlacementFor(document.filePath, request.self.filePath, {
    selfMayAnswer: selfAnswers,
  });
  if (again.kind === "window" && (await send(again.label))) return "shown";

  try {
    await openReferenceViewerWindow(
      target.kind === "note"
        ? { filePath: document.filePath, noteId: target.strip.id }
        : { filePath: document.filePath, annotationId: target.annotation.id },
    );
    return "opened";
  } catch (cause) {
    console.error(cause);
    return "failed";
  }
}

/**
 * Open a document in a viewer window of its own.
 *
 * This is the documents column's "Open PDF in new window": the app's own viewer
 * on that document, with the page, the rail, zoom and focus mode, while the
 * window the reader was in keeps whatever it had open. They asked for a second
 * place to read the same file, so the notes column starts where the main
 * window's does — folded — rather than on the notes of a passage nobody named.
 *
 * One window per document rather than one per click: the label is the document's
 * id, so asking for a PDF that already has a window raises that window instead of
 * stacking a second identical one. A closed window is gone from the label list,
 * so the next request opens a fresh one.
 */
export async function openDocumentViewerWindow(request: {
  /** The library row the window is for; its id is the window's label. */
  documentId: number;
  filePath: string;
  /** Shown in the OS window list, which is how two of these are told apart. */
  documentName: string;
  /** Optional logical screen coordinates where a dragged tab was released. */
  dropPoint?: { x: number; y: number };
  /** Initial top-level view (`"pdf"` by default, or `"library"` for a torn-off Library tab). */
  initialView?: "pdf" | "library";
}): Promise<void> {
  if (!isTauri()) return;

  const isLibrary = request.initialView === "library";
  const prefix = isLibrary ? LIBRARY_VIEWER_PREFIX : DOCUMENT_VIEWER_PREFIX;
  const label = `${prefix}${request.documentId}`;
  const existing = await WebviewWindow.getByLabel(label);
  if (existing) {
    await existing.setFocus();
    return;
  }

  // No `note` in the query string: this window is about the document, which is
  // what `parseViewerRequest` reads as "nothing to park".
  const query = new URLSearchParams({ view: "viewer", document: request.filePath });
  if (isLibrary) {
    query.set("tab", "library");
    query.set("documentId", String(request.documentId));
  }

  // A reader who opens several documents gets a cascade, so each new window is
  // reachable instead of landing exactly on the last one. When a tab was dragged
  // out of the strip, place the new window's titlebar under the drop point.
  const open = (await WebviewWindow.getAll()).filter(
    (win) =>
      win.label.startsWith(DOCUMENT_VIEWER_PREFIX) ||
      win.label.startsWith(LIBRARY_VIEWER_PREFIX),
  ).length;
  const screen = {
    width: window.screen?.availWidth || 1440,
    height: window.screen?.availHeight || 900,
  };
  const width = Math.min(APP_WINDOW_WIDTH, Math.round(screen.width * 0.82));
  const height = Math.min(APP_WINDOW_HEIGHT, Math.round(screen.height * 0.9));
  const frame =
    request.dropPoint &&
    Number.isFinite(request.dropPoint.x) &&
    Number.isFinite(request.dropPoint.y)
      ? {
          width,
          height,
          x: Math.round(request.dropPoint.x - width / 2),
          y: Math.round(request.dropPoint.y - 18),
        }
      : cascadedOrigin(open, width, height);

  await createNotesWindow(label, {
    url: `index.html?${query.toString()}`,
    title: request.documentName || "PDF Focus Viewer",
    ...frame,
    minWidth: 720,
    minHeight: 480,
    titleBarStyle: "overlay",
    hiddenTitle: true,
    // Same as the main window: a document is not a link preview.
    allowLinkPreview: false,
    focus: true,
  });
}
