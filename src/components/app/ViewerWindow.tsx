/**
 * The viewer window: everything a window of this app is, once there is a document
 * to show or a library to browse.
 *
 * This is the container the slices were built for. Its chrome no longer receives
 * state — the toolbar, the rail, the notes column, the event log and the overlays
 * each read the field they draw from the store, and the moves they make come from
 * `viewerCommands` — so what is left here is the part that genuinely has to be in
 * one place: the document session (a pdf.js object graph, which cannot be
 * serialised), the geometry measured from the DOM (the band, the scroll anchor,
 * the page under the pointer), and the effects that keep those two in step with
 * the store.
 *
 * That is still a lot of behaviour for one component, and the slices mark where it
 * should be cut next: a document session (`usePdfDocumentSession`, writing
 * documentSlice), a band controller (`useBand`, writing viewerSlice), an annotation
 * controller (writing the annotation state), and a strip-save controller. Each of
 * those already reads and writes one slice, so each can move out without the
 * others changing.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "../../App.css";
import { TitleBar, type AppTab } from "../../components/TitleBar";
import { NO_ANNOTATIONS } from "../../components/pdf-page/PdfPageView";
import { useWindowChromeInset } from "../../useWindowChromeInset";
import { usePdfDropTarget } from "../../usePdfDropTarget";
import { useOpenedFiles } from "../../useOpenedFiles";
import { useViewerShortcuts } from "../../useViewerShortcuts";
import { usePlaceRestore } from "../../components/pdf-page/usePlaceRestore";
import { useScrollAnchor, type ZoomAnchor } from "../../components/pdf-page/useScrollAnchor";
import { useAppMenu, type AppMenuCommands } from "../../useAppMenu";
import { useDocumentTitle } from "../../useDocumentTitle";
import { useViewerPrefs } from "../../useViewerPrefs";
import { useDockedColumnWidth } from "../../useDockedColumnWidth";
import { clamp } from "../../clamp";
import { closedByCommandW } from "../../closeCommand";
import {
  contentLockAtPoint,
  pageElementAtPoint,
  pagePointAt,
  stageYFromContentLock,
  type ContentLock,
} from "../../pdfPageGeometry";
import { NotesColumn } from "../../components/notes/NotesColumn";
import { PdfToolbar } from "../../components/toolbar/PdfToolbar";
import {
  ViewerCommandsProvider,
  type ViewerCommands,
} from "../../components/app/viewerCommands";
import { PDFThumbnailRail } from "../thumbs/PDFThumbnailRail";
import { PdfDocumentsPanel } from "../documents/PdfDocumentsPanel";
import { PdfTabBar } from "../tabs/PdfTabBar";
import { useWindowTabDock } from "../tabs/useWindowTabDock";
import { LibraryTab } from "../../components/library/LibraryTab";
import { ViewerStage } from "../../components/stage/ViewerStage";
import { useHighlightPenSession } from "../../components/highlight/useHighlightPenSession";
import { useMenuDismiss } from "../../components/stage/useMenuDismiss";
import { useSaveToast } from "../../components/app/useSaveToast";
import { useNotesWindowBridge } from "../../components/notes/useNotesWindowBridge";
import { useNotesWindow } from "../../components/notes/useNotesWindow";
import { usePinGesture, type AnnotationDrag, type AnnotationPress } from "../../components/annotation/usePinGesture";
import { usePdfSearch } from "../../components/search/usePdfSearch";
import { searchCleared } from "../../store/slices/searchSlice";
import { useScrollerPlace } from "../../components/pdf-page/useScrollerPlace";
import { useNotesScrollPlace } from "../../components/notes/useNotesScrollPlace";
import { usePdfDocumentSession } from "../../components/pdf-page/usePdfDocumentSession";
import { useBandLayout, type DragLock } from "../../components/stage/useBandLayout";
import { useSavedStripStanding } from "../../components/stage/useSavedStripStanding";
import { useSelectionGuard } from "../../components/stage/useSelectionGuard";
import { useAnnotationLifecycle } from "../../components/annotation/useAnnotationLifecycle";
import { AnnotationMarkdownDialog } from "../../components/annotation/AnnotationMarkdownDialog";
import { useReferenceViewer } from "../../components/app/useReferenceViewer";
import { useStageZoom } from "../../components/stage/useStageZoom";
import { createTransientZoom, type TransientZoom } from "../../components/stage/createTransientZoom";
import { SaveToast } from "../../components/app/SaveToast";
import { PdfDropVeil } from "../../components/app/PdfDropVeil";
import { PdfFileInput } from "../../components/app/PdfFileInput";
import { EventLogPanel } from "../../components/EventLogPanel";
import {
  DEFAULT_NOTES_PANEL,
  MIN_NOTES_PANEL,
  maxNotesPanelWidth,
  resolveNotesPanelDrag,
  restoredNotesPanelWidth,
} from "../../notesPanel";
import {
  DEFAULT_EVENT_LOG_PANEL,
  MIN_EVENT_LOG_PANEL,
  maxEventLogPanelWidth,
  resolveEventLogPanelDrag,
  restoredEventLogPanelWidth,
} from "../../eventLogPanel";

import { fileNameFromPath, type PdfLinkActions } from "../../pdf";
import { resolvePdfLinkDestination } from "../../pdfLinks";
import { openExternalLink } from "../../markdown/links";
import { findParagraphAt, paragraphBoxesFromTextLayer } from "../../paragraph";

import { placeStripPoint, STRIP_LINE_FRACTION, type StripPlacement } from "../../stripLine";
import { bandPlacement, bandSnapshot } from "../../scrollBand";
import { maxStripHeightPt, stripSelectBand } from "../../stripSelect";
import { zoomAnchorInArea } from "../../zoomAnchor";
import {
  fitZoom,
  pageHoleSpan,
  spreadStart,
  type PageLayout,
} from "../../pageLayout";
import { endDragOnBlur } from "../../windowDrag";
import {
  closedByEscape,
  type EscapeLayer,
} from "../../escapeDismiss";
import { dropRecent, loadPrefs, rememberPage, type RecentDoc } from "../../prefs";

import { useHistoryShortcuts } from "../../useHistoryShortcuts";
import { deletedOpenDocument } from "../../deletedOpenDocument";
import type {
  Annotation,
  AnnotationWithDocument,
  Note,
  NoteWithDocument,
  PdfDocumentListItem,
  PdfDocumentWithNotes,
} from "../../types/dto";
import { apiErrorMessage } from "../../store/api/baseApi";
import { noteApi } from "../../store/api/noteApi";
import { annotationApi } from "../../store/api/annotationApi";
import { pdfDocumentApi } from "../../store/api/pdfDocumentApi";
import { appStateApi } from "../../store/api/appStateApi";
import { useAppDispatch, useAppSelector } from "../../store/hooks";
import {
  dropVeilChanged,
  errorReported,
  recentsRestored,
  selectBusy,
  selectDocumentPath,
  selectRecents,
} from "../../store/slices/documentSlice";
import {
  eventLogOpened,
  eventLogToggled,
  notesDetachedChanged,
  notesPanelOpened,
  pendingEditChanged,
  selectEventLogOpen,
  selectNotesDetached,
  selectNotesOpen,
  selectPendingEditId,
  selectRevealStripId,
  selectToast,
  stripMarked,
  stripRevealed,
  toastShown,
} from "../../store/slices/panelsSlice";
import {
  DEFAULT_BLUR,
  DEFAULT_STRIP,
  FALLBACK_MAX_STRIP,
  MIN_STRIP,
  annotationToolArmed,
  annotationToolToggled,
  documentsPanelOpened,
  focusModeChanged,
  highlightBrushChanged,
  highlightModeSet,
  highlightPenToggled,
  layoutChanged,
  pageShown,
  railToggled,
  selectViewer,
  stripHeightChanged,
  viewShown,
  zoomChanged,
} from "../../store/slices/viewerSlice";
import {
  selectActivePdfTab,
  selectClosedPdfIds,
  tabActivated,
  tabClosed,
  tabDetached,
  tabForgotten,
  tabInsertedAt,
  tabLabelsSynced,
  tabsOpened,
} from "../../store/slices/pdfTabsSlice";
import {
  libraryTabActivated,
  libraryTabClosed,
  libraryTabDetached,
  libraryTabForgotten,
  libraryTabInsertedAt,
  libraryTabLabelsSynced,
  libraryTabsOpened,
  libraryTabsRestored,
  selectActiveLibraryTab,
  selectActiveLibraryTabId,
  selectClosedLibraryIds,
} from "../../store/slices/libraryTabsSlice";
import { store } from "../../store/store";
import {
  activePdfScrollBand,
  activePdfScrollNotes,
  activePdfScrollOffset,
  goToNextPdfScroll,
  goToPreviousPdfScroll,
  recordPdfScrollPosition,
  settleActivePdfScroll,
  type PdfScrollBand,
} from "../../store/slices/appSlice";
import { parseViewerRequest } from "../../viewerRequest";
import {
  DOCUMENT_VIEWER_PREFIX,
  LIBRARY_VIEWER_PREFIX,
  ViewerEvent,
  clientToScreenPoint,
  closeFocusedWindow,
  closeWindowByLabel,
  currentLabel,
  focusCurrentWindow,
  isTauri,
  openAppWindow,
  openDocumentViewerWindow,
  parseShowAnnotationRequest,
  parseShowNoteRequest,
  publishViewerDocument,
  showPassageInViewer,
  subscribe,
  type AnnotationSpot,
  type NotesContext,
  type PassageDocument,
  type PassageOutcome,
  type PassageTarget,
  type ShowAnnotationRequest,
  type StripBand,
  type WindowDockPayload,
} from "../../windowBridge";
import { savedStripGeometry } from "../../stripAnchor";
import { STRIP_STEP, stripScreenPx } from "../../stripMetrics";
import { brushUnderPoint } from "../../textBrush";
import { readingHoleTakesContextMenu } from "../../stripMenuHit";
import { copyTextToClipboard } from "../../clipboard";
import { annotationReferenceMarkdown } from "../../annotationReference";
import {
  annotationFontPt,
  annotationPageBoxes,
  clampAnnotationPoint,
  type PageAnnotation,
} from "../../annotation";
import {
  highlightSessionId,
  parseDocumentHighlights,
  serializeDocumentHighlights,
  subscribeHighlightSession,
  type DocumentHighlight,
  type PagePoint,
  type StripHighlight,
} from "../../stripHighlight";
import { badgedStrips } from "../../stripRemark";
import { MAX_ZOOM, MIN_ZOOM } from "../../viewerLimits";
import { NO_PAN, type PanPoint } from "../../zoomPan";

const APP_TITLE = "PDF Focus Viewer";

/**
 * How much wider a double-click opens the band than the paragraph's own box, in
 * points: three quarters of a `]` step — a hair of air above and below. The tight
 * box and the two-press band were both measured wrong by eye; this is the middle
 * the two agreed on. Nudging it open was the first thing a reader did, so the
 * opening is built in.
 */
const DOUBLE_CLICK_SLACK = STRIP_STEP * 0.75;
/**
 * How long a note badge's click waits before it opens the notes column.
 *
 * One control, two actions: a click shows the note, a double-click puts the
 * strip on the page. A double-click arrives as two clicks followed by a
 * `dblclick`, so the first click cannot act immediately — it waits this long, and
 * the second press drops it. Short enough to feel like a click, long enough for
 * the system's own double-click interval to fit in it.
 */
const REMARK_CLICK_DELAY_MS = 240;

const initialPrefs = loadPrefs();

const PDF_PEN_SESSION = 0;




export function ViewerWindow() {
  const stageRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  /** Mounted `.scroller` element per open PDF key (`null` for the empty pane). */
  const scrollersByKeyRef = useRef(new Map<string | null, HTMLDivElement>());
  const activeKeyRef = useRef<string | null>(null);
  const registerScroller = useCallback((key: string | null, node: HTMLDivElement | null) => {
    if (node) scrollersByKeyRef.current.set(key, node);
    else scrollersByKeyRef.current.delete(key);
    if (key === activeKeyRef.current) {
      scrollerRef.current = node;
    }
  }, []);
  const tabBarRef = useRef<HTMLDivElement | null>(null);
  const libraryTabBarRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const focusOverlayRef = useRef<HTMLDivElement>(null);
  /** The area a `⌘`-drag is choosing, drawn over the veil; see `startStripSelect`. */
  const stripSelectRef = useRef<HTMLDivElement>(null);
  const parkedCenterYRef = useRef<number | null>(null);
  const contentLockRef = useRef<ContentLock | null>(null);
  /**
   * The saved strip the band stands for, as the layout passes read it.
   *
   * It is a render value (`displayStripId`), but a scroll mark records it long
   * after the render that set it, so the newest is kept here.
   */
  const displayStripIdRef = useRef<number | null>(null);
  /**
   * The band's layout pass, for the moves that run before it exists.
   *
   * A history step is written above the band's own hook — it is a viewer command,
   * and the band is laid out further down — so the pass is read through here
   * instead of being reordered into a tangle of forward references.
   */
  const layoutOverlaysRef = useRef<() => void>(() => { });
  const dragLockRef = useRef<DragLock | null>(null);
  const zoomRef = useRef(1);
  const stripHeightRef = useRef(DEFAULT_STRIP);
  const stripBlurRef = useRef(DEFAULT_BLUR);
  const cursorRef = useRef<{ x: number; y: number } | null>(null);
  const jumpingToPage = useRef<number | null>(null);
  /**
   * Until when a page restore owns the scroll, in epoch ms — `0` when none does.
   *
   * Published to the place-keeping corrections, which stand down while it is live
   * (`usePlaceRestore`, `useScrollAnchor`).
   */
  const restoreHoldUntil = useRef(0);
  /**
   * The offset the page column carries when the scroller cannot move far enough to
   * hold the word a zoom was centred on — a sheet smaller than the page area, or
   * the document's first page. See `zoomPan`.
   */
  const panRef = useRef<PanPoint>(NO_PAN);
  /** Bumped on every link click, so a slow destination cannot land after a newer one. */
  const pdfLinkSeq = useRef(0);
  const pdfLinkActionsRef = useRef<PdfLinkActions>({
    goToDestination: () => { },
    executeNamedAction: () => { },
    openExternal: () => { },
  });
  const zoomAnchorRef = useRef<ZoomAnchor | null>(null);
  /**
   * How much bigger than its laid-out size a live zoom gesture is drawing the pages.
   *
   * The veil and the note badges are placed from the pages' boxes in stage
   * coordinates, and a gesture does not re-lay those out — so the pass that places
   * them is told this, and multiplies its point-to-pixel conversions by it. `1` at
   * rest.
   */
  const drawScaleRef = useRef(1);
  /**
   * The scale a live zoom gesture draws, before anything is committed.
   *
   * Made here, once, and never replaced: it is three refs and a closure, all of
   * which outlive every render, so the object the stage hook's listeners drive is
   * the same one the correction pass settles. It lives behind a ref because
   * `applyZoom`, which is defined further down past a great deal of the viewer, has
   * to be able to interrupt it.
   */
  const transientRef = useRef<TransientZoom | null>(null);
  if (transientRef.current === null) {
    transientRef.current = createTransientZoom({
      scrollerRef,
      panRef,
      zoomRef,
      // The veil and the note badges are drawn in stage coordinates from the pages'
      // boxes, and a gesture never re-lays those boxes out — so they are told the
      // scale the pages are being drawn at, and measure themselves against that.
      onScale: (scale) => {
        drawScaleRef.current = scale;
        layoutOverlaysRef.current();
      },
    });
  }
  const transient = transientRef.current;
  /**
   * Set when the next zoom change is the viewer's answer to a column opening or
   * closing, not the reader's own zoom. Only that change has to repaint the
   * scroller afterwards; see the correction effect.
   */
  const layoutZoomRef = useRef(false);
  const recentsRef = useRef(initialPrefs.recents);
  const currentPageRef = useRef(1);
  const pageLayoutRef = useRef<PageLayout>(initialPrefs.pageLayout);
  const pdfDarkModeRef = useRef(initialPrefs.pdfDarkMode);
  /**
   * Where the page the reader is on sat, measured before a layout change.
   * The next paint puts that page back, so switching Single / Two Pages does
   * not jump them to the top of the document or change the zoom.
   */
  const layoutAnchorRef = useRef<{ page: number; top: number; left: number } | null>(null);
  /** Focus mode as the overlay's layout sees it; that runs outside React's render. */
  const focusModeRef = useRef(false);
  /** The strips wearing a note badge, in draw order; see `layoutBadges`. */
  const badgedStripsRef = useRef<Note[]>([]);
  /** The badge element per strip id, so the layout pass can place it. */
  const remarkNodes = useRef(new Map<number, HTMLButtonElement>());
  /**
   * The badge click that is waiting out `REMARK_CLICK_DELAY_MS`, if any. One
   * badge at a time can have a press in flight, so one timer is enough.
   */
  const remarkClickTimer = useRef<number | null>(null);
  /** Page point a just-opened saved strip wants on the band line, if any. */
  const openSearchRef = useRef<() => void>(() => { });
  const stepHitRef = useRef<(delta: number) => void>(() => { });
  const openWithPickerRef = useRef<() => void>(() => { });
  const openAppWindowRef = useRef<() => void>(() => { });
  const nudgeFocusStripRef = useRef<(deltaY: number) => void>(() => { });

  /** Needed to hand the other window's invalidations to this window's cache. */
  const dispatch = useAppDispatch();

  /* The setters the viewer's own logic already spoke: each one is a reducer call,
     so the rules (what a strip height may be, what arming the pen does to the
     annotation tool) live in the slice rather than here. */
  const setZoom = useCallback((next: number) => dispatch(zoomChanged(next)), [dispatch]);
  const setCurrentPage = useCallback((page: number) => dispatch(pageShown(page)), [dispatch]);
  const setPageLayout = useCallback((next: PageLayout) => dispatch(layoutChanged(next)), [dispatch]);
  const maxStripHeightForPage = useCallback((pageIndex?: number | null) => {
    return maxStripHeightPt(
      pdfRef.current?.pages,
      pageIndex ?? contentLockRef.current?.page ?? currentPageRef.current,
      MIN_STRIP,
      FALLBACK_MAX_STRIP,
    );
  }, []);
  const setStripHeight = useCallback(
    (pt: number, maxPt?: number) => {
      const ceiling = maxPt ?? maxStripHeightForPage();
      dispatch(stripHeightChanged(clamp(pt, MIN_STRIP, Math.max(MIN_STRIP, ceiling))));
    },
    [dispatch, maxStripHeightForPage],
  );
  const setFocusMode = useCallback((on: boolean) => dispatch(focusModeChanged(on)), [dispatch]);
  const setHighlightMode = useCallback((on: boolean) => dispatch(highlightModeSet(on)), [dispatch]);
  const setHighlightBrush = useCallback(
    (pt: number) => dispatch(highlightBrushChanged(pt)),
    [dispatch],
  );
  const setAnnotationMode = useCallback(
    (armed: boolean) => dispatch(annotationToolArmed(armed)),
    [dispatch],
  );
  const setView = useCallback((next: AppTab) => dispatch(viewShown(next)), [dispatch]);

  /* The document's chrome state is the document slice's, and the receipts are the
     panels slice's, for the same reason: the title strip, the toolbar, the notes
     column and the toast all show them, and none of them is the other's parent. */
  const recents = useAppSelector(selectRecents);
  const setRecents = useCallback(
    (update: (current: RecentDoc[]) => RecentDoc[]) => {
      const next = update(store.getState().document.recents);
      dispatch(recentsRestored(next));
    },
    [dispatch],
  );
  const busy = useAppSelector(selectBusy);
  const setError = useCallback((message: string | null) => dispatch(errorReported(message)), [dispatch]);
  const openPath = useAppSelector(selectDocumentPath);
  /**
   * The same path for the listeners below, which outlive any one render.
   *
   * A window that is asked to show a passage must answer with the document it has
   * open *now*: its own document can have been changed since the listener was
   * registered, and a request for another PDF has to be dropped rather than
   * obeyed.
   */
  const openPathRef = useRef<string | null>(openPath);
  openPathRef.current = openPath;
  const savedToast = useAppSelector(selectToast);
  const setSavedToast = useCallback(
    (message: string | null) => dispatch(toastShown(message)),
    [dispatch],
  );

  /* The docked columns, and the strip a badge asked to see: the panels slice's,
     so the column, the toolbar's toggle and the page area that gives up the width
     can each read the part they show. */
  const eventLogOpen = useAppSelector(selectEventLogOpen);
  const setEventLogOpen = useCallback((open: boolean) => dispatch(eventLogOpened(open)), [dispatch]);
  const notesPanelOpen = useAppSelector(selectNotesOpen);
  const setNotesPanelOpen = useCallback((open: boolean) => dispatch(notesPanelOpened(open)), [dispatch]);
  const notesDetached = useAppSelector(selectNotesDetached);
  const setNotesDetached = useCallback((detached: boolean) => dispatch(notesDetachedChanged(detached)), [dispatch]);
  const revealStripId = useAppSelector(selectRevealStripId);
  const setRevealStripId = useCallback((id: number | null) => dispatch(stripRevealed(id)), [dispatch]);
  const pendingNoteEditId = useAppSelector(selectPendingEditId);
  const setPendingNoteEditId = useCallback(
    (id: number | null) => dispatch(pendingEditChanged(id)),
    [dispatch],
  );

  /**
   * A document is being opened or closed: everything the stage was holding for
   * the previous one goes. The band's lock and its screen place, the drag in
   * flight, the band's menu, a page's menu, the save's receipt and the strip the
   * band was standing on all describe a document that is no longer on screen.
   */
  const resetStageForDocument = useCallback(() => {
    transientRef.current?.abort();
    zoomAnchorRef.current = null;
    layoutAnchorRef.current = null;
    restoreHoldUntil.current = 0;
    jumpingToPage.current = null;
    parkedCenterYRef.current = null;
    contentLockRef.current = null;
    dragLockRef.current = null;
    setStripMenu(null);
    setPageMenu(null);
    setHighlightMenu(null);
    setStripSaveState("idle");
    setStripSaveMessage(null);
    setPendingNoteEditId(null);
    setRevealStripId(null);
    setDisplayStripId(null);
  }, [setPendingNoteEditId, setRevealStripId]);

  /**
   * The open document, and everything about opening one.
   *
   * The document itself cannot live in the store (a pdf.js object graph is not
   * serialisable), so the session keeps it and writes the parts the chrome shows
   * into `documentSlice`. What the stage owns — the band's lock, its menu, a
   * page's menu — is put away through `onOpened` / `onClosed`, which is the one
   * thing the session cannot know about.
   */
  /** Persists the open tab order and active selection; assigned once `appState` hooks exist below. */
  const persistOpenedTabsRef = useRef<(ids: number[], activeId: number | null) => void>(() => {});
  /** Slot requested by a docked window whose document id was resolved during import. */
  const pendingDockInsertIndexRef = useRef<number | null>(null);
  /** Guards against double-detaching the same tab while its new window is opening. */
  const detachingTabIdsRef = useRef(new Set<number>());
  /** Guards against double-detaching the same Library tab while its new window is opening. */
  const detachingLibraryTabIdsRef = useRef(new Set<number>());

  /**
   * A library open becomes a tab, and the first document of the batch is the
   * one on screen. The others stay in the strip until the reader chooses them.
   * A document already open is not opened twice: its tab is the one shown.
   */
  const adoptImportedTabs = useCallback((documents: PdfDocumentWithNotes[]) => {
    const insertIndex = pendingDockInsertIndexRef.current;
    pendingDockInsertIndexRef.current = null;
    if (insertIndex !== null && documents.length === 1) {
      const document = documents[0]!;
      dispatch(
        tabInsertedAt({
          tab: {
            documentId: document.id,
            path: document.file_path,
            name: document.name,
          },
          index: insertIndex,
        }),
      );
    } else {
      dispatch(tabsOpened(documents.map((document) => ({
        documentId: document.id,
        path: document.file_path,
        name: document.name,
      }))));
    }
    const { tabs, activeId } = store.getState().pdfTabs;
    persistOpenedTabsRef.current(tabs.map((tab) => tab.documentId), activeId);
  }, [dispatch]);

  const session = usePdfDocumentSession({
    layoutRef: pageLayoutRef,
    zoomRef,
    currentPageRef,
    panRef,
    scrollerRef,
    fileInputRef,
    clearSearch: () => dispatch(searchCleared()),
    onOpened: () => resetStageForDocument(),
    onClosed: () => resetStageForDocument(),
    setZoom,
    onImported: adoptImportedTabs,
    onExistingTabActivated: () => {
      const { tabs, activeId } = store.getState().pdfTabs;
      persistOpenedTabsRef.current(tabs.map((tab) => tab.documentId), activeId);
    },
  });

  const pdf = session.pdf;
  const openDocs = session.openDocs;
  const activeKey = session.activeKey;
  const activeName = session.activeName;
  activeKeyRef.current = activeKey;
  const activeScrollerNode = scrollersByKeyRef.current.get(activeKey) ?? null;
  if (activeScrollerNode !== null || activeKey === null) {
    scrollerRef.current = activeScrollerNode;
  }
  const pdfRef = session.documentRef;
  const openDocRef = session.openedFile;
  const pendingPageRestore = session.pendingPage;
  const pendingStripRestore = session.pendingStrip;
  const pendingAnnotationRestore = session.pendingAnnotation;
  const pendingScrollRestore = session.pendingScroll;
  const skipRestoreUntilZoom = session.skipRestoreUntilZoom;
  const restoreTick = session.restoreTick;
  const bumpRestore = session.bumpRestore;
  const {
    openWithPicker,
    openViaLibrary,
    closePdf,
    openFiles,
    activateOpenPath,
    evictPath,
    syncOpenNames,
  } = session;

  /**
   * What this window was opened for, when it is a window of its own.
   *
   * A `[note:<id>]` reference opens one of these instead of moving the window the
   * reader is in: a viewer of its own on the note's document, in single page
   * mode, with the reading strip parked on the note's band and the notes column
   * closed. The request is in this window's query string, so it is read once and
   * never changes; a window that is not one of these has `null` and behaves
   * exactly as the main window always has.
   *
   * A window opened on a document alone — the documents column's "Open PDF in new
   * window" — arrives the same way, with no note. It is this app's viewer with
   * nothing to park, so it reads as a window of its own rather than as a look at
   * a passage: the rail is where the main window leaves it, the notes column
   * starts folded, and the app menu is installed as it is in every full window.
   */
  const [viewerRequest] = useState(() => parseViewerRequest());
  /** Opened as a window of its own, on a note or on a whole document. */
  const isViewerWindow = viewerRequest !== null;
  /**
   * What this window starts at: the saved preferences, and — in a window opened
   * on one passage — the single page and folded rail that window was opened for.
   * Applied once; from then on the store is the viewer's own.
   */
  /** Opened on one passage: there is a note to put the reading strip on. */
  const isReferenceViewer = viewerRequest !== null;

  /**
   * The reading view's state lives in the store (`viewerSlice`): the toolbar, the
   * rail, the band and the pages each read the field they draw, so a change to one
   * of them re-renders that component instead of the whole viewer. What stays here
   * is the document (not serialisable) and the geometry measured from the DOM.
   */
  const viewer = useAppSelector(selectViewer);
  const focusMode = viewer.focusMode;
  /**
   * Read here because the geometry below is measured against them — the pages
   * are scaled by the zoom, the rail takes its width out of the row, and the veil
   * is drawn at the blur. They are read from the store so that the toolbar, the
   * band and the rail do not have to be told about them.
   */
  const zoom = viewer.zoom;
  const railWidth = viewer.railWidth;
  const stripBlur = viewer.stripBlur;
  /** The toolbar pen. While it is down, a drag on any page of the open PDF lays a stroke. */
  const highlightMode = viewer.highlightMode;
  const armedPenId = useSyncExternalStore(
    subscribeHighlightSession,
    highlightSessionId,
    highlightSessionId,
  );
  const pdfPenBlocked = armedPenId !== null && armedPenId !== PDF_PEN_SESSION;
  /**
   * The pages rail, open by default — except in a reference viewer.
   *
   * That window was opened for one passage: its page and its note. The rail's
   * job is getting somewhere else, which is the one thing this window is not for,
   * so it arrives folded, and ⌘B brings the pages back when the reader does want
   * to move.
   */
  const showThumbs = viewer.railOpen;
  /**
   * The documents overlay, raised from Open PDF in the title strip.
   *
   * It stands over the page and the pages rail rather than beside them, so it has
   * no chord of its own and no share of the row: ⌘B is the pages rail's alone, and
   * raising or widening the overlay leaves the page where it was.
   */
  const documentsOpen = viewer.documentsOpen;
  const documentsWidth = viewer.documentsWidth;
  const pageLayout = viewer.pageLayout;
  const pdfDarkMode = viewer.pdfDarkMode;
  const currentPage = viewer.currentPage;
  const stripHeight = viewer.stripHeight;
  /**
   * Right-click menu on the display strip. `display strip` is the band the
   * overlay draws; `saved strip` is the `note` row it becomes.
   */
  const stripMenuRef = useRef<HTMLDivElement | null>(null);
  /**
   * `brushPt` is the brush the text under the press asked for when the menu
   * opened, or null when the press was not over page text. It is read at the
   * right-click rather than at the item's click: the pointer has moved to the
   * menu by then, and the text the press landed on is what is being marked.
   *
   * `spot` is where the press fell on the page, in the page's own points — the same
   * measurement the page's menu makes, because the band carries the same "Add
   * annotation" item. It is null when the band stands over the gap between two
   * pages, and then there is nothing there to pin to.
   */
  const [stripMenu, setStripMenu] = useState<{
    x: number;
    y: number;
    brushPt: number | null;
    spot: { page: number; point: PagePoint } | null;
  } | null>(null);
  /**
   * The page's menu, for a right-click that did not land in the reading strip:
   * the same pen toggle the strip's menu carries, and the place the press landed.
   *
   * The place is measured while the menu opens — the pointer is on the menu by the
   * time an item is clicked — which is what lets "Add annotation here" pin a note
   * to the words the right-click was about.
   */
  const [pageMenu, setPageMenu] = useState<{
    x: number;
    y: number;
    brushPt: number | null;
    page: number;
    point: { x: number; y: number };
  } | null>(null);
  /**
   * The right-click menu of one saved highlight: which page, which stroke, and
   * where the pointer was. It belongs to the pen, so it is only ever opened from
   * a page that has its pen armed.
   */
  const [highlightMenu, setHighlightMenu] = useState<{
    page: number;
    mark: StripHighlight;
    x: number;
    y: number;
  } | null>(null);
  /**
   * The annotation tool, on or off.
   *
   * Armed, a click on any page places a pin where it landed and opens the editor
   * for it. It is a tool like the highlight pen and shares its rule: only one of
   * them is ever down, so arming one puts the other away.
   */
  const annotationMode = viewer.annotationMode;
  /**
   * The pin being written, if any.
   *
   * `mode: "new"` is a click on bare paper: `point` is where the pin will stand,
   * and no row exists yet. `mode: "edit"` is a press on a saved pin: `id` names the
   * row and `point` is only remembered so a save reports where it is.
   */
  const [annotationDraft, setAnnotationDraft] = useState<{
    mode: "new" | "edit";
    id: number | null;
    page: number;
    point: { x: number; y: number };
    x: number;
    y: number;
    text: string;
  } | null>(null);
  /** Which pin's own menu is open, and where the press that asked for it was. */
  const [annotationMenu, setAnnotationMenu] = useState<{
    annotation: Annotation;
    x: number;
    y: number;
  } | null>(null);
  /**
   * The pin whose writing is open in the markdown popup, if any.
   *
   * This is the menu's **Edit with preview**, not the in-place editor: the popup
   * is the notes column's dialog (`AnnotationMarkdownDialog`), a modal over the
   * whole window, so it is held here rather than by the page. Only one row is in
   * it at a time, and the two ways of writing a pin are never open together.
   */
  const [previewAnnotation, setPreviewAnnotation] = useState<Annotation | null>(null);
  /**
   * The pin in the reader's hand, while it is being dragged.
   *
   * One gesture: press the pin, move, release — and the release places it. There is
   * no second step, so there is no bar and no mode to enter from a menu; `Escape` is
   * the only way out that writes nothing.
   *
   * `target` is where the drag has left the piece, `offset` is where inside the pin
   * the press landed (in PDF points, so the piece does not jump into the hand), and
   * `saving` is the write the release started.
   */
  const [annotationMove, setAnnotationMove] = useState<AnnotationDrag | null>(null);
  /** The press on a pin that may still become a drag; see `usePinGesture`. */
  const [annotationPress, setAnnotationPress] = useState<AnnotationPress | null>(null);
  /**
   * The size under the hand while a pin's type slider is being dragged.
   *
   * The page has to follow the track — the reader is choosing how the writing looks,
   * and a preview that only appears after letting go is a guess. The row is written
   * **once**, on the release, so one drag is one undo step; the draft is dropped as
   * soon as the row carries the same number, so nothing snaps back in between.
   */
  const [annotationFontDraft, setAnnotationFontDraft] = useState<{
    id: number;
    fontPt: number;
  } | null>(null);
  /**
   * The move as the press handlers see it. Those handlers are built once per
   * render of the page column, and a press that arrives mid-render must still know
   * that the viewer is in the middle of a move.
   */
  const annotationMoveRef = useRef(annotationMove);
  annotationMoveRef.current = annotationMove;
  /** The pin a reference just scrolled to, ringed for a moment so it can be found. */
  const [foundAnnotationId, setFoundAnnotationId] = useState<number | null>(null);
  /** A pin write in flight, and the reason the last one failed. */
  const [annotationSaving, setAnnotationSaving] = useState(false);
  const [annotationError, setAnnotationError] = useState<string | null>(null);
  const [stripSaveState, setStripSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [stripSaveMessage, setStripSaveMessage] = useState<string | null>(null);
  /**
   * The saved strip the display strip is sitting on, or null when the band is
   * somewhere no row describes.
   *
   * Clicking a card parks the band on that strip's own page point and height, so
   * from then on the band *is* that row: resizing it and opening the menu offers
   * **Update note**, which writes the new geometry back instead of saving a
   * second copy of the same passage. It lasts while the band is moved by the
   * resize borders, `↑` / `↓` or the height keys — all still that strip — and is
   * dropped when the band is parked somewhere else (a double-click on the page,
   * another document).
   */
  const [displayStripId, setDisplayStripId] = useState<number | null>(null);
  /**
   * Take the reading band off the page, and forget the row it stood for.
   *
   * An annotation is a *point*, not a passage: engaging one — opening its writing,
   * opening its menu, or following a reference that names it — is not reading the
   * strip the band was focused on, so the band goes and the page is left plain
   * behind it. Without this the focus overlay stays up, blurring everything but a
   * strip the reader has walked away from; a pin revealed under it is dimmed, and the
   * page a reference asked for can even be scrolled under a hole in the wrong place.
   *
   * The saved strip is dropped with the band, because from then on the band stands
   * for nothing: a later resize or save must not write back to a note the reader has
   * left. Creating a pin is deliberately *not* one of these — "Add annotation" pins
   * the passage the band frames, so the band is exactly what it needs.
   */
  const clearReadingBand = useCallback(() => {
    setFocusMode(false);
    setDisplayStripId(null);
  }, [setFocusMode]);
  /**
   * Confirmation for a strip that was just stored. The context menu is closed
   * by the time the popup confirms, so the success message has nowhere else to
   * live; it clears itself after a few seconds.
   */
  /** Which of the two top-level views is showing. */
  const view = viewer.view;
  // The note dialog's veil starts under the title strip and the toolbar, which
  // are the window's drag handle. Measured here because both rows live in this
  // window, and the Library swaps the toolbar for another of a different height.
  useWindowChromeInset();
  /**
   * The docked event log: what the backend recorded, watched beside the page.
   *
   * A column of its own in the same row as the notes column — it takes width from
   * the page rather than covering it, so the log can be watched *while* the viewer
   * is used. It obeys the same rules (`eventLogPanel.ts`), remembers its width the
   * same way. Escape closes it only once the reading strip is off; while the
   * strip is on, that press turns the strip off and leaves the log up.
   */
  const eventLogPaneRef = useRef<HTMLElement | null>(null);
  /** The toolbar's Events button: raise the log column, or put it away. */
  const toggleEventLog = useCallback(() => {
    dispatch(eventLogToggled());
  }, [dispatch]);

  /** The open file's path as state, for the components that need to resolve it. */
  /** Just-saved strip whose card should open its remark field. */
  /**
   * The docked "Notes of this PDF" panel: the open document's strips, beside the
   * page rather than instead of it. Independent of the top-level `view` tab,
   * because both can be useful at once — read on the left, notes on the right.
   */
  /**
   * The notes column lives in its own window.
   *
   * While true the inline column is not rendered and `notesPanelOpen` stays
   * false, so the toolbar toggle reads as "raise the column" rather than as one
   * that is already on screen. Closing the window docks it back, open.
   */
  const notesPaneRef = useRef<HTMLElement | null>(null);
  /**
   * The strip a note badge asked the notes column to show. It is an id rather than
   * a "scroll now" command because the card may not exist yet — its folder can be
   * closed, or its rows still loading — so `StripList` is the one that waits for
   * it and then puts it on the list's line.
   */

  const [resolveDocument] = pdfDocumentApi.endpoints.getOrCreateDocument.useLazyQuery();
  const [createStrip] = noteApi.endpoints.createStrip.useMutation();
  const [updateStrip] = noteApi.endpoints.updateStrip.useMutation();
  /** The note a reference viewer is about; skipped in every other window. */
  const { data: referenceStrip } = noteApi.endpoints.getStrip.useQuery(
    viewerRequest?.noteId ?? 0,
    { skip: viewerRequest?.noteId == null },
  );
  /** The annotation this window was opened on, when it was opened on one. */
  const { data: referenceAnnotation } = annotationApi.endpoints.getAnnotation.useQuery(
    viewerRequest?.annotationId ?? 0,
    { skip: viewerRequest?.annotationId == null },
  );
  const { data: appState } = appStateApi.endpoints.getAppState.useQuery();
  const [updateAppState] = appStateApi.endpoints.updateAppState.useMutation();
  const activeLibraryTabId = useAppSelector(selectActiveLibraryTabId);
  const activeLibraryTab = useAppSelector(selectActiveLibraryTab);
  /** Last open-tab list + active selection persisted to `app_state_opened_pdf`. */
  const persistedOpenedStateRef = useRef<{ ids: number[]; activeId: number | null } | null>(null);
  /** Launch restore runs at most once per window, when `GET /app-state` first answers. */
  const openedPdfsRestoredRef = useRef(false);
  /** Last Library tab list + active selection persisted to `app_state_library_pdf`. */
  const persistedLibraryStateRef = useRef<{ ids: number[]; activeId: number | null } | null>(null);
  /** Launch restore of `app_state_library_pdf` runs at most once per window. */
  const libraryPdfsRestoredRef = useRef(false);
  /** Detached Library window seeds its initial tab once. */
  const detachedLibrarySeededRef = useRef(false);

  /** Write the left-to-right open tab order and active tab into `app_state_opened_pdf`. */
  const persistOpenedTabs = useCallback(
    (ids: number[], activeId: number | null) => {
      if (isViewerWindow) return;
      const resolvedActiveId = activeId !== null && ids.includes(activeId) ? activeId : (ids[0] ?? null);
      const previous = persistedOpenedStateRef.current;
      if (
        previous &&
        previous.activeId === resolvedActiveId &&
        previous.ids.length === ids.length &&
        previous.ids.every((id, index) => id === ids[index])
      ) {
        return;
      }
      persistedOpenedStateRef.current = { ids, activeId: resolvedActiveId };
      void updateAppState({
        opened_pdf_document_ids: ids,
        active_opened_pdf_document_id: resolvedActiveId,
      });
    },
    [isViewerWindow, updateAppState],
  );
  persistOpenedTabsRef.current = persistOpenedTabs;

  /** Write the left-to-right Library tab order and active tab into `app_state_library_pdf`. */
  const persistLibraryTabs = useCallback(
    (ids: number[], activeId: number | null) => {
      if (isViewerWindow) return;
      const resolvedActiveId = activeId !== null && ids.includes(activeId) ? activeId : (ids[0] ?? null);
      const previous = persistedLibraryStateRef.current;
      if (
        previous &&
        previous.activeId === resolvedActiveId &&
        previous.ids.length === ids.length &&
        previous.ids.every((id, index) => id === ids[index])
      ) {
        return;
      }
      persistedLibraryStateRef.current = { ids, activeId: resolvedActiveId };
      void updateAppState({
        library_pdf_document_ids: ids,
        active_library_pdf_document_id: resolvedActiveId,
      });
    },
    [isViewerWindow, updateAppState],
  );

  // On app launch, restore the remembered Library view PDF tabs in their saved
  // left-to-right order and restore the last active selection.
  useEffect(() => {
    if (isViewerWindow || libraryPdfsRestoredRef.current || !appState) return;
    libraryPdfsRestoredRef.current = true;
    const saved = appState.library_pdfs ?? [];
    const savedIds = saved.map((entry) => entry.pdf_document_id);
    const savedActiveId =
      saved.find((entry) => entry.is_active)?.pdf_document_id ??
      savedIds[0] ??
      null;
    persistedLibraryStateRef.current = { ids: savedIds, activeId: savedActiveId };
    if (saved.length === 0) return;
    // Leave any Library tab the user already opened before `GET /app-state` resolved.
    if (store.getState().libraryTabs.tabs.length > 0) return;
    const restoredTabs = saved.map((entry) => ({
      documentId: entry.pdf_document.id,
      path: entry.pdf_document.file_path,
      name: entry.pdf_document.name,
    }));
    dispatch(libraryTabsRestored({ tabs: restoredTabs, activeId: savedActiveId }));
    if (savedActiveId !== null) setLibraryRevealDocumentId(savedActiveId);
  }, [appState, dispatch, isViewerWindow]);

  // On app launch, restore the remembered open PDFs in their saved left-to-right
  // tab order and select/load the previously active document by default.
  useEffect(() => {
    if (isViewerWindow || openedPdfsRestoredRef.current || !appState) return;
    openedPdfsRestoredRef.current = true;
    const savedIds = appState.opened_pdfs.map((entry) => entry.pdf_document_id);
    const savedActiveId =
      appState.opened_pdfs.find((entry) => entry.is_active)?.pdf_document_id ??
      savedIds[0] ??
      null;
    persistedOpenedStateRef.current = { ids: savedIds, activeId: savedActiveId };
    if (appState.opened_pdfs.length === 0) return;
    // If a PDF was already opened during launch (e.g. via Dock drop / Open With),
    // leave what the user explicitly opened on screen.
    if (openDocRef.current !== null || store.getState().pdfTabs.tabs.length > 0) return;
    const restoredTabs = appState.opened_pdfs.map((entry) => ({
      documentId: entry.pdf_document.id,
      path: entry.pdf_document.file_path,
      name: entry.pdf_document.name,
    }));
    dispatch(tabsOpened(restoredTabs));
    if (savedActiveId !== null) dispatch(tabActivated(savedActiveId));
    if (!isTauri()) return;
    const activeTab = restoredTabs.find((tab) => tab.documentId === savedActiveId) ?? restoredTabs[0];
    const candidates = activeTab
      ? [activeTab, ...restoredTabs.filter((tab) => tab.documentId !== activeTab.documentId)]
      : [];
    void (async () => {
      for (const tab of candidates) {
        if (openDocRef.current !== null) return;
        const opened = await openViaLibrary(tab.path, tab.name);
        if (opened) return;
      }
    })();
  }, [appState, dispatch, isViewerWindow, openDocRef, openViaLibrary]);
  /**
   * The open document's saved strips, for the note badges.
   *
   * The document is found in the list the Library tab already reads rather than
   * resolved with the upsert the notes column uses: a badge must not be the reason
   * a PDF gets registered, and a document nobody ever saved has no strips to mark.
   * Both queries are tag-driven like every other one, so a note written, edited or
   * deleted anywhere reaches the badges through the same invalidation that
   * refreshes the cards.
   */
  const { data: savedDocuments } = pdfDocumentApi.endpoints.listDocuments.useQuery(undefined, {
    skip:
      !openPath &&
      view !== "library" &&
      activeLibraryTabId === null &&
      viewerRequest?.initialView !== "library",
  });
  // A detached Library window opens directly in Library view on the dragged PDF:
  // seed its Library tab and reveal that document as soon as its id is known.
  useEffect(() => {
    if (detachedLibrarySeededRef.current) return;
    if (viewerRequest?.initialView !== "library") return;
    const matched = savedDocuments?.find(
      (document) =>
        (viewerRequest.documentId != null && document.id === viewerRequest.documentId) ||
        document.file_path === viewerRequest.filePath,
    );
    const resolvedId = matched?.id ?? viewerRequest.documentId ?? null;
    if (resolvedId === null) return;
    detachedLibrarySeededRef.current = true;
    dispatch(
      libraryTabsRestored({
        tabs: [
          {
            documentId: resolvedId,
            path: matched?.file_path ?? viewerRequest.filePath,
            name: matched?.name ?? fileNameFromPath(viewerRequest.filePath),
          },
        ],
        activeId: resolvedId,
      }),
    );
    setLibraryRevealDocumentId(resolvedId);
  }, [dispatch, savedDocuments, viewerRequest]);

  // A rename in the library should reach the PDF tabs, Library tabs, and open session.
  useEffect(() => {
    if (!savedDocuments) return;
    const synced = savedDocuments.map((document) => ({
      documentId: document.id,
      path: document.file_path,
      name: document.name,
    }));
    dispatch(tabLabelsSynced(synced));
    dispatch(libraryTabLabelsSynced(synced));
    syncOpenNames(new Map(savedDocuments.map((document) => [document.file_path, document.name])));
  }, [dispatch, savedDocuments, syncOpenNames]);
  const openDocumentId = useMemo(
    () =>
      openPath ? (savedDocuments?.find((document) => document.file_path === openPath)?.id ?? null) : null,
    [openPath, savedDocuments],
  );
  const openDocumentIdRef = useRef<number | null>(openDocumentId);
  openDocumentIdRef.current = openDocumentId;
  const { data: documentHighlights = "[]" } = pdfDocumentApi.endpoints.getHighlights.useQuery(
    openDocumentId ?? 0,
    { skip: openDocumentId == null },
  );
  const [replaceDocumentHighlights] = pdfDocumentApi.endpoints.replaceHighlights.useMutation();
  const documentMarks = useMemo(
    () => parseDocumentHighlights(documentHighlights),
    [documentHighlights],
  );
  const documentMarksRef = useRef(documentMarks);
  documentMarksRef.current = documentMarks;
  /**
   * The annotations pinned to the open document.
   *
   * A pin belongs to the PDF, not to a strip, so it is read once per document and
   * shown on whichever page it names — in this window and in any other one, which
   * is what the tag type and the cache-stale announcement take care of.
   */
  const { data: documentAnnotations = [] } = annotationApi.endpoints.listDocumentAnnotations.useQuery(
    openDocumentId ?? 0,
    { skip: openDocumentId == null },
  );
  /**
   * The pins of each page, in a map that only changes when the rows do.
   *
   * The page views are memoised, and a fresh array on every render would re-render
   * every page in the document whenever a toast or a page tick landed. The empty
   * list is one constant for the pages that have no pins at all.
   */
  const annotationsByPage = useMemo(() => {
    const byPage = new Map<number, PageAnnotation[]>();
    for (const annotation of documentAnnotations) {
      const list = byPage.get(annotation.page_number) ?? [];
      list.push({
        id: annotation.id,
        x: annotation.x,
        y: annotation.y,
        width: annotation.width,
        font_size: annotation.font_size,
        text: annotation.text,
      });
      byPage.set(annotation.page_number, list);
    }
    return byPage;
  }, [documentAnnotations]);
  /**
   * The two menus a page can open, as one stable function each.
   *
   * `PdfPageView` is memoized, so every prop it is handed has to keep its identity
   * across a render that did not change it — and an arrow written inline in the
   * column's props is a new function every time, which is the memo deciding to
   * redraw every page of the document on every zoom tick. The page number comes to
   * these from the page itself, so nothing here has to be closed over per page.
   */
  const openHighlightMenu = useCallback(
    (page: number, mark: StripHighlight, x: number, y: number) =>
      setHighlightMenu({ page, mark, x, y }),
    [],
  );
  const openAnnotationMenu = useCallback(
    (annotation: PageAnnotation, x: number, y: number) => {
      const row = documentAnnotations.find((candidate) => candidate.id === annotation.id);
      if (!row) return;
      // The menu is about the pin: the passage the band was framing is not what the
      // next click is going to be about (`clearReadingBand`).
      clearReadingBand();
      setAnnotationMenu({ annotation: row, x, y });
    },
    [clearReadingBand, documentAnnotations],
  );

  /**
   * The pins a page draws.
   *
   * Two pins are drawn from a gesture rather than from their row: the one being
   * moved, which stands where the drag has left it, and the one whose type is being
   * dragged, which is drawn at the size under the hand. Both are the same idea — the
   * reader sees the change as they make it — and both are written once, on release.
   * A pin dragged off its page leaves that page's list and appears on the one it was
   * dropped on.
   */
  const annotationsOfPage = useCallback(
    (page: number) => {
      const base = annotationsByPage.get(page) ?? NO_ANNOTATIONS;
      const moving = annotationMove;
      let placed = base;
      if (moving?.target) {
        const { annotation, target } = moving;
        if (target.page !== page) {
          placed =
            annotation.page_number === page
              ? base.filter((pin) => pin.id !== annotation.id)
              : base;
        } else {
          const moved = {
            id: annotation.id,
            x: target.point.x,
            y: target.point.y,
            width: annotation.width,
            font_size: annotation.font_size,
            text: annotation.text,
          };
          placed =
            annotation.page_number !== page
              ? [...base, moved]
              : base.map((pin) => (pin.id === annotation.id ? moved : pin));
        }
      }
      const typed = annotationFontDraft;
      if (!typed) return placed;
      return placed.map((pin) => (pin.id === typed.id ? { ...pin, font_size: typed.fontPt } : pin));
    },
    [annotationMove, annotationFontDraft, annotationsByPage],
  );
  const [createAnnotation] = annotationApi.endpoints.createAnnotation.useMutation();
  const [updateAnnotation] = annotationApi.endpoints.updateAnnotation.useMutation();
  const [deleteAnnotation] = annotationApi.endpoints.deleteAnnotation.useMutation();

  /**
   * The two writes an edit *inside* an annotation's writing makes.
   *
   * Dragging a picture's edge or a nested note's edge rewrites the markdown, and the
   * row takes the new markdown through the same optimistic patch a retype uses.
   */
  const writeAnnotationText = useCallback(
    (annotation: PageAnnotation, text: string) => {
      const row = documentAnnotations.find((candidate) => candidate.id === annotation.id);
      if (!row || row.text === text) return;
      void updateAnnotation({
        id: row.id,
        documentId: row.pdf_document_id,
        text,
      });
    },
    [documentAnnotations, updateAnnotation],
  );

  /**
   * The reader let go of the type slider: keep the size they landed on.
   *
   * The page has been drawing the draft since the press, so the write is the same
   * number the reader already sees — one row written once, one undo step, and no
   * snap when the draft is dropped.
   */
  const writeAnnotationFontSize = useCallback(
    (annotation: PageAnnotation, fontPt: number) => {
      // The gesture is over either way: the page goes back to drawing the row, which
      // the write patches to this same number before the request leaves.
      setAnnotationFontDraft(null);
      const row = documentAnnotations.find((candidate) => candidate.id === annotation.id);
      const next = Math.round(annotationFontPt(fontPt) * 100) / 100;
      if (!row || row.font_size === next) return;
      void updateAnnotation({
        id: row.id,
        documentId: row.pdf_document_id,
        font_size: next,
      });
    },
    [documentAnnotations, updateAnnotation],
  );

  /** The reader dragged the content's edge: keep the width they chose, per row. */
  const writeAnnotationWidth = useCallback(
    (annotation: PageAnnotation, width: number) => {
      const row = documentAnnotations.find((candidate) => candidate.id === annotation.id);
      if (!row) return;
      void updateAnnotation({
        id: row.id,
        documentId: row.pdf_document_id,
        width,
      });
    },
    [documentAnnotations, updateAnnotation],
  );

  const { data: savedStrips } = noteApi.endpoints.listStrips.useQuery(
    { pdf_document_id: openDocumentId ?? 0 },
    { skip: openDocumentId == null },
  );
  /**
   * One badge per saved strip, in draw order — written about or not.
   *
   * A strip saved without a word still gets one: the reader saved the passage, and
   * the badge is the only place the viewer says so (`badgedStrips`).
   */
  const badged = useMemo(() => badgedStrips(savedStrips ?? []), [savedStrips]);
  /** The band's row can be deleted under it; that closes the band (see the hook). */
  useSavedStripStanding({
    standingOn: displayStripId,
    strips: savedStrips,
    onDeleted: () => {
      setDisplayStripId(null);
      setFocusMode(false);
      setSavedToast("That note was deleted, so the reading strip is closed.");
    },
  });
  const addDocumentStroke = useCallback(
    (page: number, mark: StripHighlight) => {
      if (openDocumentId == null) return;
      const next: DocumentHighlight[] = [...documentMarksRef.current, { page, ...mark }];
      documentMarksRef.current = next;
      void replaceDocumentHighlights({
        id: openDocumentId,
        highlights: serializeDocumentHighlights(next),
      });
    },
    [openDocumentId, replaceDocumentHighlights],
  );
  /**
   * Take one saved mark off the page.
   *
   * The document keeps its marks as one list, so removing is finding that row
   * and writing the rest back — the same write a new stroke makes. A mark has no
   * id of its own; it is found by its geometry, which is what the page is
   * showing: the list is rounded to hundredths when it is stored.
   */
  const removeDocumentStroke = useCallback(
    (page: number, mark: StripHighlight) => {
      if (openDocumentId == null) return;
      const index = documentMarksRef.current.findIndex(
        (candidate) =>
          candidate.page === page &&
          candidate.x0 === mark.x0 &&
          candidate.x1 === mark.x1 &&
          candidate.y === mark.y &&
          candidate.size === mark.size,
      );
      if (index < 0) return;
      const next = documentMarksRef.current.filter((_, at) => at !== index);
      documentMarksRef.current = next;
      void replaceDocumentHighlights({
        id: openDocumentId,
        highlights: serializeDocumentHighlights(next),
      });
    },
    [openDocumentId, replaceDocumentHighlights],
  );
  /* ── annotations: the pins the document owns ─────────────────────────────── */

  /**
   * The annotation tool, on or off.
   *
   * `A` and the page's right-click **Add annotation** are the two ways to take the
   * tool, and `A` again or Escape puts it down. Armed, one click on a page pins a piece of text where it landed: the point
   * is the click, and the editor opens on it. The pins belong to the document, so they
   * show in the viewer, in every note card's preview of that page, and in every window.
   *
   * The page's own menu is not this: its **Add annotation here** writes one pin at the
   * point the press fell and leaves the tool as it was (`addAnnotationAt`), because a
   * reader who asked for one annotation did not ask for the whole paper to become a
   * placing surface.
   *
   * Only one tool is down at a time: arming this one puts the highlight pen away,
   * and putting the highlight pen down (anywhere in the app) puts this one away.
   * Refused with no document row to own the pin: a PDF opened from bytes has no
   * row a mark could belong to, which is the same rule the strokes follow.
   */
  const toggleAnnotationTool = useCallback(() => {
    if (!pdfRef.current) return;
    if (openDocumentId == null) {
      setSavedToast("This PDF is not in the library yet, so it cannot hold annotations.");
      return;
    }
    setAnnotationDraft(null);
    setAnnotationMenu(null);
    setAnnotationMove(null);
    setHighlightMode(false);
    dispatch(annotationToolToggled());
  }, [openDocumentId]);
  const toggleAnnotationToolRef = useRef(toggleAnnotationTool);
  toggleAnnotationToolRef.current = toggleAnnotationTool;

  /** Open the editor for a press on bare paper, with the tool armed. */
  const beginAnnotation = useCallback(
    (page: number, point: { x: number; y: number }, clientX: number, clientY: number) => {
      setAnnotationMenu(null);
      // Starting something else ends a move: one gesture at a time, and a ghost
      // under an editor would be a pin with two places.
      setAnnotationMove(null);
      setAnnotationError(null);
      setAnnotationDraft({
        mode: "new",
        id: null,
        page,
        point,
        x: clientX,
        y: clientY,
        text: "",
      });
    },
    [],
  );

  /**
   * Open the writing of a saved pin for editing, where it stands.
   *
   * The editor is not placed here: the page draws it at the annotation's own corner
   * (`AnnotationInlineEditor`), so all that is decided is *which* pin is being changed.
   * The coordinates are the press's, kept for the report a save makes.
   *
   * `false` is "there was nothing to open" — a move is in the air, or the page leaves
   * the pin no room to write beside (which is also when it draws no writing), so the
   * press that asked can fall back to the page's own meaning.
   */
  const openAnnotationEditor = useCallback(
    (annotation: PageAnnotation, page: number, clientX: number, clientY: number): boolean => {
      // A press while a move is live is the move's, not an edit's.
      if (annotationMoveRef.current) return false;
      const pageWidth = pdfRef.current?.pages.find((candidate) => candidate.index === page)?.width;
      if (pageWidth == null || !annotationPageBoxes(annotation, { width: pageWidth }).card) {
        return false;
      }
      // The pin is what the reader asked to read, so a band the page was focused on
      // goes with the press (`clearReadingBand`): the writing being typed is what has
      // to be legible, not one strip of the page behind it.
      clearReadingBand();
      setAnnotationMenu(null);
      setAnnotationError(null);
      // A second press on the pin already being changed keeps that draft: it is the
      // same row and the same words, and a fresh object would rebuild the editor
      // under the reader's hand (the page draws it, keyed by that identity).
      setAnnotationDraft((current) =>
        current?.mode === "edit" && current.id === annotation.id
          ? current
          : {
            mode: "edit",
            id: annotation.id,
            page,
            point: { x: annotation.x, y: annotation.y },
            x: clientX,
            y: clientY,
            text: annotation.text,
          },
      );
      return true;
    },
    [clearReadingBand],
  );

  /**
   * A double-press that landed on a pin is about that pin, not the paragraph behind it.
   *
   * This is the whole of the priority the gesture needed: `parkFocusAtPoint` asks here
   * first, so the same double-click opens the annotation's writing for editing where it
   * stands instead of framing the passage under the pointer with the reading band. The
   * pin and its writing are both targets — the row is named on the piece
   * (`data-annotation-id`), so one lookup answers for either.
   *
   * `true` means the press has been answered: the pin's writing is open and no band is
   * parked under the pointer — the band the page had is taken off with it
   * (`clearReadingBand`), since the pin, not the passage behind it, is what is being
   * read.
   */
  const editAnnotationAtPress = useCallback(
    (clientX: number, clientY: number, target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      const piece = target.closest<HTMLElement>("[data-annotation-id]");
      if (!piece) return false;
      const id = Number(piece.dataset.annotationId);
      if (!Number.isFinite(id)) return false;
      const row = documentAnnotations.find((candidate) => candidate.id === id);
      if (!row) return false;
      return openAnnotationEditor(row, row.page_number, clientX, clientY);
    },
    [documentAnnotations, openAnnotationEditor],
  );

  /**
   * Open a saved pin's writing in the markdown popup — the menu's **Edit with preview**.
   *
   * A pin's words are markdown, and the page only shows the rendered result, so
   * rewriting them is done where the source and the preview are side by side: the
   * popup the notes column uses (`AnnotationMarkdownDialog`), minus the page band
   * — a pin is pinned to a point, not to a strip, so there is nothing to read the
   * writing against.
   *
   * Nothing is placed and nothing is measured: the popup is a dialog over the
   * window, not an overlay of the page, so the page needs no room for it and the
   * only decision is which row it holds. The in-place editor gives way — one draft
   * at a time — and the pin's menu is the press that asked, so it closes with it.
   */
  const openAnnotationPreview = useCallback((annotation: Annotation) => {
    setAnnotationMenu(null);
    setAnnotationDraft(null);
    setAnnotationError(null);
    setPreviewAnnotation(annotation);
  }, []);

  /**
   * Write the pin being edited.
   *
   * A new pin is the one write that creates a row: everything about it is decided
   * here — the page, the point and the text. An edit rewrites the text of a row
   * that already exists, and its place stays where it was. The editor closes only
   * once the write has landed, so a refusal leaves the text where the reader can
   * read the reason and try again.
   */
  const saveAnnotationDraft = useCallback(
    async (text: string) => {
      const draft = annotationDraft;
      if (!draft) return;
      if (openDocumentId == null) {
        setAnnotationError("This PDF cannot hold annotations.");
        return;
      }
      setAnnotationSaving(true);
      setAnnotationError(null);
      try {
        if (draft.mode === "new") {
          await createAnnotation({
            documentId: openDocumentId,
            page_number: draft.page,
            x: draft.point.x,
            y: draft.point.y,
            text,
          }).unwrap();
        } else if (draft.id !== null) {
          await updateAnnotation({ id: draft.id, documentId: openDocumentId, text }).unwrap();
        }
        // Only *this* draft is closed: a press somewhere else while the write was in
        // the air may have opened another pin's editor, and closing the draft by
        // stamp would have taken that one down with it.
        setAnnotationDraft((current) => (current === draft ? null : current));
      } catch (cause) {
        setAnnotationError(apiErrorMessage(cause) || "Could not save this annotation.");
      } finally {
        setAnnotationSaving(false);
      }
    },
    [annotationDraft, createAnnotation, openDocumentId, updateAnnotation],
  );

  /** Leave the pin being edited as it was: the row is untouched. */
  const cancelAnnotationDraft = useCallback(() => {
    setAnnotationDraft(null);
    setAnnotationError(null);
  }, []);

  /**
   * Write the popup's markdown onto its row.
   *
   * The same rule the in-place editor follows: a pin with no words is a mark with
   * nothing to read, so empty writing is refused rather than stored — the popup
   * stays open on it and says why. It closes only once the write has landed, so a
   * refusal leaves the text where the reader can read the reason and try again.
   */
  const saveAnnotationPreview = useCallback(
    async (markdown: string) => {
      const row = previewAnnotation;
      if (!row) return;
      if (openDocumentId == null) {
        setAnnotationError("This PDF cannot hold annotations.");
        return;
      }
      const text = markdown.trim();
      if (!text) {
        setAnnotationError("An annotation needs some words.");
        return;
      }
      setAnnotationSaving(true);
      setAnnotationError(null);
      try {
        await updateAnnotation({ id: row.id, documentId: openDocumentId, text }).unwrap();
        // Only *this* popup is closed: the write may have been in the air while
        // another pin was opened, and closing by stamp would take that one down.
        setPreviewAnnotation((current) => (current === row ? null : current));
      } catch (cause) {
        setAnnotationError(apiErrorMessage(cause) || "Could not save this annotation.");
      } finally {
        setAnnotationSaving(false);
      }
    },
    [openDocumentId, previewAnnotation, updateAnnotation],
  );

  /** Leave the pin the popup is holding as it was: the row is untouched. */
  const cancelAnnotationPreview = useCallback(() => {
    // A write in flight is not cancelled by its own dialog: the row is already on
    // its way, and the popup stays until it lands or is refused.
    if (annotationSaving) return;
    setPreviewAnnotation(null);
    setAnnotationError(null);
  }, [annotationSaving]);

  /** A draft size is about a row of the open document; another document ends it. */
  useEffect(() => {
    setAnnotationFontDraft(null);
  }, [openDocumentId]);

  /** Remove one pin. `⌘Z` puts it back under the same id, references included. */
  const removeAnnotation = useCallback(
    async (id: number) => {
      setAnnotationDraft((draft) => (draft?.id === id ? null : draft));
      setPreviewAnnotation((row) => (row?.id === id ? null : row));
      setAnnotationMenu(null);
      try {
        await deleteAnnotation(id).unwrap();
        setSavedToast("Annotation deleted.");
      } catch (cause) {
        setSavedToast(apiErrorMessage(cause) || "Could not delete the annotation.");
      }
    },
    [deleteAnnotation],
  );

  /**
   * Put the pin where the drag left it.
   *
   * The release *is* the confirmation: one write of the page and the point, one undo
   * step, and the piece stays where the hand left it. A drag that ends where the pin
   * already stands writes nothing, so a grab that comes to nothing leaves the
   * history alone. The piece is kept at the dragged place until the write answers, so
   * it does not flash back to its old spot while the round trip is in the air.
   */
  const commitAnnotationMove = useCallback(
    async (moving: AnnotationDrag | null) => {
      if (!moving) return;
      if (!moving.target) {
        setAnnotationMove(null);
        return;
      }
      const { page, point } = moving.target;
      // A placement is two finite points and a page: a half-read drop is not a call
      // to make, and a body with nothing in it only comes back as a refusal.
      if (!Number.isInteger(page) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
        setAnnotationMove(null);
        setSavedToast("Could not read where the annotation was dropped.");
        return;
      }
      const same =
        page === moving.annotation.page_number &&
        point.x === moving.annotation.x &&
        point.y === moving.annotation.y;
      if (same) {
        setAnnotationMove(null);
        return;
      }
      setAnnotationMove((current) => (current ? { ...current, saving: true } : current));
      try {
        await updateAnnotation({
          id: moving.annotation.id,
          // The list the pin is drawn from: the write is patched into it before the
          // request leaves, so the piece is already at the dropped place.
          documentId: moving.annotation.pdf_document_id,
          page_number: page,
          x: point.x,
          y: point.y,
        }).unwrap();
        setAnnotationMove(null);
      } catch (cause) {
        // The row is unchanged, so the pin belongs back on it.
        setAnnotationMove(null);
        setSavedToast(apiErrorMessage(cause) || "Could not move the annotation.");
      }
    },
    [updateAnnotation],
  );

  /**
   * Grab a pin that is already in a drag: the press keeps the hand's offset.
   *
   * Without a page under the press there is no offset to keep, and a pin placed at
   * the raw pointer would jump out of the hand that grabbed it.
   */
  const grabAnnotationMove = useCallback((clientX: number, clientY: number) => {
    const hit = pagePointAt(clientX, clientY);
    if (!hit) return;
    setAnnotationMove((current) => {
      if (!current || current.saving) return current;
      const placed = current.target ?? {
        page: current.annotation.page_number,
        point: { x: current.annotation.x, y: current.annotation.y },
      };
      return {
        ...current,
        dragging: true,
        offset:
          hit.page === placed.page
            ? { x: placed.point.x - hit.point.x, y: placed.point.y - hit.point.y }
            : { x: 0, y: 0 },
      };
    });
  }, []);

  /**
   * Follow the pointer while a pin is in the hand.
   *
   * The page under the pointer is found by asking what is drawn there, so a pin can
   * be carried to the page beside it as easily as across one. Off the paper the last
   * place stands: a pointer in the dark beside a page is not a place to put a pin,
   * and clearing it would make the pin blink out on the way past a gap.
   *
   * Letting go is what places it (`commitAnnotationMove`): the release is the
   * confirmation, so there is no bar to answer and no mode left behind.
   */

  /**
   * A left press on a pin, before it is anything.
   *
   * The pin is a handle by default, so a press is always the possible start of a
   * drag — but only a possible one. Held still and released, it is a click on a mark,
   * which does nothing; the drag begins when the pointer travels. That distinction
   * is what keeps a plain click from leaving a pin looking half-moved.
   */

  /**
   * Remember the press. The row is looked up by id because a move writes the row,
   * not the page's copy of it.
   */
  const pressAnnotation = useCallback(
    (annotation: PageAnnotation, clientX: number, clientY: number) => {
      if (annotationMoveRef.current?.saving) return;
      const row = documentAnnotations.find((candidate) => candidate.id === annotation.id);
      if (!row) return;
      setAnnotationPress({ annotation: row, x: clientX, y: clientY });
    },
    [documentAnnotations],
  );

  /**
   * The press has travelled: grab the pin where it stands.
   *
   * The offset is measured from the press, not from the pointer now, so the piece
   * does not jump by the few pixels it took to prove the intent. Starting a drag
   * ends the other annotations gestures the same way the right-click menu's **Move**
   * does: one thing at a time.
   */
  const startAnnotationDrag = useCallback(
    (annotation: Annotation, clientX: number, clientY: number) => {
      const hit = pagePointAt(clientX, clientY);
      setAnnotationMenu(null);
      setAnnotationDraft(null);
      setAnnotationMode(false);
      setAnnotationError(null);
      setAnnotationMove({
        annotation,
        target: null,
        offset: hit
          ? { x: annotation.x - hit.point.x, y: annotation.y - hit.point.y }
          : { x: 0, y: 0 },
        dragging: true,
        saving: false,
      });
    },
    [],
  );


  /** `[annotation:<id>]` on the clipboard, for pasting into a note's markdown. */
  const copyAnnotationReference = useCallback(async (id: number) => {
    setAnnotationMenu(null);
    const reference = annotationReferenceMarkdown(id);
    const copied = await copyTextToClipboard(reference);
    setSavedToast(
      copied
        ? `Copied ${reference} — paste it into a note to point at this annotation.`
        : "Could not copy the reference to the clipboard.",
    );
  }, []);

  /** Put the annotation tool away and drop every in-flight edit, menu and move. */
  const resetAnnotations = useCallback(() => {
    setAnnotationMode(false);
    setAnnotationDraft(null);
    setAnnotationMenu(null);
    setAnnotationMove(null);
    setAnnotationPress(null);
    setFoundAnnotationId(null);
    // The popup writes a row of the document that is going away, so it goes with
    // the rest of that document's surfaces.
    setPreviewAnnotation(null);
    setAnnotationError(null);
  }, []);

  /**
   * The pin's gesture: the press that may become a drag, and the hand carrying the
   * pin while it is one. The release places it — `commitAnnotationMove` is the write.
   */
  const { movingId } = usePinGesture({
    move: annotationMove,
    setMove: setAnnotationMove,
    moveRef: annotationMoveRef,
    press: annotationPress,
    setPress: setAnnotationPress,
    commit: (moving) => void commitAnnotationMove(moving),
    grab: grabAnnotationMove,
    start: startAnnotationDrag,
  });

  /**
   * The tool's life: another document puts it away, and a pin a reference found is
   * ringed once.
   */
  useAnnotationLifecycle({
    documentPath: openPath,
    reset: resetAnnotations,
    foundId: foundAnnotationId,
    clearFound: () => setFoundAnnotationId(null),
  });

  /**
   * The highlight pen, on or off.
   *
   * `H` and the right-click menus both mean the same thing — put the pen down or
   * pick it up. While it is down a drag across
   * a page lays a yellow stroke; the strokes belong to the document, so they
   * show in the viewer, in every note card's preview and in every window.
   *
   * `textBrushPt` is the thickness the text under the pointer asked for: a
   * right-click measures it when its menu opens, `H` when it is pressed, both
   * with `brushUnderPoint`. Arming from a line starts a little taller than that
   * line's font; with no text under the pointer the pen is armed as it always
   * was, at the default thickness.
   */
  const toggleHighlightPen = useCallback((textBrushPt?: number | null) => {
    if (!pdfRef.current) return;
    if (pdfPenBlocked) {
      setSavedToast("Finish the highlight already open first.");
      return;
    }
    const wasDown = store.getState().viewer.highlightMode;
    dispatch(highlightPenToggled(textBrushPt));
    if (wasDown) return;
    // Arming the pen puts the other tool away; its half-written pieces go with it.
    setAnnotationDraft(null);
    setAnnotationMenu(null);
  }, [dispatch, pdfPenBlocked]);
  const toggleHighlightPenRef = useRef(toggleHighlightPen);
  toggleHighlightPenRef.current = toggleHighlightPen;
  /**
   * The pen's session, across windows, and the pointer spot `H` sizes it from.
   * The menu belongs to the pen, so it goes when the pen does.
   */
  useHighlightPenSession({
    armed: highlightMode,
    onPutDown: () => setHighlightMode(false),
    onBrush: setHighlightBrush,
    closeMenu: () => setHighlightMenu(null),
    sessionId: PDF_PEN_SESSION,
  });

  /**
   * The notes column, in whichever home it has: this window's row, or a window of
   * its own. Every control that reveals them goes through the same three answers.
   */
  const notes = useNotesWindow({ isWindowOfItsOwn: isViewerWindow });
  const { show: showNotes, toggle: toggleNotesPanel, revealWindow: revealNotesWindow, detach: detachNotes } = notes;
  const notesOnScreen = notes.onScreen;
  const watchNotesWindowClose = notes.watchClose;

  /** Switch between the PDF viewer and the Notes browser. */
  const switchView = useCallback((next: AppTab) => {
    setView(next);
  }, []);

  /**
   * Has the Library been opened in this window yet?
   *
   * It is mounted on its first opening and kept mounted after that, the way the
   * PDF view is mounted from the start: its selected document, its folded folders,
   * its filter, its split and the place each list is scrolled to are the reader's,
   * and a tab switch that re-mounted it would throw all of them away — the strip
   * list would come back to its first row, on the first document, behind a
   * `Loading…` that the tab had already answered.
   *
   * It is not mounted before its first opening, for two reasons: a window that
   * never leaves the PDF does not pay for the library's own queries, and the tab
   * measures its split against the window it is drawn in, which a tab with no box
   * cannot (`maxNotesViewDocumentsWidth`).
   *
   * The latch is taken during render rather than in an effect, so the first
   * opening draws the tab in the same frame the tab is chosen instead of a frame
   * later.
   */
  const [libraryMounted, setLibraryMounted] = useState(view === "library");
  if (view === "library" && !libraryMounted) setLibraryMounted(true);
  /** Document id to select and reveal in the Library tab after "Open PDF in library". */
  const [libraryRevealDocumentId, setLibraryRevealDocumentId] = useState<number | null>(null);
  /**
   * The documents overlay, mounted on its first opening and kept after that.
   *
   * Closing it uncovers the page, and opening it again should find the folders
   * where they were left — the same reason the Library stays mounted. It is not
   * mounted before that first opening: a window that never asks for the library
   * does not pay for its queries.
   */
  const [documentsMounted, setDocumentsMounted] = useState(documentsOpen);
  if (documentsOpen && !documentsMounted) setDocumentsMounted(true);

  // The PDF view and inactive PDF panes are hidden, not unmounted, so a focused
  // element inside them must blur when leaving to avoid stealing keyboard input.
  useEffect(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active === document.body) return;
    if (active.closest(".is-hidden, .is-inactive")) active.blur();
  }, [activeKey, view]);


  zoomRef.current = zoom;
  pageLayoutRef.current = pageLayout;
  pdfDarkModeRef.current = pdfDarkMode;
  stripHeightRef.current = stripHeight;
  stripBlurRef.current = stripBlur;
  recentsRef.current = recents;
  currentPageRef.current = currentPage;
  focusModeRef.current = focusMode;
  displayStripIdRef.current = displayStripId;
  badgedStripsRef.current = badged;

  /**
   * The preferences as this window holds them, and how to read them outside a
   * render — the way out needs the newest values, not the ones it was rendered
   * with.
   */
  const latestPrefs = useCallback(() => {
    const open = openDocRef.current;
    if (!open) return null;
    return {
      stripBase: stripHeightRef.current,
      stripBlur: stripBlurRef.current,
      pageLayout: pageLayoutRef.current,
      pdfDarkMode: pdfDarkModeRef.current,
      recents: rememberPage(recentsRef.current, open.name, open.path, currentPageRef.current),
    };
  }, []);

  useViewerPrefs({
    prefs: { stripBase: stripHeight, stripBlur, pageLayout, pdfDarkMode, recents },
    latest: latestPrefs,
    isWindowOfItsOwn: isReferenceViewer,
  });


  // The band's menu is anchored to a passage: a scroll, a press elsewhere or Escape
  // takes that anchor away, so the menu goes with it.
  useMenuDismiss({
    open: stripMenu !== null,
    menuRef: stripMenuRef,
    scrollerRef,
    onClose: () => setStripMenu(null),
  });

  // Ending focus mode takes the band's menu with the band.
  useEffect(() => {
    if (!focusMode) setStripMenu(null);
  }, [focusMode]);

  // A receipt, not a dialog: the save confirmation clears itself.
  useSaveToast({ message: savedToast, clear: () => setSavedToast(null) });

  // The window is named after the open document, wherever names are shown.
  useDocumentTitle({
    sourceName:
      view === "library" && (isViewerWindow || !pdf)
        ? (activeLibraryTab?.name ?? activeName ?? pdf?.sourceName ?? null)
        : (activeName ?? pdf?.sourceName ?? null),
    appTitle: APP_TITLE,
    isWindowOfItsOwn: isReferenceViewer,
  });


  useEffect(() => {
    const open = openDocRef.current;
    if (!pdf || !open) return;
    setRecents((current) => rememberPage(current, open.name, open.path, currentPage));
  }, [currentPage, pdf]);


  const captureZoomAnchor = useCallback((clientX: number, clientY: number): ZoomAnchor | null => {
    const scroller = scrollerRef.current;
    if (!scroller) return null;

    /* The page under the pointer first, by hit test.
     *
     * This runs once per wheel burst, and a mouse turns one notch into a burst of
     * its own — so it is asked once per notch, not once per gesture. Walking the
     * document's pages to find the one already under the pointer meant reading a
     * rect per page per notch, which a long document feels as a stutter while a
     * trackpad pinch (one burst for hundreds of events) never notices. The hit test
     * is the browser's own answer to the same question and costs nothing per page.
     */
    const hit = document.elementFromPoint(clientX, clientY);
    let best: HTMLElement | null =
      hit instanceof Element ? hit.closest<HTMLElement>("[data-page]") : null;

    if (!best) {
      // Nothing under the pointer — it is in the margin beside the pages. Then the
      // nearest one is wanted, and that is a walk of the document.
      const pages = Array.from(scroller.querySelectorAll<HTMLElement>("[data-page]"));
      if (pages.length === 0) return null;
      let bestDist = Infinity;
      for (const node of pages) {
        const rect = node.getBoundingClientRect();
        const nearestX = clamp(clientX, rect.left, rect.right);
        const nearestY = clamp(clientY, rect.top, rect.bottom);
        const dist = Math.hypot(clientX - nearestX, clientY - nearestY);
        if (dist < bestDist) {
          best = node;
          bestDist = dist;
        }
      }
      if (!best) return null;
    }

    const rect = best.getBoundingClientRect();
    return {
      clientX,
      clientY,
      page: Number(best.dataset.page) || 1,
      fracX: rect.width ? (clientX - rect.left) / rect.width : 0.5,
      fracY: rect.height ? (clientY - rect.top) / rect.height : 0.5,
    };
  }, []);

  /* Applied straight away, never tweened: a zoom step has to land under the
     key press that caused it. Smoothness comes from the step being small
     (ZOOM_STEP) plus the page geometry being a CSS variable, not from
     animating towards a target.

     The continuous halves of a zoom — a trackpad pinch, a `⌘`-wheel — do not come
     through here per tick. They draw themselves as a transform (`transient`) and
     call this once, at the end, with the place on the page they were holding. */
  const applyZoom = useCallback(
    (
      nextZoom: number,
      clientX: number,
      clientY: number,
      anchor?: ZoomAnchor | null,
    ) => {
      const current = zoomRef.current;
      const clamped = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
      if (Math.abs(clamped - current) < 0.0001) return;
      // A zoom from anywhere else — a key, Fit, a column opening — supersedes
      // whatever the fingers are still doing. Its scale has to go before the anchor
      // below measures a page, because a scaled page reports a scaled box. The
      // commit of a gesture is not "somewhere else": it is this change, and it is
      // left for `useScrollAnchor` to take off.
      transientRef.current?.interrupt();
      // An anchor the caller measured is the one to trust: a gesture has to take it
      // before it scales anything, and by now there is nothing left to measure.
      zoomAnchorRef.current = anchor === undefined ? captureZoomAnchor(clientX, clientY) : anchor;
      zoomRef.current = clamped;
      setZoom(clamped);
    },
    [captureZoomAnchor],
  );

  const commitStripCenter = useCallback((clientX: number, clientY: number, stageY: number) => {
    parkedCenterYRef.current = stageY;
    contentLockRef.current = contentLockAtPoint(scrollerRef.current, clientX, clientY);
  }, []);

  /* There is no bare-letter toggle for the reading strip.
   *
   * `F` used to be one, and it was the odd press out: every other bare letter is
   * about a tool or a column, while the strip is entered by picking the passage it
   * frames — a double-click on a paragraph, a `⌘`-drag, or a note card that carries
   * the page and the place — and left with `Esc`. A key that can open a band over
   * whatever the reader happens to be looking at, from anywhere in the window and
   * with no passage in mind, was one accidental press away from the wrong strip.
   */

  /**
   * The band as a scroll mark should remember it, or null when it is not drawn.
   *
   * Read when a mark is recorded — a resting offset is the place the band was left
   * at — so it measures what the overlay is actually drawing: the passage the band
   * is locked to, or where it stands in the reading area, plus the height it had.
   * The saved strip it stands for travels too, so walking back names the card the
   * reader was reading rather than leaving the column pointing at the last one.
   */
  const readScrollBand = useCallback((): PdfScrollBand | null => {
    const stage = stageRef.current;
    const lock = contentLockRef.current;
    return bandSnapshot({
      on: focusModeRef.current,
      heightPt: stripHeightRef.current,
      stripId: displayStripIdRef.current,
      lock: lock ? { page: lock.page, fracY: lock.fracY } : null,
      centerY: parkedCenterYRef.current,
      stageHeight: stage ? stage.getBoundingClientRect().height : 0,
    });
  }, []);

  /**
   * The third thing a place is: where the notes column stood.
   *
   * The column is its own scroller, in a component the viewer does not own, so its
   * box is handed up (`registerListScroller`) and its place is read and written here
   * — beside the page's, because a step has to move both. A click in the column is
   * the gesture that makes the two matter together: the list is scrolled to the card
   * the reader clicked, and the page jumps to that card's passage, so going back has
   * to undo both or the column is left pointing at the card they just came from.
   */
  const notesPlace = useNotesScrollPlace({
    pageTop: () => scrollerRef.current?.scrollTop ?? 0,
    canRecord: () => pendingPageRestore.current === null,
  });
  const readNotesPlace = notesPlace.read;
  const applyNotesPlace = notesPlace.apply;

  /**
   * The scroller's place: which page is being read, and the marks the history
   * walks. Both are read from what is on screen, so they live together.
   */
  const scrollerPlace = useScrollerPlace({
    pdf,
    scrollerRef,
    layout: pageLayout,
    jumpingToPage,
    onPageShown: setCurrentPage,
    relayout: {
      zoom,
      railOpen: showThumbs,
      railWidth,
      // The room the page gave up. The documents overlay is not part of it: it
      // covers the page rather than shrinking it, so only the pages rail moves
      // the page's own box.
      sideWidth: showThumbs ? railWidth : 0,
    },
    band: readScrollBand,
    notes: readNotesPlace,
  });

  /**
   * Write down the place the reader is standing on *before* a move takes them away.
   *
   * `useScrollerPlace` records places where the scroller came to rest, which is what
   * keeps a flick through the document from filling the history. A press is different:
   * it happens at a moment of the reader's choosing, and the three parts of the place
   * are read live at it — the page (which may have moved inside the recorder's
   * debounce), the band, and where the notes column is scrolled to. That last one is
   * the point of it: a card clicked in the column is a place left, and the list often
   * stopped scrolling a fraction of a second before the press, so a mark written from
   * the resting page alone would carry the offset from before.
   *
   * It is also the mark the step back lands on: without it a card click would be a
   * jump from an offset the history never wrote, and back would go to the place before
   * the reader had finished scrolling to the card they clicked.
   */
  const rememberPlace = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    dispatch(
      recordPdfScrollPosition({
        top: scroller.scrollTop,
        band: readScrollBand(),
        notes: readNotesPlace(),
      }),
    );
  }, [dispatch, readNotesPlace, readScrollBand]);

  /**
   * A band that changed while the page stood still is still news about the place
   * the reader is on.
   *
   * Parking a saved strip with the reader's page already on it (`keepScroll`), a
   * resize of the band and a step onto a mark with a different band all move what
   * the place *was* without moving the scroller, so nothing else would record it.
   * The mark is rewritten in place — the offset is the same one — and the recording
   * debounce's later answer for that offset rewrites it to the same thing. The
   * column's place travels with it, because a place is all three of its parts and
   * this is the one place that writes a mark for a page that did not move.
   */
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!pdf || !scroller) return;
    // A park that is still being answered is not a place yet: the restore is about
    // to move the scroll to the strip, and the mark it leaves is the place worth
    // keeping (`parkSavedStrip` writes the request, `usePlaceRestore` answers it).
    if (pendingPageRestore.current !== null) return;
    rememberPlace();
  }, [displayStripId, focusMode, pdf, pendingPageRestore, rememberPlace, stripHeight]);

  /** Put the page column's own offset on it. */
  const applyPan = useCallback((next: PanPoint) => {
    const pages = scrollerRef.current?.querySelector<HTMLElement>("[data-pages]");
    if (!pages) return;
    pages.style.setProperty("--pan-x", `${next.x}px`);
    pages.style.setProperty("--pan-y", `${next.y}px`);
    /* The offset is on the column *only* while there is one: a transformed element is a
       composited layer of its own, and this one is the whole document — see `.pages` in
       the stylesheet for what that costs a scroll. React does not own this attribute, so
       a re-render of the column leaves it alone, exactly as it leaves `--pan-x` alone. */
    pages.toggleAttribute("data-panned", next.x !== 0 || next.y !== 0);
  }, []);

  /**
   * Drop that offset: the reader has taken a place some other way, so the scroll
   * offsets are the truth again and the pages must sit exactly where they say.
   */
  const resetPan = useCallback(() => {
    panRef.current = NO_PAN;
    applyPan(NO_PAN);
  }, [applyPan]);

  /**
   * The corrections that hold the reader's place: the point a zoom keeps still,
   * and the page corner a layout change keeps still.
   */
  useScrollAnchor({
    scrollerRef,
    zoomAnchorRef,
    layoutAnchorRef,
    layoutZoomRef,
    scrollerPlace,
    settleScrollTop: (top) => dispatch(settleActivePdfScroll(top)),
    pan: panRef,
    applyPan,
    restoreHoldUntil,
    transient,
    trigger: { zoom, layout: pageLayout },
    activeKey,
  });

  const scrollScrollerTo = useCallback((node: HTMLElement, block: "start" | "center"): number | null => {
    const scroller = scrollerRef.current;
    if (!scroller) return null;
    // The jump decides where the pages sit, so the zoom's own offset goes first and
    // the offset arithmetic below measures the pages where the scroll puts them.
    resetPan();
    const scrollerRect = scroller.getBoundingClientRect();
    const nodeRect = node.getBoundingClientRect();
    let top = nodeRect.top - scrollerRect.top + scroller.scrollTop;
    if (block === "center") {
      top -= Math.max(0, (scrollerRect.height - nodeRect.height) / 2);
    } else {
      top -= 12;
    }
    let left = scroller.scrollLeft;
    const overflowsLeft = nodeRect.left < scrollerRect.left - 1;
    const overflowsRight = nodeRect.right > scrollerRect.right + 1;
    // A page wider than the window overflows both sides; leave the horizontal
    // pan where the reader put it. A facing page that sits entirely off to one
    // side is brought in. Two Pages is that case.
    if (overflowsRight && !overflowsLeft) {
      left += nodeRect.right - scrollerRect.right + 12;
    } else if (overflowsLeft && !overflowsRight) {
      left += nodeRect.left - scrollerRect.left - 12;
    }
    const offset = Math.max(0, top);
    scroller.scrollTo({ top: offset, left: Math.max(0, left) });
    // What the offset was *asked* to be: the scroller clamps it to its own end, and
    // a restore checks the readback against that (`restoreScroll.ts`).
    return offset;
  }, [resetPan]);

  const goToPage = useCallback((index: number) => {
    const scroller = scrollerRef.current;
    const node = scroller?.querySelector<HTMLElement>(`[data-page="${index}"]`);
    if (!scroller || !node) return;
    const shown = spreadStart(index, pageLayoutRef.current);
    jumpingToPage.current = shown;
    setCurrentPage(shown);
    scrollScrollerTo(node, "start");
    window.setTimeout(() => {
      if (jumpingToPage.current === shown) jumpingToPage.current = null;
    }, 400);
  }, [scrollScrollerTo]);

  /**
   * Find in document: the query, its hits, and stepping between them. The hook
   * owns the box, because the hits and the hit the reader is on are what the
   * viewer draws; `App` only says which page to show.
   */
  const search = usePdfSearch({
    pdf,
    scrollerRef,
    inputRef: searchInputRef,
    layoutRef: pageLayoutRef,
    jumpingToPage,
    showSpreadStart: setCurrentPage,
    showPage: goToPage,
    scrollTo: scrollScrollerTo,
    zoom,
  });


  const fitWidth = useCallback(() => {
    const scroller = scrollerRef.current;
    const pages = pdfRef.current?.pages;
    const first = pages?.[0];
    if (!scroller || !first) return;
    // Fit is the reader asking for the page to fill the area: any offset a zoom
    // left behind would draw it off-centre against everything measured from here.
    resetPan();
    const rect = scroller.getBoundingClientRect();
    const widths = pages.slice(0, 2).map((page) => page.width);
    applyZoom(
      fitZoom(scroller.clientWidth, widths, pageLayoutRef.current),
      rect.left + rect.width / 2,
      rect.top + 24,
    );
  }, [applyZoom, resetPan]);

  /**
   * Switch Single Page / Two Pages without touching the zoom.
   *
   * The page the reader is on is measured first. After the pair (or the column)
   * lays out, that page is put back at the same place in the window. A spread
   * that fits stays centred; a spread wider than the window keeps the page's
   * left edge, so the facing page is the one beside it.
   */
  const choosePageLayout = useCallback((next: PageLayout) => {
    if (next === pageLayoutRef.current) return;
    // The corner this measures is the page's place, so it is measured with the
    // pages sitting exactly where their scroll offsets say.
    resetPan();
    const scroller = scrollerRef.current;
    const page = currentPageRef.current;
    const node = scroller?.querySelector<HTMLElement>(`[data-page="${page}"]`);
    if (scroller && node) {
      const scrollerRect = scroller.getBoundingClientRect();
      const nodeRect = node.getBoundingClientRect();
      layoutAnchorRef.current = {
        page,
        top: nodeRect.top - scrollerRect.top,
        left: nodeRect.left - scrollerRect.left,
      };
    } else {
      layoutAnchorRef.current = null;
    }
    setPageLayout(next);
  }, [resetPan]);


  const bumpZoom = useCallback(
    (factor: number) => {
      const scroller = scrollerRef.current;
      const cursor = cursorRef.current;
      if (!scroller) {
        const next = clamp(zoomRef.current * factor, MIN_ZOOM, MAX_ZOOM);
        zoomRef.current = next;
        setZoom(next);
        return;
      }
      const rect = scroller.getBoundingClientRect();
      applyZoom(
        zoomRef.current * factor,
        cursor?.x ?? rect.left + rect.width / 2,
        cursor?.y ?? rect.top + rect.height / 2,
      );
    },
    [applyZoom],
  );


  /**
   * Put the band back the way the mark the reader is standing on had it.
   *
   * A place is not only an offset: walking back to a passage read with the band
   * parked on a saved strip has to bring that band back — its height, the row it
   * stands for, and the words it is locked to — or the reader arrives at the right
   * page with the band still naming whatever they were reading afterwards, usually
   * somewhere off screen, which reads as "the step did nothing".
   *
   * The lock is in page coordinates and is written before the offset, so the scroll
   * event that follows lays the band out against the pages' new boxes. A mark with
   * no band turns focus mode off: that place was read without one, and leaving the
   * band on would keep it pointing at a passage the reader has walked away from.
   */
  const applyScrollBand = useCallback(
    (band: PdfScrollBand | null) => {
      if (!band) {
        setFocusMode(false);
        return;
      }
      const stage = stageRef.current;
      const placement = bandPlacement(band, stage ? stage.getBoundingClientRect().height : 0);
      contentLockRef.current = placement.lock;
      parkedCenterYRef.current = placement.centerY;
      const maxHeightPt = maxStripHeightForPage(band.lock?.page);
      const height = clamp(band.heightPt, MIN_STRIP, maxHeightPt);
      // The layout pass reads the ref, not the render: the band must be the height
      // of the place being walked to in the frame the scroll lands, not the next.
      stripHeightRef.current = height;
      setStripHeight(height, maxHeightPt);
      setDisplayStripId(band.stripId);
      setFocusMode(true);
    },
    [maxStripHeightForPage, setDisplayStripId, setFocusMode, setStripHeight],
  );

  /**
   * Back walks to the previous mark's offset (`prev` of the mark we leave).
   * Forward walks to the next mark's `current`. The index moves first, so the
   * scroll event that follows names a place the list already stands on and the
   * recorder does not append it. The mark's band goes back with the offset: a
   * place is where the page is **and** what was reading it.
   *
   * The notes column is the third part, and it moves in the same press rather than
   * after it: the page, the band and the column's own scroll are one place, and the
   * step that restored only the first two would land on the right passage with the
   * column still on the card the reader left. A place that names a strip also points
   * the column at that card, so arriving at a note is *shown* to be about the note —
   * the same mark a badge's click leaves — without scrolling the column away from the
   * offset it has just been given. Neither direction is special: the answer is about
   * the place being arrived at, so going forward to a note marks it exactly as coming
   * back to one does.
   */
  const stepPdfScrollHistory = useCallback((direction: -1 | 1) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    // Whatever the step lands on, the place it leaves has to be one the forward
    // button can come back to — including a scroll that is still inside the
    // recorder's debounce.
    rememberPlace();
    const before = store.getState().app.pdfScrollIndex;
    dispatch(direction < 0 ? goToPreviousPdfScroll() : goToNextPdfScroll());
    const next = store.getState().app;
    if (next.pdfScrollIndex === before) return;
    const wanted = activePdfScrollOffset(next);
    if (wanted == null) return;
    const band = activePdfScrollBand(next);
    const notes = activePdfScrollNotes(next);
    applyScrollBand(band);
    applyNotesPlace(notes);
    /* A place that names a strip points the column at that card — the ring and the
       wobble a badge's click gives it — so arriving at a note, forwards or back, is
       *shown* to be about that note and not only about the page.

       Where the card is put is decided by whether the place knows where the column was.
       It usually does, and then the list is left exactly where the step has just put it:
       the column's own offset is part of the place, and re-placing the card on the
       list's line would scroll away from it. A place recorded before the column had a
       place of its own knows nothing, and there the card is also placed — pointing at a
       card nobody can see is no answer, so that case is answered the way a badge is.

       A place with no strip answers with no strip, which drops the mark the last place
       left: the column shows where the reader *is*. And the popped-out column is not in
       this window, so there is nothing here to point at either. */
    if (!notesDetached) {
      dispatch(stripMarked({ id: band?.stripId ?? null, place: notes == null }));
    }
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const top = Math.min(wanted, max);
    if (top !== wanted) dispatch(settleActivePdfScroll(top));
    scroller.scrollTop = top;
    // A step that lands on the offset it is already on emits no scroll event, and a
    // band whose lock changed without the page moving still has to be drawn there.
    layoutOverlaysRef.current();
    window.requestAnimationFrame(() => layoutOverlaysRef.current());
  }, [applyNotesPlace, applyScrollBand, dispatch, notesDetached, rememberPlace]);

  /**
   * Scroll so a point on a page sits just under the top of the window.
   *
   * `point` is CSS px on the page at zoom 1 — the space a PDF destination
   * resolves to. `null` is the top of the page. Horizontal pan moves only
   * when that x is off screen, so a centred page is not yanked sideways by a
   * link whose x is already in view.
   */
  const scrollToPdfDestination = useCallback((pageNumber: number, point: { left: number; top: number } | null) => {
    const scroller = scrollerRef.current;
    const node = scroller?.querySelector<HTMLElement>(`[data-page="${pageNumber}"]`);
    if (!scroller || !node) return;
    const shown = spreadStart(pageNumber, pageLayoutRef.current);
    jumpingToPage.current = shown;
    setCurrentPage(shown);
    if (!point) {
      scrollScrollerTo(node, "start");
    } else {
      const scrollerRect = scroller.getBoundingClientRect();
      const nodeRect = node.getBoundingClientRect();
      const scale = zoomRef.current || 1;
      const top = nodeRect.top - scrollerRect.top + scroller.scrollTop + point.top * scale - 12;
      let left = scroller.scrollLeft;
      const pointX = nodeRect.left + point.left * scale;
      if (pointX < scrollerRect.left + 12) left += pointX - scrollerRect.left - 12;
      else if (pointX > scrollerRect.right - 12) left += pointX - scrollerRect.right + 12;
      const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const maxLeft = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
      scroller.scrollTo({
        top: Math.min(maxTop, Math.max(0, top)),
        left: Math.min(maxLeft, Math.max(0, left)),
      });
    }
    window.setTimeout(() => {
      if (jumpingToPage.current === shown) jumpingToPage.current = null;
    }, 400);
  }, [scrollScrollerTo]);

  const followPdfDestination = useCallback((dest: unknown) => {
    const loaded = pdfRef.current;
    if (!loaded) return;
    const seq = ++pdfLinkSeq.current;
    void resolvePdfLinkDestination(loaded.document, dest, (pageNumber) => {
      return loaded.pages[pageNumber - 1]?.pdfPage ?? null;
    }).then((target) => {
      if (!target || seq !== pdfLinkSeq.current || pdfRef.current !== loaded) return;
      scrollToPdfDestination(target.pageNumber, target.point);
    }).catch((cause: unknown) => {
      console.error(cause);
    });
  }, [scrollToPdfDestination]);

  const runPdfNamedAction = useCallback((action: string) => {
    const loaded = pdfRef.current;
    if (!loaded) return;
    const count = loaded.pages.length;
    const current = currentPageRef.current;
    if (action === "NextPage") scrollToPdfDestination(Math.min(count, current + 1), null);
    else if (action === "PrevPage") scrollToPdfDestination(Math.max(1, current - 1), null);
    else if (action === "FirstPage") scrollToPdfDestination(1, null);
    else if (action === "LastPage") scrollToPdfDestination(count, null);
    else if (action === "GoBack") stepPdfScrollHistory(-1);
    else if (action === "GoForward") stepPdfScrollHistory(1);
  }, [scrollToPdfDestination, stepPdfScrollHistory]);

  const openPdfExternalUrl = useCallback((url: string) => {
    void openExternalLink(url).catch((cause: unknown) => {
      console.error(cause);
    });
  }, []);

  pdfLinkActionsRef.current = {
    goToDestination: followPdfDestination,
    executeNamedAction: runPdfNamedAction,
    openExternal: openPdfExternalUrl,
  };

  /**
   * One Escape press: close the outermost overlay the viewer has open.
   *
   * One layer per press. While the reading strip is on it is the first layer, ahead
   * of the event log, the band's menu, the search bar and the notes column;
   * `escapeDismiss.ts` holds the order and the reasoning. Returns whether anything
   * was actually closed, so the caller only claims the key when the press did
   * something.
   *
   * The closers are a table rather than a chain of `if`s: the list, not this
   * function, decides what Escape means.
   */
  const closeOverlays = useCallback((): boolean => {
    const closers: Record<EscapeLayer, () => void> = {
      eventLog: () => setEventLogOpen(false),
      stripMenu: () => setStripMenu(null),
      search: search.closeSearch,
      notesPanel: () => setNotesPanelOpen(false),
      band: () => setFocusMode(false),
    };
    const closing = closedByEscape({
      eventLog: eventLogOpen,
      stripMenu: stripMenu !== null,
      search: search.open,
      notesPanel: notesPanelOpen,
      band: focusMode,
    });
    if (!closing) return false;
    closers[closing]();
    return true;
  }, [eventLogOpen, focusMode, notesPanelOpen, search.closeSearch, search.open, stripMenu]);

  openSearchRef.current = search.openSearch;
  stepHitRef.current = search.stepHit;
  openWithPickerRef.current = () => {
    void openWithPicker();
  };
  openAppWindowRef.current = () => {
    void openAppWindow().catch((cause) => {
      console.error(cause);
      setSavedToast("Could not open a new window.");
    });
  };
  const historyShortcuts = useHistoryShortcuts();
  const undoHistoryRef = useRef(historyShortcuts.undo);
  const redoHistoryRef = useRef(historyShortcuts.redo);
  undoHistoryRef.current = historyShortcuts.undo;
  redoHistoryRef.current = historyShortcuts.redo;

  /**
   * The app menu, with this window's commands. The eight intents are read through
   * a ref: the menu outlives any one render and must run the newest of each.
   *
   * Close Window is the one that is not this window's to run: the menu's action
   * fires in whichever full window installed it, and the window in front may be a
   * notes column or a viewer opened on a passage, so it closes the *focused*
   * window instead (`closeFocusedWindow`).
   */
  const menuCommands = useRef<AppMenuCommands>({
    open: () => openWithPickerRef.current(),
    newWindow: () => openAppWindowRef.current(),
    closeWindow: () => void closeFocusedWindow(),
    undo: () => undoHistoryRef.current(),
    redo: () => redoHistoryRef.current(),
    find: () => openSearchRef.current(),
    findNext: () => stepHitRef.current(1),
    findPrevious: () => stepHitRef.current(-1),
  });
  useAppMenu({ isWindowOfItsOwn: isReferenceViewer, commands: menuCommands });


  /**
   * The band's centre in stage coordinates: where the reading hole is drawn.
   *
   * The band's place on screen is its place on the page, so a content lock is what
   * it rides; the parked screen height is only the fallback for a band with no page
   * under it. `layoutFocusOverlay` draws the hole from this, and the column's own
   * toggle anchors on it — both have to agree on where the reader is.
   */
  const bandCenterY = useCallback((stage: HTMLElement): number => {
    const stageRect = stage.getBoundingClientRect();
    let centerY = parkedCenterYRef.current ?? stageRect.height / 2;
    const lock = contentLockRef.current;
    if (lock) centerY = stageYFromContentLock(stage, scrollerRef.current, lock) ?? centerY;
    return centerY;
  }, []);

  /**
   * The screen point a layout change scales the page around: the reader's place,
   * never the pointer.
   *
   * In focus mode the band *is* the passage being read, so its centre is what stays
   * put and the page shrinks or grows around it. Otherwise the reader is reading
   * from the top of the page area, and that line is what stays put. `zoomAnchorInArea`
   * carries the rest of the argument — in particular why the pointer must not decide
   * this, which is what used to walk the page down a step on every column toggle.
   */
  const layoutZoomAnchor = useCallback(
    (scroller: HTMLElement) => {
      const stage = stageRef.current;
      const bandY =
        focusModeRef.current && stage
          ? stage.getBoundingClientRect().top + bandCenterY(stage)
          : null;
      return zoomAnchorInArea(scroller.getBoundingClientRect(), bandY);
    },
    [bandCenterY],
  );

  /**
   * The page area's measured size, and what a column toggle or a pinch does to the
   * zoom. Both are answers to the same question — how big is the page area now —
   * so they are measured in one place.
   */
  const stage = useStageZoom({
    stageRef,
    scrollerRef,
    pdfOpen: pdf !== null,
    zoomRef,
    layoutZoomRef,
    layoutZoomAnchor,
    applyZoom,
    transient,
    captureZoomAnchor,
    cursorRef,
    layoutColumns: { eventLogOpen, notesPanelOpen, notesDetached, view },
  });

  /**
   * The band and the note badges: where they are, and what moves them. The pass
   * is the same one the reader's scroll, a zoom and a column toggle all ask for.
   */
  const layout = useBandLayout({
    stageRef,
    scrollerRef,
    overlayRef: focusOverlayRef,
    badgeNodes: remarkNodes,
    strips: badgedStripsRef,
    bandCenterY,
    focusModeRef,
    layoutRef: pageLayoutRef,
    stripHeightRef,
    zoomRef,
    dragLockRef,
    contentLockRef,
    drawScaleRef,
    trigger: {
      focusMode,
      pdfOpen: pdf !== null,
      docKey: activeKey,
      stripCount: badged.length,
      stage: stage.size,
      layout: pageLayout,
      stripHeight,
      zoom,
    },
  });
  layoutOverlaysRef.current = layout.layoutOverlays;

  /**
   * Show this tab's PDF. Its notes follow, because the notes column reads the
   * document that is on screen. A tab that is already showing is left alone:
   * choosing it again must not reload the pages under the reader.
   */
  const selectPdfTab = useCallback((documentId: number) => {
    const chosen = store.getState().pdfTabs.tabs.find((entry) => entry.documentId === documentId);
    if (!chosen) return;
    if (openDocRef.current?.path === chosen.path) {
      dispatch(tabActivated(documentId));
      const { tabs, activeId } = store.getState().pdfTabs;
      persistOpenedTabs(tabs.map((tab) => tab.documentId), activeId);
      return;
    }
    const previous = store.getState().pdfTabs.activeId;
    dispatch(tabActivated(documentId));
    const { tabs, activeId } = store.getState().pdfTabs;
    persistOpenedTabs(tabs.map((tab) => tab.documentId), activeId);
    // Already open in this window: switch synchronously with zero reload.
    if (activateOpenPath(chosen.path, chosen.name)) return;
    void openViaLibrary(chosen.path, chosen.name).then((opened) => {
      if (!opened && previous != null) {
        dispatch(tabActivated(previous));
        const reverted = store.getState().pdfTabs;
        persistOpenedTabs(reverted.tabs.map((tab) => tab.documentId), reverted.activeId);
      }
    });
  }, [activateOpenPath, dispatch, openDocRef, openViaLibrary, persistOpenedTabs]);

  /**
   * Close this tab. The one on screen, closed, gives way to its neighbour; the
   * last one leaves the page empty. The id is kept so ⌘⇧T can open it again.
   */
  const closePdfTab = useCallback((documentId: number) => {
    const closing = store.getState().pdfTabs.tabs.find((tab) => tab.documentId === documentId);
    const wasActive = store.getState().pdfTabs.activeId === documentId;
    dispatch(tabClosed(documentId));
    const { tabs, activeId } = store.getState().pdfTabs;
    persistOpenedTabs(tabs.map((tab) => tab.documentId), activeId);
    if (closing) evictPath(closing.path);
    if (!wasActive) return;
    const next = selectActivePdfTab(store.getState());
    if (!next) {
      closePdf();
      return;
    }
    if (openDocRef.current?.path === next.path) return;
    if (activateOpenPath(next.path, next.name)) return;
    void openViaLibrary(next.path, next.name).then((opened) => {
      if (!opened) closePdf();
    });
  }, [activateOpenPath, closePdf, dispatch, evictPath, openDocRef, openViaLibrary, persistOpenedTabs]);

  /**
   * Tear a tab out of the strip into a viewer window of its own and remove it
   * from this window's open tabs list.
   */
  const detachPdfTab = useCallback(
    (documentId: number, clientPoint: { x: number; y: number }) => {
      if (detachingTabIdsRef.current.has(documentId)) return;
      const tab = store.getState().pdfTabs.tabs.find((entry) => entry.documentId === documentId);
      if (!tab) return;
      detachingTabIdsRef.current.add(documentId);
      void (async () => {
        try {
          const dropPoint = await clientToScreenPoint(clientPoint);
          await openDocumentViewerWindow({
            documentId: tab.documentId,
            filePath: tab.path,
            documentName: tab.name,
            ...(dropPoint ? { dropPoint } : {}),
          });
        } catch (cause) {
          console.error(cause);
          setSavedToast("Could not open the document's window.");
          return;
        } finally {
          detachingTabIdsRef.current.delete(documentId);
        }
        const wasActive = store.getState().pdfTabs.activeId === documentId;
        dispatch(tabDetached(documentId));
        const { tabs, activeId } = store.getState().pdfTabs;
        persistOpenedTabs(tabs.map((entry) => entry.documentId), activeId);
        evictPath(tab.path);
        if (!wasActive) return;
        const next = selectActivePdfTab(store.getState());
        if (!next) {
          closePdf();
          return;
        }
        if (openDocRef.current?.path === next.path) return;
        if (activateOpenPath(next.path, next.name)) return;
        void openViaLibrary(next.path, next.name).then((opened) => {
          if (!opened) closePdf();
        });
      })();
    },
    [activateOpenPath, closePdf, dispatch, evictPath, openDocRef, openViaLibrary, persistOpenedTabs, setSavedToast],
  );

  /**
   * Accept a detached PDF window dropped onto the main window's PDF tab bar:
   * close that window and open the PDF back into the main window at `insertIndex`.
   */
  const dockWindowPdf = useCallback(
    (payload: WindowDockPayload, insertIndex: number) => {
      const closeSourceAndFocus = () => {
        void closeWindowByLabel(payload.sourceLabel);
        void focusCurrentWindow();
      };
      if (payload.documentId !== null) {
        const currentTabs = store.getState().pdfTabs.tabs;
        const existingIndex = currentTabs.findIndex((tab) => tab.documentId === payload.documentId);
        // `insertIndex` is the final slot in the list after removing any existing
        // copy of this document; map to `tabInsertedAt`'s pre-removal gap index.
        const gapIndex =
          existingIndex >= 0 && existingIndex < insertIndex ? insertIndex + 1 : insertIndex;
        dispatch(
          tabInsertedAt({
            tab: {
              documentId: payload.documentId,
              path: payload.filePath,
              name: payload.documentName,
            },
            index: gapIndex,
          }),
        );
        const { tabs, activeId } = store.getState().pdfTabs;
        persistOpenedTabs(tabs.map((tab) => tab.documentId), activeId);
        closeSourceAndFocus();
        if (openDocRef.current?.path !== payload.filePath) {
          if (!activateOpenPath(payload.filePath, payload.documentName)) {
            void openViaLibrary(payload.filePath, payload.documentName);
          }
        }
        return;
      }
      pendingDockInsertIndexRef.current = insertIndex;
      closeSourceAndFocus();
      void openViaLibrary(payload.filePath, payload.documentName).then((opened) => {
        if (!opened && pendingDockInsertIndexRef.current === insertIndex) {
          pendingDockInsertIndexRef.current = null;
        }
      });
    },
    [activateOpenPath, dispatch, openDocRef, openViaLibrary, persistOpenedTabs],
  );

  /**
   * Single-clicking a PDF in the Library selects it and pops it up as a tab
   * (or focuses its existing tab without duplicating), persisting to `app_state_library_pdf`.
   */
  const selectLibraryDocument = useCallback(
    (document: PdfDocumentListItem) => {
      dispatch(
        libraryTabsOpened([
          {
            documentId: document.id,
            path: document.file_path,
            name: document.name,
          },
        ]),
      );
      const { tabs, activeId } = store.getState().libraryTabs;
      persistLibraryTabs(tabs.map((tab) => tab.documentId), activeId);
    },
    [dispatch, persistLibraryTabs],
  );

  /** Selecting a Library tab also selects and reveals that PDF in the Library view. */
  const selectLibraryTab = useCallback(
    (documentId: number) => {
      const chosen = store.getState().libraryTabs.tabs.find((tab) => tab.documentId === documentId);
      if (!chosen) return;
      dispatch(libraryTabActivated(documentId));
      setLibraryRevealDocumentId(documentId);
      const { tabs, activeId } = store.getState().libraryTabs;
      persistLibraryTabs(tabs.map((tab) => tab.documentId), activeId);
    },
    [dispatch, persistLibraryTabs],
  );

  /** Close a Library tab, advancing selection to its neighbour (or empty when last). */
  const closeLibraryTab = useCallback(
    (documentId: number) => {
      const wasActive = store.getState().libraryTabs.activeId === documentId;
      dispatch(libraryTabClosed(documentId));
      const { tabs, activeId } = store.getState().libraryTabs;
      persistLibraryTabs(tabs.map((tab) => tab.documentId), activeId);
      if (wasActive && activeId !== null) {
        setLibraryRevealDocumentId(activeId);
      }
    },
    [dispatch, persistLibraryTabs],
  );

  /**
   * Tear a Library tab out into a new window whose default view is Library view
   * opened directly on that PDF.
   */
  const detachLibraryTab = useCallback(
    (documentId: number, clientPoint: { x: number; y: number }) => {
      if (detachingLibraryTabIdsRef.current.has(documentId)) return;
      const tab = store.getState().libraryTabs.tabs.find((entry) => entry.documentId === documentId);
      if (!tab) return;
      detachingLibraryTabIdsRef.current.add(documentId);
      void (async () => {
        try {
          const dropPoint = await clientToScreenPoint(clientPoint);
          await openDocumentViewerWindow({
            documentId: tab.documentId,
            filePath: tab.path,
            documentName: tab.name,
            initialView: "library",
            ...(dropPoint ? { dropPoint } : {}),
          });
        } catch (cause) {
          console.error(cause);
          setSavedToast("Could not open the document's library window.");
          return;
        } finally {
          detachingLibraryTabIdsRef.current.delete(documentId);
        }
        const wasActive = store.getState().libraryTabs.activeId === documentId;
        dispatch(libraryTabDetached(documentId));
        const { tabs, activeId } = store.getState().libraryTabs;
        persistLibraryTabs(tabs.map((entry) => entry.documentId), activeId);
        if (wasActive && activeId !== null) {
          setLibraryRevealDocumentId(activeId);
        }
      })();
    },
    [dispatch, persistLibraryTabs, setSavedToast],
  );

  /**
   * Accept a detached window dropped onto the main window's Library tab bar:
   * close the dragged window and insert/select its PDF in Library view at `insertIndex`.
   */
  const dockWindowLibraryPdf = useCallback(
    (payload: WindowDockPayload, insertIndex: number) => {
      const closeSourceAndFocus = () => {
        void closeWindowByLabel(payload.sourceLabel);
        void focusCurrentWindow();
      };
      const commitInsert = (documentId: number, path: string, name: string) => {
        const currentTabs = store.getState().libraryTabs.tabs;
        const existingIndex = currentTabs.findIndex((tab) => tab.documentId === documentId);
        const gapIndex =
          existingIndex >= 0 && existingIndex < insertIndex ? insertIndex + 1 : insertIndex;
        dispatch(
          libraryTabInsertedAt({
            tab: { documentId, path, name },
            index: gapIndex,
          }),
        );
        const { tabs, activeId } = store.getState().libraryTabs;
        persistLibraryTabs(tabs.map((tab) => tab.documentId), activeId);
        setLibraryRevealDocumentId(documentId);
        closeSourceAndFocus();
      };

      if (payload.documentId !== null) {
        commitInsert(payload.documentId, payload.filePath, payload.documentName);
        return;
      }

      void (async () => {
        try {
          const documents = await dispatch(pdfDocumentApi.endpoints.listDocuments.initiate()).unwrap();
          const matched = documents.find((entry) => entry.file_path === payload.filePath);
          if (matched) {
            commitInsert(matched.id, matched.file_path, matched.name);
            return;
          }
        } catch (cause) {
          console.error(cause);
        }
        closeSourceAndFocus();
      })();
    },
    [dispatch, persistLibraryTabs],
  );

  /** Resolve the document this detached viewer window holds, for top-bar drag docking. */
  const getDockableDocument = useCallback(() => {
    if (view === "library") {
      const activeLibTab = selectActiveLibraryTab(store.getState());
      if (activeLibTab) {
        return {
          documentId: activeLibTab.documentId,
          filePath: activeLibTab.path,
          documentName: activeLibTab.name,
        };
      }
    }
    const activeTab = selectActivePdfTab(store.getState());
    if (activeTab) {
      return {
        documentId: activeTab.documentId,
        filePath: activeTab.path,
        documentName: activeTab.name,
      };
    }
    const filePath = openPathRef.current ?? viewerRequest?.filePath ?? null;
    if (!filePath) return null;
    let documentId = openDocumentIdRef.current ?? viewerRequest?.documentId ?? null;
    if (documentId === null) {
      const label = currentLabel();
      if (label.startsWith(DOCUMENT_VIEWER_PREFIX)) {
        const parsed = Number.parseInt(label.slice(DOCUMENT_VIEWER_PREFIX.length), 10);
        if (Number.isSafeInteger(parsed) && parsed >= 1) documentId = parsed;
      } else if (label.startsWith(LIBRARY_VIEWER_PREFIX)) {
        const parsed = Number.parseInt(label.slice(LIBRARY_VIEWER_PREFIX.length), 10);
        if (Number.isSafeInteger(parsed) && parsed >= 1) documentId = parsed;
      }
    }
    const documentName =
      activeLibraryTab?.name ?? pdfRef.current?.sourceName ?? fileNameFromPath(filePath);
    return { documentId, filePath, documentName };
  }, [activeLibraryTab, pdfRef, view, viewerRequest]);

  const tabDockPreview = useWindowTabDock({
    isViewerWindow,
    view,
    tabBarRef,
    libraryTabBarRef,
    getOpenDocument: getDockableDocument,
    onDockDrop: dockWindowPdf,
    onDockLibraryDrop: dockWindowLibraryPdf,
  });

  /**
   * ⌘⇧T. The closed ids are a stack: the last one closed is the one opened.
   * Works in both PDF view (reopens closed PDF tab) and Library view (reopens closed Library tab).
   */
  const reopenClosedTab = useCallback(() => {
    if (view === "library") {
      const closedIds = selectClosedLibraryIds(store.getState());
      const id = closedIds[closedIds.length - 1];
      if (id == null) return;
      void (async () => {
        let documents: PdfDocumentListItem[];
        try {
          documents = await dispatch(pdfDocumentApi.endpoints.listDocuments.initiate()).unwrap();
        } catch {
          setSavedToast("Could not reopen that document.");
          return;
        }
        const document = documents.find((entry) => entry.id === id);
        if (!document) {
          dispatch(libraryTabForgotten(id));
          setSavedToast("That document is no longer available.");
          return;
        }
        dispatch(
          libraryTabsOpened([
            {
              documentId: document.id,
              path: document.file_path,
              name: document.name,
            },
          ]),
        );
        const { tabs, activeId } = store.getState().libraryTabs;
        persistLibraryTabs(tabs.map((tab) => tab.documentId), activeId);
        setLibraryRevealDocumentId(document.id);
      })();
      return;
    }

    const closedIds = selectClosedPdfIds(store.getState());
    const id = closedIds[closedIds.length - 1];
    if (id == null) return;
    void (async () => {
      let documents: PdfDocumentListItem[];
      try {
        documents = await dispatch(pdfDocumentApi.endpoints.listDocuments.initiate()).unwrap();
      } catch {
        setSavedToast("Could not reopen that document.");
        return;
      }
      const document = documents.find((entry) => entry.id === id);
      if (!document) {
        dispatch(tabForgotten(id));
        setSavedToast("That document is no longer available.");
        return;
      }
      if (openDocRef.current?.path === document.file_path) {
        dispatch(tabsOpened([{
          documentId: document.id,
          path: document.file_path,
          name: document.name,
        }]));
        const { tabs, activeId } = store.getState().pdfTabs;
        persistOpenedTabs(tabs.map((tab) => tab.documentId), activeId);
        return;
      }
      await openViaLibrary(document.file_path, document.name);
    })();
  }, [dispatch, openDocRef, openViaLibrary, persistLibraryTabs, persistOpenedTabs, setSavedToast, view]);

  /** Close this window — the traffic light by another route. */
  const closeAppWindow = useCallback(() => {
    if (!isTauri()) return;
    void getCurrentWindow()
      .close()
      .catch((cause) => console.error(cause));
  }, []);

  /**
   * ⌘W: put away the thing in front.
   *
   * `closeCommand.ts` holds the order — the markdown popup, then the active tab
   * in the current view (PDF tab or Library tab), then the window.
   */
  const closeOnCommandW = useCallback((): boolean => {
    const activeTabId = store.getState().pdfTabs.activeId;
    const activeLibId = store.getState().libraryTabs.activeId;
    const layer = closedByCommandW({
      view,
      isWindowOfItsOwn: isViewerWindow,
      pdfOpen: pdfRef.current !== null,
      activeTabId,
      activeLibraryTabId: activeLibId,
      noteDialogOpen: Boolean(document.querySelector(".note-backdrop")),
    });
    if (layer === "note-dialog") return false;
    if (layer === "pdf-tab") {
      // A document with no tab — opened while the backend was down — is still the
      // document in front, and closing it is the same removal without the row.
      if (activeTabId !== null) closePdfTab(activeTabId);
      else closePdf();
    } else if (layer === "library-tab") {
      if (activeLibId !== null) closeLibraryTab(activeLibId);
    } else {
      closeAppWindow();
    }
    return true;
  }, [closeAppWindow, closeLibraryTab, closePdf, closePdfTab, isViewerWindow, view]);

  /**
   * The keyboard: every key the viewer answers, in one order. The map itself is
   * `useViewerShortcuts`; this only says what it may act on.
   */
  useViewerShortcuts({
    view,
    switchView,
    pdf,
    focusMode,
    annotationMode,
    annotationDraft,
    annotationMove,
    annotationMenu,
    highlightMenu,
    setAnnotationMove,
    setAnnotationDraft,
    setAnnotationError,
    setAnnotationMenu,
    setAnnotationMode,
    setHighlightMenu,
    setEventLogOpen,
    toggleRail: () => dispatch(railToggled()),
    setStripHeight,
    closeOverlays,
    eventLogOpen,
    search,
    searchInputRef,
    stepPdfScrollHistory,
    bumpZoom,
    fitWidth,
    toggleNotesPanel,
    revealNotesWindow,
    openWithPicker,
    reopenClosedTab,
    closeOnCommandW,
    stripHeightRef,
    zoomRef,
    toggleHighlightPenRef,
    toggleAnnotationToolRef,
    nudgeFocusStripRef,
    openAppWindowRef,
  });




  /**
   * Put a page point on the reading line.
   *
   * The one piece of maths behind both "stand on this saved strip" and "show me
   * that annotation": scroll the page until `fracY` of it sits `pointOffsetPx`
   * below `STRIP_LINE_FRACTION` of the stage, and report where it ended up — short
   * of the line at either end of the document, where the scroll clamps.
   *
   * The placement is returned rather than only written, because the restore that
   * asked for it has to know where the scroll went: a write the box was not big
   * enough to take is a request answered by nothing (`restoreScroll.ts`).
   */
  const alignPagePoint = useCallback(
    (node: HTMLElement, fracY: number, pointOffsetPx: number): StripPlacement | null => {
      const scroller = scrollerRef.current;
      const stage = stageRef.current;
      if (!scroller || !stage) return null;
      const stageRect = stage.getBoundingClientRect();
      const pageRect = node.getBoundingClientRect();
      if (stageRect.height <= 0 || pageRect.height <= 0) return null;
      const placement = placeStripPoint({
        stageHeight: stageRect.height,
        lineFraction: STRIP_LINE_FRACTION,
        pageTop: pageRect.top - stageRect.top,
        pageHeight: pageRect.height,
        fracY,
        pointOffsetPx,
        scrollTop: scroller.scrollTop,
        maxScrollTop: scroller.scrollHeight - scroller.clientHeight,
      });
      scroller.scrollTop = placement.scrollTop;
      return placement;
    },
    [],
  );

  /**
   * The band's own version of that: the strip is placed by its **centre** (that is
   * what the band is drawn around, and what it rides the page by), so half a band
   * below the line is where the band's *start* sits on it. Centring the band on the
   * line instead pushed the start of a tall strip out of the top of the viewport.
   */
  const alignStripUnderBand = useCallback(
    (node: HTMLElement, fracY: number): StripPlacement | null => {
      const bandPx = stripScreenPx(stripHeightRef.current, zoomRef.current);
      const placement = alignPagePoint(node, fracY, bandPx / 2);
      if (!placement) return null;
      parkedCenterYRef.current = placement.centerY;
      layout.layoutOverlays();
      return placement;
    },
    [alignPagePoint, layout],
  );

  /** Put an annotation pin's point directly on the 1/5 reading line, without parking a band. */
  const alignAnnotationPoint = useCallback(
    (node: HTMLElement, fracY: number): StripPlacement | null => alignPagePoint(node, fracY, 0),
    [alignPagePoint],
  );

  /**
   * Where a document opens, and where the app starts: the page a click asked for
   * (and the strip it asked to stand on), and the last document on launch.
   *
   * Declared down here, after the band's layout, because a strip restore has to
   * move the scroll and the band together. The page area's measured size goes with
   * it: the restore waits for a box it can actually scroll in, which is what stops
   * a window opened on a note from landing on page one (`restoreScroll.ts`).
   */
  const scrollPageTop = useCallback(
    (node: HTMLElement) => scrollScrollerTo(node, "start"),
    [scrollScrollerTo],
  );

  /**
   * Put a remembered line at the top of the window.
   *
   * The fractions are of the page, measured when the reader left the file, so
   * the line comes back after this open has fitted the page to the window.
   */
  const scrollToPlace = useCallback(
    (node: HTMLElement, place: { fracY: number; fracX: number }) => {
      const scroller = scrollerRef.current;
      if (!scroller) return null;
      resetPan();
      const scrollerRect = scroller.getBoundingClientRect();
      const nodeRect = node.getBoundingClientRect();
      if (nodeRect.height <= 0) return null;
      const pageTop = nodeRect.top - scrollerRect.top + scroller.scrollTop;
      const top = Math.max(0, pageTop + place.fracY * nodeRect.height);
      let left = scroller.scrollLeft;
      if (nodeRect.width > scrollerRect.width) {
        const pageLeft = nodeRect.left - scrollerRect.left + scroller.scrollLeft;
        left = Math.max(0, pageLeft + place.fracX * nodeRect.width);
      }
      scroller.scrollTo({ top, left });
      return top;
    },
    [resetPan],
  );

  usePlaceRestore({
    pdf,
    scrollerRef,
    jumpingToPage,
    pendingPage: pendingPageRestore,
    pendingStrip: pendingStripRestore,
    pendingAnnotation: pendingAnnotationRestore,
    pendingScroll: pendingScrollRestore,
    skipUntilZoom: skipRestoreUntilZoom,
    restoreTick,
    zoom,
    area: stage.size,
    scrollToPage: scrollPageTop,
    scrollToPlace,
    alignStripUnderBand,
    alignAnnotationPoint,
    foundAnnotation: setFoundAnnotationId,
    // The spread's first page, so Two Pages names the page the counter and the
    // rail agree on — the same answer a jump gives (`goToPage`).
    showPage: (page) => setCurrentPage(spreadStart(page, pageLayoutRef.current)),
    holdUntil: restoreHoldUntil,
    // A window opened on a passage opens *that* document: opening the last one read
    // first would race the request, and show the wrong file until it lost.
    restoreOnLaunch: !isViewerWindow,
    recents,
    openRecent: openViaLibrary,
  });

  const nudgeFocusStrip = useCallback(
    (deltaY: number) => {
      const stage = stageRef.current;
      if (!stage) return;
      const stageRect = stage.getBoundingClientRect();
      let current = parkedCenterYRef.current ?? stageRect.height / 2;
      const lock = contentLockRef.current;
      if (lock) current = stageYFromContentLock(stage, scrollerRef.current, lock) ?? current;
      const next = current + deltaY;
      const clientX = cursorRef.current?.x ?? stageRect.left + stageRect.width / 2;
      commitStripCenter(clientX, stageRect.top + next, next);
      layout.layoutOverlays();
    },
    [commitStripCenter, layout],
  );
  nudgeFocusStripRef.current = nudgeFocusStrip;

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    cursorRef.current = { x: event.clientX, y: event.clientY };
    // The hole takes no pointer events, so `:hover` never reaches it. The
    // brighter borders are this class instead, toggled while the pointer is
    // inside the band.
    const band = focusOverlayRef.current?.querySelector(".focus-band");
    if (!(band instanceof HTMLElement)) return;
    const rect = band.getBoundingClientRect();
    const inside =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    band.classList.toggle("is-hot", inside);
  };

  const onStagePointerLeave = () => {
    focusOverlayRef.current?.querySelector(".focus-band")?.classList.remove("is-hot");
  };

  /**
   * `⌘` + left-drag chooses the display strip.
   *
   * The press is one edge of the area and the pointer the other, so the reader
   * sizes the band by drawing it: a paragraph, three lines, half a page — whatever
   * the drag covers becomes the reading hole. It works on the page and on the
   * band itself (in focus mode the hole is a surface, not a dead zone), which is
   * what makes re-choosing a strip one gesture instead of a dismissal and a
   * double-click.
   *
   * While the drag is live the area is drawn as a marquee (`.strip-select`,
   * `style` written per move, no render), and the band is committed on release
   * through exactly the path a paragraph double-click uses: the height in points,
   * and the centre parked on the page under the stage's middle. Committing only
   * on release is what keeps the band from following the pointer through a
   * gesture that was meant as a click.
   *
   * The geometry is `stripSelectBand`'s; this only measures the stage and hands
   * the result on.
   */
  const startStripSelect = (event: ReactPointerEvent<HTMLDivElement>) => {
    const stage = stageRef.current;
    if (!stage) return;
    // Non-null from here, but the handlers at the bottom of this function are
    // hoisted declarations, which TypeScript does not narrow through: this alias
    // is the reference they use.
    const host = stage;
    const target = event.target;
    // The search field and a note badge are controls of their own: a press on
    // them is theirs, `⌘` or not.
    if (
      target instanceof Element &&
      (target.closest(".search-bar") || target.closest(".remark-marker"))
    ) {
      return;
    }

    // No text selection and no native drag: the gesture is the app's.
    event.preventDefault();
    const pointerId = event.pointerId;
    host.setPointerCapture(pointerId);
    host.classList.add("selecting");
    window.getSelection()?.removeAllRanges();

    const marquee = stripSelectRef.current;
    const stageRect = host.getBoundingClientRect();
    const startY = event.clientY - stageRect.top;
    const pressedPage = pageElementAtPoint(scrollerRef.current, event.clientX, event.clientY);
    // Two Pages: the area being drawn belongs to the page under the press, not
    // the whole stage. The facing page stays outside the strip.
    const drawnPage = pageLayoutRef.current === "two" ? pressedPage : null;
    const pressedPageNumber = Number(pressedPage?.dataset.page);
    const maxHeightPt = maxStripHeightForPage(
      Number.isFinite(pressedPageNumber) ? pressedPageNumber : null,
    );

    /** Draw one frame of the area, and keep it: the release commits the last one. */
    const show = (band: ReturnType<typeof stripSelectBand>) => {
      if (marquee) {
        marquee.style.display = band.chosen ? "block" : "none";
        marquee.style.top = `${band.top}px`;
        marquee.style.height = `${band.height}px`;
        if (drawnPage) {
          const box = host.getBoundingClientRect();
          const pageRect = drawnPage.getBoundingClientRect();
          const span = pageHoleSpan(
            box.width,
            pageRect.left - box.left,
            pageRect.right - box.left,
          );
          marquee.style.left = `${span.left}px`;
          marquee.style.right = "auto";
          marquee.style.width = `${span.width}px`;
        } else {
          marquee.style.left = "0";
          marquee.style.right = "0";
          marquee.style.width = "";
        }
      }
      return band;
    };
    const measure = (clientY: number) => {
      const box = host.getBoundingClientRect();
      return stripSelectBand({
        startY,
        currentY: clientY - box.top,
        stageHeight: box.height,
        zoom: zoomRef.current || 1,
        minHeightPt: MIN_STRIP,
        maxHeightPt,
      });
    };

    function detach() {
      host.classList.remove("selecting");
      if (marquee) marquee.style.display = "none";
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerup", onUp);
      host.removeEventListener("pointercancel", onCancel);
      stopOnBlur();
      if (host.hasPointerCapture(pointerId)) host.releasePointerCapture(pointerId);
    }

    // A marquee the window took away chooses nothing: there is no release point to
    // commit, so the same `detach` that ends a cancelled drag ends this one.
    const stopOnBlur = endDragOnBlur(detach);

    function onMove(move: PointerEvent) {
      show(measure(move.clientY));
    }

    function onUp(up: PointerEvent) {
      const box = host.getBoundingClientRect();
      const band = measure(up.clientY);
      detach();
      // A press that did not travel is a `⌘`-click: it chooses nothing and leaves
      // the strip exactly as it was.
      if (!band.chosen) return;

      const centerY = band.top + band.height / 2;
      stripHeightRef.current = band.heightPt;
      setStripHeight(band.heightPt, maxHeightPt);
      // The band rides the page under its centre. In Single Page that point is
      // the stage's own middle rather than the pointer, because the area is the
      // full width of the stage and the pointer may have left the page sideways.
      // In Two Pages the area is one page, so the lock is that page's centre —
      // the stage's middle may be the facing page.
      const pageRect = drawnPage?.getBoundingClientRect();
      const commitX = pageRect ? pageRect.left + pageRect.width / 2 : box.left + box.width / 2;
      commitStripCenter(commitX, box.top + centerY, centerY);
      // A chosen area is a place to read, not a saved strip: a later resize writes
      // no row.
      setDisplayStripId(null);
      setFocusMode(true);
      layout.layoutOverlays();
      requestAnimationFrame(layout.layoutOverlays);
    }

    function onCancel() {
      detach();
    }

    host.addEventListener("pointermove", onMove);
    host.addEventListener("pointerup", onUp);
    host.addEventListener("pointercancel", onCancel);
  };

  /**
   * Every press on the viewer, by button: `⌘` + left draws the strip, the middle
   * button pans the page in both directions.
   */
  const onStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // `⌘` + left button: the drag that follows draws the strip (see
    // `startStripSelect`). `Ctrl` is the same key on other platforms, and is what
    // this app's other `⌘` shortcuts accept.
    if (pdf && event.button === 0 && (event.metaKey || event.ctrlKey)) {
      startStripSelect(event);
      return;
    }
    if (event.button !== 1 || !pdf) return;
    // Middle-button drag pans the document on both axes. A page is often wider
    // than the window — zoomed in, or reading two pages — and a vertical-only
    // pan left the far end of every line reachable only by the wheel's sideways
    // gesture or the scrollbar, which is a poor answer to "drag the paper
    // around". The scroll is a plain `scrollTop` / `scrollLeft` write, so the
    // scroll spy and the strip's scroll re-layout both pick it up exactly as
    // they do for a wheel scroll. The band no longer takes the press, so the
    // gesture works inside the reading hole as well.
    const scroller = scrollerRef.current;
    const stage = stageRef.current;
    if (!scroller || !stage) return;
    event.preventDefault();
    const pointerId = event.pointerId;
    stage.setPointerCapture(pointerId);
    stage.classList.add("panning");
    const startX = event.clientX;
    const startY = event.clientY;
    const startScrollLeft = scroller.scrollLeft;
    const startScrollTop = scroller.scrollTop;

    const onMove = (move: PointerEvent) => {
      // The paper follows the pointer: dragging right brings what was off the
      // left edge into view, which is the direction a hand expects from a page
      // it has grabbed.
      scroller.scrollLeft = startScrollLeft - (move.clientX - startX);
      scroller.scrollTop = startScrollTop - (move.clientY - startY);
    };
    const onUp = () => {
      stage.classList.remove("panning");
      stage.removeEventListener("pointermove", onMove);
      stage.removeEventListener("pointerup", onUp);
      stage.removeEventListener("pointercancel", onUp);
      stopOnBlur();
      if (stage.hasPointerCapture(pointerId)) stage.releasePointerCapture(pointerId);
    };
    // The pan already scrolled; there is nothing to finish, only to stop — but the
    // `panning` cursor has to come off, which is what `onUp` does.
    const stopOnBlur = endDragOnBlur(onUp);
    stage.addEventListener("pointermove", onMove);
    stage.addEventListener("pointerup", onUp);
    stage.addEventListener("pointercancel", onUp);
  };

  /**
   * A wheel over the band scrolls the document, like a wheel over the page.
   *
   * The band lives in the focus overlay, a layer *beside* the scroller rather
   * than inside it, so a wheel over it has no scrollable ancestor to act on: with
   * the pointer over the reading hole the page simply would not scroll. The band
   * used to answer the press by moving instead, which is what made the hole a
   * dead zone for every gesture. It is not a drag surface any more, so the wheel
   * is handed to the scroller the pages live in — pixel deltas, both axes, and
   * the same line/page units a real scroller would apply — and the strip re-lays
   * out from the scroll event that follows, exactly as it does for any other
   * scroll.
   *
   * `Ctrl` / `⌘` + wheel is the zoom gesture, which the stage already owns: that
   * event is left alone so pinch-to-zoom over the band still zooms.
   */
  const onFocusWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey) return;
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroller.clientHeight : 1;
    // `Shift` + wheel is how a mouse scrolls sideways, which is the one thing a
    // real scroller does that the raw deltas do not say; a trackpad already
    // sends `deltaX` on its own.
    const sideways = event.shiftKey && event.deltaX === 0;
    scroller.scrollTop += (sideways ? 0 : event.deltaY) * unit;
    scroller.scrollLeft += (sideways ? event.deltaY : event.deltaX) * unit;
  };

  const onEdgeResize = (edge: "top" | "bottom") => (event: ReactPointerEvent<HTMLDivElement>) => {
    // `⌘` belongs to the other gesture: a drag that starts on a border chooses a
    // new area rather than resizing this one, so the press is left to the stage.
    if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
    const overlay = focusOverlayRef.current;
    const stage = stageRef.current;
    if (!overlay || !stage) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    handle.classList.add("dragging");
    overlay.classList.add("resizing");

    const startTop = Number.parseFloat(overlay.style.getPropertyValue("--hole-top")) || 0;
    const startHeight =
      Number.parseFloat(overlay.style.getPropertyValue("--hole-height")) ||
      stripScreenPx(stripHeightRef.current, zoomRef.current);
    const startBottom = startTop + startHeight;
    const pointerId = event.pointerId;
    const startPointerY = event.clientY;
    let lastPoint = { x: event.clientX, y: startPointerY };
    const grabbedEdgeY = stage.getBoundingClientRect().top + (edge === "top" ? startTop : startBottom);
    const grabOffset = startPointerY - grabbedEdgeY;
    const zoom = zoomRef.current || 1;
    const maxHeightPt = maxStripHeightForPage();
    const minHole = MIN_STRIP * zoom;
    const maxHole = maxHeightPt * zoom;
    dragLockRef.current = { holeTop: startTop, holeHeight: startHeight };

    const applyHole = (clientX: number, clientY: number, commit: boolean) => {
      const stageRect = stage.getBoundingClientRect();
      const y = clientY - grabOffset - stageRect.top;
      let newTop = startTop;
      let newHole = startHeight;
      if (edge === "top") {
        newHole = clamp(startBottom - y, minHole, maxHole);
        newTop = startBottom - newHole;
      } else {
        newHole = clamp(y - startTop, minHole, maxHole);
        newTop = startTop;
      }
      const nextHeight = newHole / zoom;
      stripHeightRef.current = nextHeight;
      setStripHeight(nextHeight, maxHeightPt);
      dragLockRef.current = { holeTop: newTop, holeHeight: newHole };
      cursorRef.current = { x: clientX, y: clientY };
      if (commit) {
        const nextCenter = newTop + newHole / 2;
        commitStripCenter(clientX, stageRect.top + nextCenter, nextCenter);
      }
      layout.layoutOverlays();
    };

    const onMove = (move: PointerEvent) => {
      lastPoint = { x: move.clientX, y: move.clientY };
      applyHole(lastPoint.x, lastPoint.y, false);
    };
    const onUp = (up: PointerEvent) => {
      applyHole(up.clientX, up.clientY, true);
      stop();
    };
    /** The drag ends: drop the classes and listeners, and keep the hole it chose. */
    const stop = () => {
      dragLockRef.current = null;
      handle.classList.remove("dragging");
      overlay.classList.remove("resizing");
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      stopOnBlur();
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      layout.layoutOverlays();
    };
    // Interrupted, the resize commits at the last place the pointer was: the hole
    // is already that size on screen, so ending it anywhere else would snap it.
    const stopOnBlur = endDragOnBlur(() => {
      applyHole(lastPoint.x, lastPoint.y, true);
      stop();
    });
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };

  const parkFocusAtPoint = useCallback(
    (clientX: number, clientY: number, target: EventTarget | null) => {
      if (!pdfRef.current) return false;
      if (!(target instanceof Element)) return false;
      /* A pin's inline editor is a text field standing on the page: a double-click in
         it picks a word, and there is no band to park. */
      if (target.closest(".page-annotation-editor")) return false;
      /* Before the page's own meaning of a double-click: a press that landed on a pin
         is about that pin, so it opens the writing for editing and parks no band
         (`editAnnotationAtPress`) — and it takes off the band the page was focused
         on, because the pin is what was asked for, not the strip behind it. This is
         the only place the two gestures are told apart — the page's double-click and
         its selection guard both arrive here. */
      if (editAnnotationAtPress(clientX, clientY, target)) return true;
      // The band's note badge is its own click target: a double-click on it must
      // not also park the band under the pointer.
      if (
        target.closest(".search-bar") ||
        target.closest(".empty") ||
        target.closest(".remark-marker")
      ) {
        return false;
      }
      if (!target.closest(".page-shell") && !target.closest(".pages") && !target.closest(".focus-overlay")) {
        return false;
      }

      cursorRef.current = { x: clientX, y: clientY };
      const stage = stageRef.current;
      const stageRect = stage?.getBoundingClientRect();
      const pageEl = (target instanceof Element ? target.closest<HTMLElement>("[data-page]") : null)
        ?? pageElementAtPoint(scrollerRef.current, clientX, clientY);

      // Focusing a page makes it the current one, which scrolls the pages rail
      // to its thumbnail. No document scroll: the strip is parked where the
      // user just clicked, so moving the scroller would slide out from under it.
      const focusedPage = Number(pageEl?.dataset.page);
      if (Number.isFinite(focusedPage)) setCurrentPage(focusedPage);

      if (stage && stageRect && pageEl) {
        const pageRect = pageEl.getBoundingClientRect();
        const zoom = zoomRef.current || 1;
        const x = (clientX - pageRect.left) / zoom;
        const y = (clientY - pageRect.top) / zoom;
        const liveBoxes = paragraphBoxesFromTextLayer(pageEl, zoom);
        const fallbackBoxes = pdfRef.current?.pages.find(
          (page) => page.index === Number(pageEl.dataset.page),
        )?.text.runs ?? [];
        const pageNumber = Number(pageEl.dataset.page);
        const maxHeightPt = maxStripHeightForPage(Number.isFinite(pageNumber) ? pageNumber : null);
        // `slack` is the opening built in, so the passage is framed on arrival
        // instead of after a couple of `]` presses.
        const paragraph = findParagraphAt(liveBoxes.length > 0 ? liveBoxes : fallbackBoxes, x, y, {
          minHeight: MIN_STRIP,
          maxHeight: maxHeightPt,
          slack: DOUBLE_CLICK_SLACK,
        });
        if (paragraph) {
          const holeTop = pageRect.top - stageRect.top + paragraph.top * zoom;
          const holeHeight = paragraph.height * zoom;
          stripHeightRef.current = paragraph.height;
          setStripHeight(paragraph.height, maxHeightPt);
          const nextCenter = holeTop + holeHeight / 2;
          commitStripCenter(clientX, stageRect.top + nextCenter, nextCenter);
        } else {
          commitStripCenter(clientX, clientY, clientY - stageRect.top);
        }
      } else if (stage && stageRect) {
        commitStripCenter(clientX, clientY, clientY - stageRect.top);
      }
      window.getSelection()?.removeAllRanges();
      // A double-click parks the band on a passage, not on a row: whatever strip
      // it was showing before, this one has not been saved.
      setDisplayStripId(null);
      setFocusMode(true);
      layout.layoutOverlays();
      requestAnimationFrame(layout.layoutOverlays);
      return true;
    },
    [commitStripCenter, editAnnotationAtPress, layout, maxStripHeightForPage, setStripHeight],
  );

  /**
   * Open a saved strip: put the display strip on it.
   *
   * Park the display strip on a saved strip, in the document that is already
   * open. Shared by the Library tab (after it has opened the document), the docked
   * panel (where it always is), and a note badge's double-click.
   *
   * `keepScroll` parks the band where the strip already is on screen instead of
   * scrolling the page to bring the strip to the reading line. That is the badge's
   * case: the badge is hanging on the strip in view, so scrolling would move the
   * page out from under the passage the reader is looking at — and out from under
   * the badge they just pressed.
   *
   * The parameter is the strip's *band*, not the whole row (`StripBand`): the band
   * needs a page, a place on it and an id, and that is exactly what a window that
   * was asked to stand on a note over the bridge receives.
   */
  const parkSavedStrip = useCallback(
    (strip: StripBand, options: { keepScroll?: boolean } = {}) => {
      // The place the press is leaving, written down before the park moves anything.
      rememberPlace();
      const pageHeight = strip.page_height > 0 ? strip.page_height : 1;
      const fracY = (strip.top + strip.height / 2) / pageHeight;
      const lock = { page: strip.page_number, fracY };
      contentLockRef.current = lock;
      // The band now stands for this row: a resize is written back to it rather
      // than saved as another strip.
      setDisplayStripId(strip.id);
      const maxHeightPt =
        strip.page_height > 0
          ? Math.max(MIN_STRIP, strip.page_height)
          : maxStripHeightForPage(strip.page_number);
      const height = clamp(strip.height, MIN_STRIP, maxHeightPt);
      stripHeightRef.current = height;
      setStripHeight(height, maxHeightPt);
      setFocusMode(true);

      if (options.keepScroll) {
        // Where the strip's own centre is on screen right now, measured while the
        // page is still where the reader put it. The content lock is what keeps the
        // band there as the page moves afterwards.
        const stage = stageRef.current;
        parkedCenterYRef.current = stage
          ? stageYFromContentLock(stage, scrollerRef.current, lock)
          : null;
        layout.layoutOverlays();
        requestAnimationFrame(layout.layoutOverlays);
        return;
      }

      // The band has no screen position until the page is measured, which is what
      // the restore below does; until then it would draw in the old place.
      parkedCenterYRef.current = null;
      pendingAnnotationRestore.current = null;
      pendingScrollRestore.current = null;
      pendingStripRestore.current = { fracY };
      pendingPageRestore.current = strip.page_number;
      bumpRestore();
    },
    [
      bumpRestore,
      layout,
      maxStripHeightForPage,
      pendingAnnotationRestore,
      pendingPageRestore,
      pendingScrollRestore,
      pendingStripRestore,
      rememberPlace,
      setStripHeight,
    ],
  );

  /**
   * Put a referenced annotation pin on the 1/5 reading line and ring it once,
   * through the same `usePlaceRestore` pipeline that saved strips use.
   *
   * Routing pins through `usePlaceRestore` instead of a one-shot effect prevents
   * a fresh reference window's fit-to-width zoom and initial page restore from
   * racing or clobbering the pin scroll, and keeps the pin aligned across any
   * post-open scrollbar/layout rescale.
   */
  const spotSavedAnnotation = useCallback(
    (annotation: AnnotationSpot) => {
      rememberPlace();
      pendingStripRestore.current = null;
      pendingScrollRestore.current = null;
      pendingAnnotationRestore.current = {
        id: annotation.id,
        page_number: annotation.page_number,
        y: annotation.y,
      };
      pendingPageRestore.current = annotation.page_number;
      bumpRestore();
    },
    [
      bumpRestore,
      pendingAnnotationRestore,
      pendingPageRestore,
      pendingScrollRestore,
      pendingStripRestore,
      rememberPlace,
    ],
  );

  /**
   * A window opened on a passage: its document, and then the passage itself.
   *
   * The request is in this window's own query string, so it never changes; a
   * window that is not one of these has no request and nothing here runs.
   */
  useReferenceViewer({
    request: viewerRequest,
    openDocument: openViaLibrary,
    note: referenceStrip,
    annotation: referenceAnnotation,
    parkStrip: parkSavedStrip,
    revealStrip: setRevealStripId,
    spotAnnotation: spotSavedAnnotation,
  });

  /* ── A reference that lands in *this* window ──────────────────────────────
     A reference opens a viewer window of its own — unless a subwindow already
     has the note's document open, which is the window the click is answered in
     instead of stacking a second one on the same PDF (`openViewers.ts` decides
     which). These are the two answers that can land here: a message from the
     window that was clicked, and the click of a reference *inside* this window
     when this window is the one that already has the document (itself included).

     Both are what a reference viewer does when it opens on a passage — the band
     over the note's strip with the column's card marked and scrolled to, or the
     pin ringed on the reading line — so a warm window answers exactly like a new
     one, and the reader cannot tell which they got. */

  /* Publish what this window shows, so a click in any other window can find it.
     Written on every document change and withdrawn when the document is closed;
     the main window publishes too, and the readers leave it out (see
     `windowBridge.referencePlacementFor`). */
  useEffect(() => {
    publishViewerDocument(openPath);
  }, [openPath]);

  /**
   * Stand this window on a saved strip, the way a viewer window opened on the note
   * is told to.
   *
   * The band goes over the strip — focus mode on, the page scrolled so the strip
   * sits on the reading line — and the strip is named for the notes column, which
   * opens the folder holding it, marks the card (the wobble is the mark) and puts
   * it on the column's line. `setRevealStripId` is that request: the same one a
   * badge makes, answered by `StripList` in this window or in the window the
   * column was popped out into.
   *
   * `placeCard: false` is the one press that asks the column for nothing: the card's
   * own page picture, pressed in the column beside this page. The column marked the
   * card as the press began (the wobble), and the card is on screen by definition —
   * the picture is part of it — so naming it again would only scroll the list to put
   * it a fifth of the way down, sliding the card out from under the pointer still on
   * it. A press answered in a window of its own places the card: a window that had to
   * be opened has no place to keep, and the card is where the reader is taken.
   */
  const showStripHere = useCallback(
    (strip: StripBand, options: { placeCard?: boolean } = {}) => {
      // The passage is on the page, so the page comes up first: a window asked to
      // stand on a strip while it was browsing the Library would otherwise move
      // its band where nobody can see it.
      switchView("pdf");
      if (options.placeCard !== false) setRevealStripId(strip.id);
      parkSavedStrip(strip);
    },
    [parkSavedStrip, setRevealStripId, switchView],
  );

  /**
   * Show a note here: the band on its strip, the page scrolled under it.
   *
   * The web-build answer, and the "here" half of the shared rule below.
   */
  const showNoteHere = useCallback(
    (strip: StripBand, options: { placeCard?: boolean } = {}) => {
      showNotes();
      showStripHere(strip, options);
    },
    [showNotes, showStripHere],
  );

  /**
   * Show a pin here: the page scrolled so the pin's point sits on the reading
   * line — a fifth of the way down the page area — and the pin ringed once it can
   * be.
   *
   * The PDF view is brought on screen first: a request can arrive while the
   * Library tab is up, and scrolling a page nobody is looking at would look like
   * the click did nothing. The scroll waits for the pages either way, so the order
   * of these two calls only decides which render lays the page out.
   *
   * The focus band goes with it, and before the scroll (`clearReadingBand`). A window
   * that was standing on a note — the everyday case, since a note is what the reader
   * was reading when they followed a chip out of it — has focus mode on, which blurs
   * everything but that one strip; a pin revealed under it is dimmed, and can even be
   * off the part of the page the overlay leaves clear. A pin is a *point*, not a band,
   * so the passage the window was focused on is cleared, leaving the page plain and
   * the ringed pin the one thing to look at.
   */
  const showAnnotationHere = useCallback(
    (request: ShowAnnotationRequest) => {
      switchView("pdf");
      clearReadingBand();
      spotSavedAnnotation(request.annotation);
    },
    [clearReadingBand, spotSavedAnnotation, switchView],
  );

  /**
   * Show a passage where its document is — the one answer a note or a pin click gets.
   *
   * A card's page picture (in the Library's strips pane, the docked column, the
   * popped-out column), a `[note:<id>]` reference nested inside a note or a pin, and
   * an `[annotation:<id>]` reference all come through here, and the rule is the
   * document's (`showPassageInViewer` in `windowBridge.ts`):
   *
   * - **This window, when it has that document** — shown where the reader already is.
   *   That is what the column of the open PDF means, and what a nested reference
   *   pointing into the same document means.
   * - **The subwindow that has it** — told to stand on the passage and brought forward.
   *   One subwindow per document, never a second copy of the same file.
   * - **A window opened on it** — when nothing has that document at all.
   *
   * `selfMayAnswer: false` is the Library's, and it is the same for a note and for
   * a nested note inside one: the tab is where the library is browsed, not the page
   * being read, so the first answer is not available to it. A click there always
   * lands in a window of its own — the subwindow that already has the document,
   * raised and stood on its strip, or a new one when no subwindow has it.
   *
   * The plain web build has no second window at all, so the passage is shown in this
   * window when it has the document, and the document is opened here when it does
   * not — the one place a passage can be shown without a second webview.
   */
  const openPassageInWindow = useCallback(
    async (
      document: PassageDocument,
      target: PassageTarget,
      options: { selfMayAnswer?: boolean; placeCard?: boolean } = {},
    ) => {
      const selfMayAnswer = options.selfMayAnswer !== false;
      /** The window that has the document shows the passage itself. */
      const showHere = () => {
        // `placeCard` reaches the note's answer only: a pin is a point on the page and
        // has no card to place. And it is the *local* answer that carries it — the
        // bridge below is told nothing about it, because a window this one had to ask
        // is a window being opened, and an opened window places the card it was opened
        // on (see `showStripHere`).
        if (target.kind === "note") showNoteHere(target.strip, { placeCard: options.placeCard });
        else showAnnotationHere({ filePath: document.filePath, annotation: target.annotation });
      };

      if (isTauri()) {
        const outcome: PassageOutcome = await showPassageInViewer({
          document,
          self: { filePath: openPath, id: openDocumentId },
          target,
          selfMayAnswer,
        });
        if (outcome === "here") showHere();
        else if (outcome === "failed") {
          setSavedToast(
            target.kind === "note"
              ? "Could not open the note's window."
              : "Could not open the annotation's window.",
          );
        }
        return;
      }

      if (openPath === document.filePath) {
        // `selfMayAnswer` does not apply here: with no second window to open, this
        // one is the only place the passage can be shown at all.
        showHere();
        return;
      }
      // No second window: the only viewer there is opens the passage's document.
      const was = view;
      switchView("pdf");
      if (await openViaLibrary(document.filePath)) showHere();
      else switchView(was);
    },
    [
      openDocumentId,
      openPath,
      openViaLibrary,
      setSavedToast,
      showAnnotationHere,
      showNoteHere,
      switchView,
      view,
    ],
  );

  /* The other window's click: "you have this document, stand on this strip." */
  useEffect(() => {
    if (!isTauri()) return;
    return subscribe<unknown>(ViewerEvent.ShowNote, (payload) => {
      const request = parseShowNoteRequest(payload);
      if (!request || request.filePath !== openPathRef.current) return;
      showStripHere(request.strip);
    });
  }, [showStripHere]);

  /* The same, for a pin. */
  useEffect(() => {
    if (!isTauri()) return;
    return subscribe<unknown>(ViewerEvent.ShowAnnotation, (payload) => {
      const request = parseShowAnnotationRequest(payload);
      if (!request || request.filePath !== openPathRef.current) return;
      showAnnotationHere(request);
    });
  }, [showAnnotationHere]);

  /**
   * Show a referenced annotation: the page comes up with the pin's point a fifth of
   * the way down it, the pin ringed once, and nothing else moves.
   *
   * One function for every view — the docked column, the popped-out column, a note's
   * card, a pin's own writing and the Library tab — and the same rule a note
   * reference gets (`openPassageInWindow`): a pin whose document this window has is
   * shown here, one whose document a subwindow has moves that window onto it, and only
   * a pin no window has opens one of its own. It is not a reading window of its own:
   * what a reference asks for is where the thing is.
   *
   * The Library passes `selfMayAnswer: false`, for the reason a note click there
   * does: the tab browses the library rather than reading the page, so a chip pressed
   * in it lands in a window — the subwindow raised and scrolled onto the pin, or one
   * opened on it — instead of turning the tab into the PDF view. The two kinds of
   * reference are the same gesture and get the same answer.
   */
  const showReferencedAnnotation = useCallback(
    async (annotation: AnnotationWithDocument, options: { selfMayAnswer?: boolean } = {}) => {
      const document = annotation.pdf_document;
      if (!document) return;
      await openPassageInWindow(
        { filePath: document.file_path, id: document.id },
        {
          kind: "annotation",
          annotation: { id: annotation.id, page_number: annotation.page_number, y: annotation.y },
        },
        options,
      );
    },
    [openPassageInWindow],
  );

  /**
   * The annotation a reference-viewer window was opened for, once the document is
   * up: put its point on the reading line and ring it.
   *
   * Nothing is parked and focus mode stays off — the reader asked to see a place,
   * not to read one band of the page. The page's own height is what turns the
   * stored point into the fraction the scroll maths wants; without it the point
   * cannot be placed and the effect waits for the next render.
   */

  /* ── the popped-out notes window ──────────────────────────────
     The main window stays the source of truth for everything the notes column
     needs to know: which PDF is open, which strip a badge asked to see, and
     which card should take the caret. It is sent as a snapshot; the data itself
     is fetched by each window from the backend, and kept fresh by the forwarded
     tag invalidations below. */

  /** The column has found and placed the card the badge asked for. */
  const clearReveal = useCallback(() => setRevealStripId(null), []);

  const notesContext: NotesContext = useMemo(
    () => ({
      document:
        pdf && openPath
          ? {
            filePath: openPath,
            documentName: pdf.sourceName ?? APP_TITLE,
            pageCount: pdf.pages.length,
          }
          : null,
      pathless: !!pdf && !openPath,
      revealId: revealStripId,
      pendingEditId: pendingNoteEditId,
    }),
    [openPath, pdf, pendingNoteEditId, revealStripId],
  );
  /**
   * The other window's side of the conversation: the snapshot it is sent, the
   * requests it makes, and the confirmations it sends back.
   */
  useNotesWindowBridge({
    detached: notesDetached,
    context: notesContext,
    // A card clicked in the popped-out column follows the same rule as one clicked
    // here: the strip is shown where its document is (`openPassageInWindow`), with the
    // column's word on whether its list wants the card placed (`placeCard`).
    openNote: (filePath, strip, openOptions) =>
      void openPassageInWindow(
        { filePath, id: strip.pdf_document_id },
        { kind: "note", strip },
        { placeCard: openOptions?.placeCard },
      ),
    clearReveal,
    clearPendingEdit: () => setPendingNoteEditId(null),
    revealNote: (strip) => void showReferencedNote(strip),
    revealAnnotation: (annotation) => void showReferencedAnnotation(annotation),
    adopt: watchNotesWindowClose,
    onDetachedChange: setNotesDetached,
  });

  /**
   * Show the remark a badge is announcing.
   *
   * The notes column opens on that strip's card: `StripList` owns the rest of it
   * — opening the card's folder, selecting it, and putting it on the column's
   * reading line — because it owns the list. The band and the page are left
   * alone: the badge is a note about a passage, not a request to scroll to it.
   */
  const openRemark = useCallback(
    (strip: Note) => {
      showNotes();
      setRevealStripId(strip.id);
    },
    [showNotes],
  );

  /**
   * Show the note a `[note:<id>]` reference inside another note points at.
   *
   * The same answer a card's page picture gives (`openNoteInWindow`): the note is
   * shown where its document is. A nested note is cross-document by design — it was
   * copied out of one document's note and pasted into another's, or into an
   * annotation's — so it is the *document* that decides: here when this window is
   * reading that PDF, in the subwindow that has it, or in a window opened for it.
   * Wherever it lands, the window shows the passage the way a window opened on it
   * would, so the reader cannot tell which answer they got.
   *
   * Only the strip's band travels: the note's writing is the card's, read from the
   * backend by whichever window shows it, the way every other card is.
   */
  const showReferencedNote = useCallback(
    async (strip: NoteWithDocument, options: { selfMayAnswer?: boolean } = {}) => {
      const document = strip.pdf_document;
      if (!document) return;
      await openPassageInWindow(
        { filePath: document.file_path, id: document.id },
        { kind: "note", strip },
        options,
      );
    },
    [openPassageInWindow],
  );

  /**
   * The click handler as the list receives it.
   *
   * A `useCallback` rather than an arrow in the JSX: it reaches every note card
   * through `MarkdownNote`, which is memoised, and a new function per render
   * would re-parse every note in the column each time the toast or a page tick
   * re-rendered this component.
   */
  const revealReferencedNote = useCallback(
    (strip: NoteWithDocument) => void showReferencedNote(strip),
    [showReferencedNote],
  );
  /**
   * The same click, made in the Library tab.
   *
   * One handler for both of the tab's note gestures — a card's page picture and a
   * `[note:<id>]` reference nested in a note — because they are one request: show me
   * that passage. The tab is where the library is browsed rather than the document
   * being read, so the request is never answered by this window: it goes to the
   * subwindow that already has the note's document, or to one opened for it
   * (`openStripFromNotes` and this both say `selfMayAnswer: false`). Answered here,
   * the tab would disappear into the PDF view — which is what a nested note used to
   * do whenever it pointed into the PDF that happened to be open.
   *
   * Memoised for the same reason as the handler above: it reaches every card through
   * `MarkdownNote`, which is memoised.
   */
  const revealReferencedNoteFromLibrary = useCallback(
    (strip: NoteWithDocument) => void showReferencedNote(strip, { selfMayAnswer: false }),
    [showReferencedNote],
  );
  /**
   * The same handle for an annotation reference.
   *
   * Memoised for the same reason as the note's: it reaches every note card through
   * `MarkdownNote`, and a new function per render would re-parse every card in the
   * column on each toast or page tick.
   */
  const revealReferencedAnnotation = useCallback(
    (annotation: AnnotationWithDocument) => void showReferencedAnnotation(annotation),
    [showReferencedAnnotation],
  );
  /**
   * The same chip, pressed in the Library tab.
   *
   * A pin is the third thing a note can point at, and the tab answers it the way it
   * answers the other two: in a window of its own. The Library browses the library
   * rather than reading the page, so a chip there must not switch the tab to the PDF
   * view — the subwindow that has the pin's document is raised and scrolled onto the
   * pin, or one is opened on it, and a PDF never gets a second subwindow.
   */
  const revealReferencedAnnotationFromLibrary = useCallback(
    (annotation: AnnotationWithDocument) =>
      void showReferencedAnnotation(annotation, { selfMayAnswer: false }),
    [showReferencedAnnotation],
  );

  /**
   * What the writing inside a pin needs, in one object that outlives a render.
   *
   * It reaches every page as a prop, so it has to be the same object until one of
   * its parts is: rebuilt inline in the column's props, it was a new prop for every
   * page on every render — which is what made a zoom step, or a scroll that asked
   * the window for one more render, redraw the whole document.
   */
  const annotationContent = useMemo(
    () => ({
      documentId: openDocumentId,
      onRevealNote: revealReferencedNote,
      onRevealAnnotation: revealReferencedAnnotation,
      onText: writeAnnotationText,
      onResize: writeAnnotationWidth,
      onMenu: openAnnotationMenu,
    }),
    [
      openAnnotationMenu,
      openDocumentId,
      revealReferencedAnnotation,
      revealReferencedNote,
      writeAnnotationText,
      writeAnnotationWidth,
    ],
  );
  /**
   * The badge's click: ask the column for the note — after the delay that a
   * double-click needs, when the answer would be to open the column.
   *
   * A badge is one control with two actions, and a double-click begins with the
   * click that would open the column. So a click that would *open* it waits
   * `REMARK_CLICK_DELAY_MS`; the second press drops it, and the band is parked
   * instead. Without the wait the column would slide open — and the page reflow
   * with it — on the way to a strip the reader asked to see on the page.
   *
   * A column that is already open has nothing to reflow: the click only reveals
   * a card in it, so it answers at once and a double-click simply does both.
   */
  /**
   * Hand a badge's element to the layout pass, which is the only code that can
   * place it: a badge cannot ride the page's scroll in CSS.
   */
  const registerRemarkNode = useCallback((id: number, node: HTMLButtonElement | null) => {
    if (node) remarkNodes.current.set(id, node);
    else remarkNodes.current.delete(id);
  }, []);

  const onRemarkClick = useCallback(
    (strip: Note, event: ReactMouseEvent<HTMLButtonElement>) => {
      // `detail` is 0 for a keyboard activation (Enter / Space), which can never
      // be the first half of a double-click: answer it at once. A popped-out
      // column counts as open for the same reason an open one does: nothing in
      // this window reflows, so there is no slide to wait out.
      if (event.detail === 0 || notesOnScreen) {
        openRemark(strip);
        return;
      }
      // The second press of a double-click: the delay on the first is still
      // running and `onRemarkDoubleClick` is about to drop it.
      if (remarkClickTimer.current !== null) return;
      remarkClickTimer.current = window.setTimeout(() => {
        remarkClickTimer.current = null;
        openRemark(strip);
      }, REMARK_CLICK_DELAY_MS);
    },
    [notesOnScreen, openRemark],
  );

  /**
   * The badge's double-click: put the saved strip itself on the page.
   *
   * Where it is, not at the reading line: the badge is hanging on that strip, so
   * the page stays exactly where it is and the band appears on the passage under
   * the pointer.
   */
  const onRemarkDoubleClick = useCallback(
    (strip: Note) => {
      if (remarkClickTimer.current !== null) {
        window.clearTimeout(remarkClickTimer.current);
        remarkClickTimer.current = null;
      }
      parkSavedStrip(strip, { keepScroll: true });
    },
    [parkSavedStrip],
  );

  /**
   * A document left the library. When it is the PDF on screen and one document
   * is left, that document is opened: the deleted row's library copy is already
   * gone, so resolving it would ask for a path that is no longer a file.
   * Otherwise resolve the deleted path once more. A file that is still there
   * (the delete did not own it) stays on screen. A file that is gone closes.
   */
  const onDocumentDeleted = useCallback(
    async (document: PdfDocumentListItem) => {
      dispatch(tabForgotten(document.id));
      dispatch(libraryTabForgotten(document.id));
      if (persistedOpenedStateRef.current) {
        const nextIds = persistedOpenedStateRef.current.ids.filter((id) => id !== document.id);
        const nextActive =
          persistedOpenedStateRef.current.activeId === document.id
            ? null
            : persistedOpenedStateRef.current.activeId;
        persistedOpenedStateRef.current = { ids: nextIds, activeId: nextActive };
      }
      if (persistedLibraryStateRef.current) {
        const nextIds = persistedLibraryStateRef.current.ids.filter((id) => id !== document.id);
        const nextActive =
          persistedLibraryStateRef.current.activeId === document.id
            ? null
            : persistedLibraryStateRef.current.activeId;
        persistedLibraryStateRef.current = { ids: nextIds, activeId: nextActive };
      }
      const remaining = pdfDocumentApi.endpoints.listDocuments.select()(store.getState()).data ?? [];
      const next = deletedOpenDocument(openDocRef.current?.path, document.file_path, remaining);
      if (next.action === "leave") {
        evictPath(document.file_path);
        return;
      }
      if (next.action === "open") {
        evictPath(document.file_path);
        setRecents((current) => dropRecent(current, document.file_path));
        if (!activateOpenPath(next.file_path, next.name)) {
          await openViaLibrary(next.file_path, next.name);
        }
        return;
      }
      try {
        await resolveDocument(
          {
            file_path: next.file_path,
            // This window was opened beside another. Resolving here must not
            // replace the document the app restores.
            ...(isViewerWindow ? { in_new_window: true } : {}),
          },
          false,
        ).unwrap();
      } catch (cause) {
        if (openDocRef.current?.path !== document.file_path) return;
        if ((cause as { status?: unknown }).status !== 404) return;
        evictPath(document.file_path);
        setRecents((current) => dropRecent(current, document.file_path));
        const nextTab = selectActivePdfTab(store.getState());
        if (nextTab) {
          if (!activateOpenPath(nextTab.path, nextTab.name)) {
            await openViaLibrary(nextTab.path, nextTab.name);
          }
          return;
        }
        closePdf();
        setError("That file is no longer available.");
      }
    },
    [activateOpenPath, closePdf, dispatch, evictPath, isViewerWindow, openDocRef, openViaLibrary, resolveDocument],
  );

  /**
   * The documents overlay asked to read this document.
   *
   * It opens as a tab — a PDF already open is shown, not loaded again — and the
   * PDF view comes forward so that tab is what is showing. The notes column
   * follows the document on screen. A file that can no longer be opened leaves
   * the reader on the Library, where the failure was already reported.
   */
  const openDocumentFromNotes = useCallback(
    async (document: PdfDocumentListItem) => {
      switchView("pdf");
      // Already open in this window (active or background tab): make sure it has
      // a tab and activate it synchronously without reloading from disk.
      if (
        openDocRef.current?.path === document.file_path ||
        activateOpenPath(document.file_path, document.name)
      ) {
        dispatch(tabsOpened([{
          documentId: document.id,
          path: document.file_path,
          name: document.name,
        }]));
        const { tabs, activeId } = store.getState().pdfTabs;
        persistOpenedTabs(tabs.map((tab) => tab.documentId), activeId);
        return;
      }
      if (!(await openViaLibrary(document.file_path, document.name))) switchView("library");
    },
    [activateOpenPath, dispatch, openDocRef, openViaLibrary, persistOpenedTabs],
  );

  /**
   * The Notes list asked to read this document somewhere else.
   *
   * "Open PDF in new window" is the other half of the open above: the same
   * library copy, resolved in a window of its own, so the page on screen here is
   * left exactly where it was. Nothing about this window changes — not the tab,
   * not the document, not the scroll — which is the point of asking for a second
   * one.
   *
   * A window that fails to open is reported here rather than there, because there
   * is nothing to show it in.
   */
  const openDocumentInNewWindow = useCallback(async (document: PdfDocumentListItem) => {
    try {
      await openDocumentViewerWindow({
        documentId: document.id,
        filePath: document.file_path,
        documentName: document.name,
      });
    } catch (cause) {
      console.error(cause);
      setSavedToast("Could not open the document's window.");
    }
  }, []);

  /**
   * The PDF view's documents overlay asked to inspect this document in the Library tab.
   *
   * Putting the overlay away keeps it from still standing over the page when the
   * reader switches back, and passing the document's id lets the Library select
   * that row, open its folder and display its strips beside it.
   */
  const openDocumentInLibrary = useCallback(
    (document: PdfDocumentListItem) => {
      dispatch(documentsPanelOpened(false));
      selectLibraryDocument(document);
      setLibraryRevealDocumentId(document.id);
      switchView("library");
    },
    [dispatch, selectLibraryDocument, switchView],
  );

  /**
   * The Library's strips pane asked to show a note.
   *
   * The same answer a card's page picture gives everywhere (`openPassageInWindow`),
   * with one difference the tab makes: this window never answers it. The note is
   * shown *beside* the Library — in the subwindow that has its document, or in one
   * opened for it — because clicking a note in the Library is the reader asking to
   * read that passage, not asking to swap the document in the window they are
   * browsing in, nor to leave the tab for the PDF view of the document they happen to
   * have open. A nested note inside a card is the same click and gets the same answer
   * (`revealReferencedNoteFromLibrary`), so the two gestures cannot disagree.
   */
  const openStripFromNotes = useCallback(
    async (document: PdfDocumentListItem, strip: Note) => {
      await openPassageInWindow(
        { filePath: document.file_path, id: document.id },
        { kind: "note", strip },
        { selfMayAnswer: false },
      );
    },
    [openPassageInWindow],
  );

  /**
   * Save the display strip, then hand the note over to its card.
   *
   * No dialog: the row is written immediately, the "Notes of this PDF" column
   * opens, and the new card's remark field takes focus. Cancelling the note
   * therefore leaves a saved strip with no note, which is a valid state.
   *
   * A band that is already showing a saved row — a card was clicked, or this
   * strip was saved a moment ago — is not saved twice: the new geometry is
   * written back to that row (`PATCH`) and nothing else moves. Opening the
   * column would reflow the page the reader just resized against, so the
   * confirmation is the toast and the remark badge following the band.
   *
   * The document row is resolved through the same cached query the notes panel
   * uses, so saving a strip and opening the panel cost one upsert between them.
   */
  const saveDisplayStrip = useCallback(async () => {
    const loaded = pdfRef.current;
    const lock = contentLockRef.current;
    const open = openDocRef.current;

    if (!loaded || !lock || !open) {
      setStripSaveState("error");
      setStripSaveMessage("Double-click a paragraph first, so there is a strip to save.");
      return;
    }

    const page = loaded.pages.find((candidate) => candidate.index === lock.page);
    if (!page) {
      setStripSaveState("error");
      setStripSaveMessage(`Page ${lock.page} is not loaded.`);
      return;
    }

    if (!open.path) {
      setStripSaveState("error");
      setStripSaveMessage("This document has no file path, so a strip cannot be stored yet.");
      return;
    }

    setStripSaveState("saving");
    setStripSaveMessage(null);
    setStripMenu(null);

    try {
      const geometry = savedStripGeometry(page, lock.fracY * page.height, stripHeightRef.current);
      const { text_excerpt, ...rest } = geometry;

      if (displayStripId !== null) {
        // Only the geometry is sent: the note this row already carries is not
        // part of a resize, and the endpoint writes just the fields it is given.
        await updateStrip({ id: displayStripId, ...rest, text_excerpt }).unwrap();
        setStripSaveState("saved");
        setStripSaveMessage(`Updated page ${geometry.page_number}.`);
        setSavedToast(`Updated page ${geometry.page_number}.`);
        return;
      }

      const document = await resolveDocument({
        file_path: open.path,
        name: open.name,
        page_count: loaded.pages.length,
        fingerprint: loaded.document.fingerprints[0] ?? undefined,
        // Saving a strip in a window of its own still resolves the document,
        // and that resolve must not become the one the app restores.
        ...(isViewerWindow ? { in_new_window: true } : {}),
      }).unwrap();

      // The API takes an optional string, so "no text under the strip" is an
      // absent field rather than an explicit null.
      const saved = await createStrip({
        pdf_document_id: document.id,
        ...rest,
        ...(text_excerpt === null ? {} : { text_excerpt }),
      }).unwrap();

      // The band now stands on a row, so a resize is an update from here on.
      setDisplayStripId(saved.id);
      setStripSaveState("saved");
      setStripSaveMessage(`Saved page ${geometry.page_number}.`);
      // Show the column and let the new card's field take the caret. When the
      // column is popped out, `showNotes` raises that window: the caret has to
      // land in the window the reader is looking at.
      showNotes();
      setPendingNoteEditId(saved.id);
    } catch (cause) {
      // The click that asked closes the menu, so a failed write is reported where
      // it can still be seen: the menu keeps it for the next open, the toast
      // shows it now.
      const message =
        apiErrorMessage(cause) ??
        (displayStripId !== null ? "Could not update the strip." : "Could not save the strip.");
      // A row deleted behind the band (its card's **Delete strip**) cannot be
      // updated again: forget it, so the next click saves the passage instead of
      // failing forever against an id that is gone.
      if (displayStripId !== null && (cause as { status?: unknown } | null)?.status === 404) {
        setDisplayStripId(null);
      }
      setStripSaveState("error");
      setStripSaveMessage(message);
      setSavedToast(message);
    }
  }, [createStrip, displayStripId, isViewerWindow, resolveDocument, showNotes, updateStrip]);

  /**
   * Where a press fell on a page, in the page's own points.
   *
   * Read at the press, for whichever menu opens: the pointer is on the menu by the
   * time an item is clicked, so both the band's "Add annotation" and the page's
   * "Add annotation here" pin the words the right-click was about. `null` when the
   * press was not on a page — in the dark beside the sheet, or between two sheets
   * under the band — because there is nothing there to pin to.
   */
  const pageSpotAt = (
    target: EventTarget | null,
    clientX: number,
    clientY: number,
  ): { page: number; point: PagePoint } | null => {
    const shell = target instanceof Element ? target.closest(".page-shell") : null;
    if (!(shell instanceof HTMLElement)) return null;
    const page = Number.parseInt(shell.dataset.page ?? "", 10);
    const shellRect = shell.getBoundingClientRect();
    const pageWidth = pdfRef.current?.pages.find((candidate) => candidate.index === page)?.width ?? 0;
    const pageHeight = pdfRef.current?.pages.find((candidate) => candidate.index === page)?.height ?? 0;
    if (!Number.isInteger(page) || shellRect.width <= 0) return null;
    const cssPerPoint = shellRect.width / (pageWidth > 0 ? pageWidth : 1);
    return {
      page,
      point: clampAnnotationPoint(
        (clientX - shellRect.left) / cssPerPoint,
        (clientY - shellRect.top) / cssPerPoint,
        pageWidth,
        pageHeight,
      ),
    };
  };

  /** Right-click on the display strip opens the menu at the cursor. */
  const onStripContextMenu = (
    event: ReactMouseEvent<HTMLDivElement>,
    textBrushPt: number | null,
    spot: { page: number; point: PagePoint } | null,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    setStripSaveState("idle");
    setStripSaveMessage(null);
    setStripMenu({ x: event.clientX, y: event.clientY, brushPt: textBrushPt, spot });
  };

  /**
   * Right-click anywhere on the page.
   *
   * The native menu stays closed: the viewer has its own. The hole no longer
   * takes the press — that is what lets the text under it be selected — so a
   * right-click in the strip lands on the page and is recognised by where it
   * fell, not by which element received it.
   *
   * Two menus, one for each side of that line, and both about the passage under
   * the press. Inside the band, the band's menu — save the note, the pen toggle,
   * and "Add annotation". Outside it, the page's menu, with the same pen toggle
   * and the same pin. The menus are the tool buttons: `H` and `A` arm the same two
   * from the keyboard, and nothing in the toolbar does, because the tools belong to
   * the passage under the press rather than to the window. Both write to the page,
   * so both ask `pageSpotAt` where the press fell.
   */
  const onStageContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    // A right-click while a pin is in the hand is not a menu: the drag owns the
    // pointer, and letting go is what places the piece. The native menu is still
    // kept shut.
    event.preventDefault();
    if (annotationMoveRef.current) return;
    const target = event.target;
    const ownedByControl =
      target instanceof Element &&
      target.closest(".remark-marker, .search-bar, .strip-menu") !== null;
    if (ownedByControl) return;
    // The line the press landed on is the passage about to be marked, and its
    // font height is the brush it wants. Read here, where the press was: by the
    // time the menu item is clicked the pointer is on the menu.
    const textBrushPt = brushUnderPoint(event.clientX, event.clientY);
    // The same measurement serves both menus: the band takes it so its own
    // "Add annotation" can pin the passage, and the page keeps it as before.
    const spot = pageSpotAt(target, event.clientX, event.clientY);
    const band = focusOverlayRef.current?.querySelector(".focus-band");
    const rect = band instanceof HTMLElement ? band.getBoundingClientRect() : null;
    if (
      readingHoleTakesContextMenu({
        focusOn: focusMode,
        x: event.clientX,
        y: event.clientY,
        hole: rect
          ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
          : null,
        ownedByControl,
      })
    ) {
      onStripContextMenu(event, textBrushPt, spot);
      return;
    }

    // Outside the band (or with no band): the page's own menu. It belongs to a
    // page the press actually landed on — a right-click in the dark beside the
    // page is not about a passage.
    if (!spot) return;
    setPageMenu({
      x: event.clientX,
      y: event.clientY,
      brushPt: textBrushPt,
      page: spot.page,
      point: spot.point,
    });
  };

  /**
   * Pin a piece of text where a menu opened.
   *
   * One press, one pin: the menu closes first, and the editor opens at the point
   * the right-click fell rather than where the menu was. A PDF that is not in the
   * library has no row a pin could belong to, so the press is refused with a
   * message instead of an editor that could only open onto a refusal.
   *
   * The pin is placed, not the **tool**: this item writes one annotation and the
   * annotation tool is left as the reader had it, so the page does not turn into a
   * placing surface — a crosshair over paper that a stray click would pin again — just
   * because one pin was asked for. The pen still goes down: a click with the pen armed
   * lays a stroke, and the reader is now writing, not marking
   * (`viewerSlice`'s one-tool rule).
   */
  const addAnnotationAt = useCallback(
    (spot: { page: number; point: PagePoint }, clientX: number, clientY: number) => {
      if (openDocumentId == null) {
        setSavedToast("This PDF is not in the library yet, so it cannot hold annotations.");
        return;
      }
      setHighlightMode(false);
      beginAnnotation(spot.page, spot.point, clientX, clientY);
    },
    [beginAnnotation, openDocumentId, setHighlightMode],
  );

  /**
   * The band's "Add annotation" item, bound to the place the press fell.
   *
   * Two consts rather than one closure over the menu's state, so the place is read
   * once, at the press, and the click spends it: the pointer is on the menu by the
   * time the item is chosen. `undefined` when the band stood over the gap between
   * two pages — there is no page there to pin to, so the item is left out instead
   * of being offered and then refused.
   */
  const stripMenuSpot = stripMenu?.spot ?? null;
  const stripMenuAddAnnotation =
    stripMenu && stripMenuSpot
      ? () => {
        const { x, y } = stripMenu;
        setStripMenu(null);
        addAnnotationAt(stripMenuSpot, x, y);
      }
      : undefined;

  const onStageDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    parkFocusAtPoint(event.clientX, event.clientY, event.target);
  };

  useSelectionGuard({ stageRef, onDoublePress: parkFocusAtPoint });


  /* A click outside the band no longer turns the strip off.
   *
   * Any click in the dark veil used to end the session, which made the page
   * itself unusable while reading: a click that missed the hole — reaching for a
   * word above it, clicking between two paragraphs — closed the strip the reader
   * was in the middle of. Leaving focus mode is now only ever deliberate: `Esc`
   * (which turns the strip off and leaves the other panels where they are), `F`,
   * or the toolbar's **Focus** toggle.
   *
   * So a click beside the band is the page's own again. The veil is drawn by
   * `.focus-overlay`, which takes no pointer events, so the press lands on the
   * page under it: it selects text, it does not move the strip — and a
   * double-click still *moves* the band to the paragraph that was hit
   * (`parkFocusAtPoint`), which parks the new strip without needing the old one
   * cleared first.
   */

  /**
   * A PDF dropped on the window. The veil covers the whole app, because a drop
   * lands wherever it is released; the desktop's paths go through the library,
   * the browser's bytes through the viewer.
   */
  const drop = usePdfDropTarget({
    onVeil: (active) => dispatch(dropVeilChanged(active)),
    openPaths: (paths) => openViaLibrary(paths),
    openFiles,
    onRejected: () => setSavedToast("Drop a PDF to open it."),
  });

  /**
   * A PDF handed to the app by the OS — dragged onto the Dock icon or opened
   * via Finder's "Open With". Only full app windows accept these; reference and
   * single-document viewers stay on the document they were opened for.
   */
  useOpenedFiles({
    enabled: !isViewerWindow,
    openPaths: (paths) => {
      switchView("pdf");
      return openViaLibrary(paths);
    },
    onRejected: () => setSavedToast("Drop a PDF to open it."),
  });


  /**
   * The notes column's width: remembered in the backend, clamped against the row
   * it shares with the page, and dragged by its own seam.
   *
   * A width is remembered, the window is not — the hook re-applies the ceiling
   * whenever the viewer changes size, and a width that already fits is left alone.
   */
  const notesColumn = useDockedColumnWidth({
    defaultValue: DEFAULT_NOTES_PANEL,
    minWidth: MIN_NOTES_PANEL,
    maxWidthFor: maxNotesPanelWidth,
    resolveDrag: resolveNotesPanelDrag,
    restoredWidth: restoredNotesPanelWidth,
    stageRef,
    paneRef: notesPaneRef,
    stageSize: stage.size,
    storedLoaded: appState !== undefined,
    storedWidth: appState?.notes_panel_width,
    persist: (width) => void updateAppState({ notes_panel_width: Math.round(width) }),
    close: () => setNotesPanelOpen(false),
  });


  /**
   * The event log's width: the same docked-column rules as the notes column's,
   * with the log's own numbers and its own close.
   */
  const eventLogColumn = useDockedColumnWidth({
    defaultValue: DEFAULT_EVENT_LOG_PANEL,
    minWidth: MIN_EVENT_LOG_PANEL,
    maxWidthFor: maxEventLogPanelWidth,
    resolveDrag: resolveEventLogPanelDrag,
    restoredWidth: restoredEventLogPanelWidth,
    stageRef,
    paneRef: eventLogPaneRef,
    stageSize: stage.size,
    storedLoaded: appState !== undefined,
    storedWidth: appState?.event_log_panel_width,
    persist: (width) => void updateAppState({ event_log_panel_width: Math.round(width) }),
    close: () => setEventLogOpen(false),
  });



  /**
   * The moves the chrome can ask for. They are the viewer's own handlers, offered
   * once to whoever needs them, so no control has to be handed twelve callbacks to
   * do one thing.
   */
  const commands: ViewerCommands = useMemo(
    () => ({
      openPicker: () => void openWithPicker(),
      openRecent: (path, name) => void openViaLibrary(path, name),
      goToPage,
      stepScrollHistory: stepPdfScrollHistory,
      chooseLayout: choosePageLayout,
      zoomBy: bumpZoom,
      fitWidth,
      toggleNotesPanel,
      openNote: (filePath, strip, openOptions) =>
        void openPassageInWindow(
          { filePath, id: strip.pdf_document_id },
          { kind: "note", strip },
          { placeCard: openOptions?.placeCard },
        ),
      revealNote: (note) => void showReferencedNote(note),
      revealAnnotation: (annotation) => void showReferencedAnnotation(annotation),
      detachNotes: () => void detachNotes(),
    }),
    [
      bumpZoom,
      choosePageLayout,
      detachNotes,
      fitWidth,
      goToPage,
      openPassageInWindow,
      openWithPicker,
      openViaLibrary,
      showReferencedAnnotation,
      showReferencedNote,
      stepPdfScrollHistory,
      toggleNotesPanel,
    ],
  );

  return (
    <ViewerCommandsProvider value={commands}>
      <div
        className="app"
        onDragEnter={drop.onDragEnter}
        onDragOver={drop.onDragOver}
        onDragLeave={drop.onDragLeave}
        onDrop={(event) => void drop.onDrop(event)}
      >
        {/* Stands in for the native title bar we hide in tauri.conf.json: it is
          what makes the window draggable, and what shows the open document. */}
        <TitleBar
          title={
            view === "library" && (isViewerWindow || !pdf)
              ? (activeLibraryTab?.name ?? activeName ?? pdf?.sourceName ?? APP_TITLE)
              : (activeName ?? pdf?.sourceName ?? APP_TITLE)
          }
          tab={view}
          onTabChange={switchView}
        />
        {busy && <div className="loading-bar" />}
        {/* The row under the chrome: whichever tab is on screen, and the event log
          docked beside it. The log belongs here rather than inside the PDF view
          because it is a column of the window, not of the page: raised from the
          Library, it has to take its width from the notes the same way it takes
          it from the page. */}
        <div className="app-body">
          {/* The PDF view stays mounted while the Library tab is open: unmounting the
          scroller would throw away every rendered page canvas and the scroll
          position, for a tab switch that should be instant. */}
          <div className={`pdf-view${view === "pdf" ? "" : " is-hidden"}`}>
            {/* The window's second chrome row: every control that acts on the
          open document. The row and its clusters live in `components/toolbar`,
          down to the drag surface that makes it chrome. */}
            <PdfToolbar />

            {/* The open PDFs. The Library never draws this: the strip lives in
                the PDF view, under its toolbar, and that view is what is hidden
                when the Library is the tab on screen. */}
            <PdfTabBar
              barRef={tabBarRef}
              onSelect={selectPdfTab}
              onClose={closePdfTab}
              onReorder={(orderedIds) => persistOpenedTabs(orderedIds, store.getState().pdfTabs.activeId)}
              onDetach={isTauri() ? detachPdfTab : undefined}
              dockPreview={tabDockPreview.pdf}
            />

            <div className="workspace">
              {documentsMounted && (
                <PdfDocumentsPanel
                  shown={documentsOpen}
                  active={view === "pdf" && documentsOpen}
                  width={documentsWidth}
                  preferredDocumentId={openDocumentId}
                  onOpenDocument={(document) => void openDocumentFromNotes(document)}
                  onOpenDocumentInNewWindow={
                    isTauri() ? (document) => void openDocumentInNewWindow(document) : undefined
                  }
                  onOpenDocumentInLibrary={openDocumentInLibrary}
                  onDocumentDeleted={(document) => void onDocumentDeleted(document)}
                  onStatus={setSavedToast}
                />
              )}
              {openDocs.length > 0 && (
                <PDFThumbnailRail openDocs={openDocs} activeKey={activeKey} />
              )}
              <ViewerStage
                stageRef={stageRef}
                dark={pdfDarkMode}
                onPointerDown={onStagePointerDown}
                onPointerMove={onPointerMove}
                onPointerLeave={onStagePointerLeave}
                onDoubleClick={onStageDoubleClick}
                onContextMenu={onStageContextMenu}
                search={
                  search.open
                    ? {
                      committedQuery: search.query,
                      onCommit: search.commitQuery,
                      onStep: search.stepHit,
                      onClose: search.closeSearch,
                      inputRef: searchInputRef,
                      activeHit: search.activeHit,
                      hitCount: search.hits.length,
                    }
                    : null
                }
                pages={{
                  openDocs,
                  activeKey,
                  registerScroller,
                  highlights: {
                    marks: documentMarks,
                    penDown: highlightMode,
                    onStroke: addDocumentStroke,
                    onMenu: openHighlightMenu,
                  },
                  annotations: {
                    ofPage: annotationsOfPage,
                    /**
                     * Whether the paper is a placing surface — and it is only that
                     * while no pin is being written.
                     *
                     * A box holding a draft answers a press on the paper by putting the
                     * pen down: the draft is dropped (a new pin) or kept (a pin being
                     * changed). Leaving the catch armed under it said the opposite — a
                     * crosshair over the page, and a click that dropped the box and
                     * opened another one where it landed, which reads as the pin being
                     * dragged by the pointer. So the tool's own state is what arms the
                     * catch, and a draft standing over the page is what keeps it out of
                     * the way until the box is gone.
                     */
                    toolArmed: annotationMode && annotationDraft === null,
                    onPlace: beginAnnotation,
                    onMenu: openAnnotationMenu,
                    foundId: foundAnnotationId,
                    movingId,
                    onPress: pressAnnotation,
                    content: annotationContent,
                    /**
                     * The writing being changed, in place on its page.
                     *
                     * Only an existing pin ever gets here: a new one is written in the
                     * box that placed it (see `annotations.draft` below).
                     */
                    edit:
                      annotationDraft?.mode === "edit"
                        ? {
                          editingId: annotationDraft.id,
                          saving: annotationSaving,
                          error: annotationError,
                          onSave: (text) => void saveAnnotationDraft(text),
                          onCancel: cancelAnnotationDraft,
                        }
                        : null,
                  },
                  empty: {
                    busy,
                    onOpenPicker: () => void openWithPicker(),
                    onOpenRecent: (doc) => doc.path && void openViaLibrary(doc.path, doc.name),
                  },
                  linkActionsRef: pdfLinkActionsRef,
                }}
                remarks={
                  pdf && badged.length > 0
                    ? {
                      strips: badged,
                      registerNode: registerRemarkNode,
                      onRemarkClick,
                      onRemarkDoubleClick,
                    }
                    : null
                }
                focus={
                  pdf && focusMode
                    ? {
                      blur: stripBlur,
                      overlayRef: focusOverlayRef,
                      onWheel: onFocusWheel,
                      onEdgeResize,
                    }
                    : null
                }
                selectBandRef={stripSelectRef}
                stripMenu={
                  stripMenu
                    ? {
                      x: stripMenu.x,
                      y: stripMenu.y,
                      menuRef: stripMenuRef,
                      updating: displayStripId !== null,
                      saveState: stripSaveState,
                      saveMessage: stripSaveMessage,
                      onSave: () => void saveDisplayStrip(),
                      onToggleHighlight: () => {
                        // The menu goes before the pen arms, so its measured brush is
                        // carried across first.
                        const brushPt = stripMenu.brushPt;
                        setStripMenu(null);
                        toggleHighlightPen(brushPt);
                      },
                      // The pin goes where the press fell — the same place the
                      // page's menu would have pinned it had the band been off.
                      onAddAnnotation: stripMenuAddAnnotation,
                    }
                    : null
                }
                pageMenu={
                  pageMenu
                    ? {
                      x: pageMenu.x,
                      y: pageMenu.y,
                      onToggleHighlight: () => {
                        const brushPt = pageMenu.brushPt;
                        setPageMenu(null);
                        toggleHighlightPen(brushPt);
                      },
                      // One press, one pin: the menu closes first, and the editor
                      // opens where the right-click fell rather than where the menu
                      // was. The refusal for a PDF outside the library is the band's
                      // too, so it lives in `addAnnotationAt` beside the write.
                      onAddAnnotation: () => {
                        const { page, point, x, y } = pageMenu;
                        setPageMenu(null);
                        addAnnotationAt({ page, point }, x, y);
                      },
                      onClose: () => setPageMenu(null),
                    }
                    : null
                }
                annotations={{
                  draft: annotationDraft,
                  saving: annotationSaving,
                  error: annotationError,
                  onSaveDraft: (text) => void saveAnnotationDraft(text),
                  onCancelDraft: cancelAnnotationDraft,
                  menu: annotationMenu
                    ? {
                      ...annotationMenu,
                      // The live row, not the one the menu opened on: the reader can
                      // take the size up and down without the menu closing.
                      fontPt: annotationFontPt(
                        documentAnnotations.find((row) => row.id === annotationMenu.annotation.id)
                          ?.font_size ?? annotationMenu.annotation.font_size,
                      ),
                    }
                    : null,
                  onEditWithPreview: openAnnotationPreview,
                  onCopyReference: (id) => void copyAnnotationReference(id),
                  onDelete: (id) => void removeAnnotation(id),
                  onFontSize: (annotation, fontPt) => writeAnnotationFontSize(annotation, fontPt),
                  onFontPreview: (annotation, fontPt) =>
                    setAnnotationFontDraft({ id: annotation.id, fontPt }),
                  onCloseMenu: () => {
                    // Leaving the menu mid-drag drops the preview: the row is what the
                    // page draws, and nothing was committed.
                    setAnnotationFontDraft(null);
                    setAnnotationMenu(null);
                  },
                }}
                highlightMenu={
                  highlightMenu
                    ? {
                      x: highlightMenu.x,
                      y: highlightMenu.y,
                      onDelete: () => {
                        removeDocumentStroke(highlightMenu.page, highlightMenu.mark);
                        setHighlightMenu(null);
                      },
                      onClose: () => setHighlightMenu(null),
                    }
                    : null
                }
              />

              {/* Popped out, neither column is drawn here: it lives in the other
            window, which shows the same message for a pathless PDF. */}
              {!notesDetached && pdf && (
                <NotesColumn
                  width={notesColumn.width}
                  onResizeStart={notesColumn.resizeStart}
                  paneRef={notesPaneRef}
                  // Where the column is scrolled is part of the place a card click
                  // leaves, so the column hands its list to the viewer's history.
                  registerListScroller={notesPlace.register}
                />
              )}

            </div>

          </div>

          {/* The Library stays mounted once it has been opened, hidden rather
          than unmounted, for the same reason the PDF view does: the place the
          reader left in it is the point of coming back. `visible` is how it knows
          it is not the tab on screen — see `LibraryTab`. */}
          {libraryMounted && (
            <LibraryTab
              visible={view === "library"}
              eventLogOpen={eventLogOpen}
              onToggleEventLog={toggleEventLog}
              tabBarRef={libraryTabBarRef}
              onSelectTab={selectLibraryTab}
              onCloseTab={closeLibraryTab}
              onReorderTabs={(orderedIds) =>
                persistLibraryTabs(orderedIds, store.getState().libraryTabs.activeId)
              }
              onDetachTab={isTauri() ? detachLibraryTab : undefined}
              dockPreview={tabDockPreview.library}
              selectedDocumentId={activeLibraryTabId}
              onSelectDocument={selectLibraryDocument}
              onOpenDocument={(document) => void openDocumentFromNotes(document)}
              onOpenDocumentInNewWindow={
                isTauri() ? (document) => void openDocumentInNewWindow(document) : undefined
              }
              onOpenStrip={(document, strip) => void openStripFromNotes(document, strip)}
              onRevealNote={revealReferencedNoteFromLibrary}
              onRevealAnnotation={revealReferencedAnnotationFromLibrary}
              onDocumentDeleted={(document) => void onDocumentDeleted(document)}
              onStatus={setSavedToast}
              revealDocumentId={view === "library" ? libraryRevealDocumentId : null}
              onRevealDocumentHandled={() => setLibraryRevealDocumentId(null)}
              // The request is made where a strip is saved, which is the PDF view,
              // and answered by the column there. Both hosts stay mounted now, so
              // the hidden one has to be kept out of it: the tab on screen is the
              // one that takes the caret.
              pendingEditId={view === "library" ? pendingNoteEditId : null}
              onPendingEditHandled={() => setPendingNoteEditId(null)}
            />
          )}

          {/* Last column of the row, outermost on the right: whatever is on screen —
          the page, or the Library's two panes — keeps the width the log leaves.
          Docked rather than laid over the view, so it never swallows a click meant
          for the surface beside it. */}
          <EventLogPanel
            paneRef={eventLogPaneRef}
            width={eventLogColumn.width}
            onResizeStart={eventLogColumn.resizeStart}
          />

        </div>

        <SaveToast />

        {/* The markdown popup a pin's writing is written in: the notes column's
            dialog without the page band, because a pin is pinned to a point rather
            than to a strip. Portalled to the body by the dialog itself, so its
            place here only says that the window owns it. */}
        {previewAnnotation && (
          <AnnotationMarkdownDialog
            annotation={previewAnnotation}
            documentName={pdf?.sourceName ?? APP_TITLE}
            documentId={openDocumentId}
            saving={annotationSaving}
            error={annotationError}
            onSave={(markdown) => void saveAnnotationPreview(markdown)}
            onCancel={cancelAnnotationPreview}
            onRevealNote={revealReferencedNote}
            onRevealAnnotation={revealReferencedAnnotation}
          />
        )}

        <PdfDropVeil />

        <PdfFileInput inputRef={fileInputRef} onFiles={(files) => void openFiles(files)} />
      </div>
    </ViewerCommandsProvider>
  );
}

