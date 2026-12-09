/**
 * The open documents: reading them, switching between them, and letting them go.
 *
 * This is the one part of the viewer that cannot be a reducer. Each document is a
 * parsed pdf.js object graph with workers, page proxies and canvases behind it —
 * nothing a slice could hold or copy — and every first open begins with bytes read
 * from disk, through the library, or from a browser `File`. So the session keeps
 * every opened document alive in a pool (`openPdfPool`), and tells the store the
 * parts the chrome shows for the active one (`documentSlice`: path, name, page
 * count, busy, the error line, recents).
 *
 * Switching to a PDF that is already open in this window is instantaneous: no
 * backend import, no disk read, no pdf.js re-parse, and no canvas re-render.
 * Documents stay mounted in the pool until their tab is closed, detached to
 * another window, or deleted.
 *
 * Three rules remain the reason this is a hook of its own rather than a handful of
 * callbacks in the window:
 *
 * - **One open at a time.** `openSeq` numbers the opens, and a slower one that
 *   finishes after a newer one (or an instant tab switch) drops its result instead
 *   of painting over the active document.
 * - **A first open restores its place; a switch already has it.** A fresh load
 *   records `pendingPage`, `pendingScroll`, and `skipRestoreUntilZoom` for
 *   `usePlaceRestore`. Switching back to an already-open PDF keeps its mounted
 *   scroller, canvases, zoom, and pan untouched.
 * - **The library is the owner of the file.** A path goes through
 *   `importDocument`, which copies it into the app's library and answers with the
 *   row that owns the copy; only when the backend cannot answer is the file read
 *   directly, and then the notes are out of reach and the reader is told so.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { readFile } from "@tauri-apps/plugin-fs";
import { apiErrorMessage } from "../../store/api/baseApi";
import { pdfDocumentApi } from "../../store/api/pdfDocumentApi";
import { useAppDispatch, useAppSelector } from "../../store/hooks";
import {
  busyChanged,
  documentClosed,
  documentOpened,
  errorReported,
  recentOpened,
  recentsRestored,
  selectRecents,
} from "../../store/slices/documentSlice";
import {
  focusModeChanged,
  highlightModeSet,
  pageShown,
} from "../../store/slices/viewerSlice";
import { toastShown } from "../../store/slices/panelsSlice";
import { clamp } from "../../clamp";
import { fitZoom, spreadStart, type PageLayout } from "../../pageLayout";
import {
  fileNameFromPath,
  loadPdfFromBytes,
  type LoadedPdf,
} from "../../pdf";
import { dropRecent, filePathFromFile } from "../../prefs";
import { isPdfFile } from "../../pdfDrop";
import { isTauri, type AnnotationSpot } from "../../windowBridge";
import { MAX_ZOOM, MIN_ZOOM } from "../../viewerLimits";
import { store } from "../../store/store";
import {
  pdfPlaceRemembered,
  selectPdfScrollPlace,
  tabActivated,
} from "../../store/slices/pdfTabsSlice";
import { readPdfScrollPlace, type PdfScrollPlace } from "../../pdfScrollPlace";
import type { PdfDocumentWithNotes } from "../../types/dto";
import { NO_PAN, type PanPoint } from "../../zoomPan";
import {
  EMPTY_OPEN_PDF_POOL,
  activateOpenPdf,
  activeOpenPdf,
  clearOpenPdfPool,
  createOpenPdfEntry,
  findOpenPdfByPath,
  removeOpenPdfByPath,
  syncOpenPdfNames,
  updateOpenPdf,
  upsertOpenPdf,
  type OpenPdfEntry,
  type OpenPdfPatch,
  type OpenPdfPool,
} from "../../openPdfPool";

function destroyLoadedPdf(loaded: LoadedPdf): void {
  const task = loaded.document.loadingTask;
  if (task && typeof task.destroy === "function") {
    void task.destroy().catch(() => undefined);
    return;
  }
  void loaded.document.cleanup().catch(() => undefined);
}

export type PdfDocumentSessionOptions = {
  /** The page layout in force, read when an open decides its first page. */
  layoutRef: RefObject<PageLayout>;
  /** The zoom, read when leaving a PDF and written when fitting or restoring one. */
  zoomRef: RefObject<number>;
  /** The reading page, read when leaving a PDF so its inactive pane keeps its place. */
  currentPageRef: RefObject<number>;
  /** The page column's zoom-pan offset, preserved per open PDF. */
  panRef: RefObject<PanPoint>;
  /** The active page area, whose width a fit measures against. */
  scrollerRef: RefObject<HTMLDivElement | null>;
  /** The hidden file input a browser build clicks instead of a native dialog. */
  fileInputRef: RefObject<HTMLInputElement | null>;
  /** The find bar's hits belong to the document that was open. */
  clearSearch: () => void;
  /** The document is on screen: whatever was about the last one goes. */
  onOpened: (loaded: LoadedPdf) => void;
  /** The document is gone, or is being replaced. */
  onClosed: () => void;
  /** A fit-width or restored zoom, applied through the viewer's own zoom. */
  setZoom: (zoom: number) => void;
  /**
   * The library accepted these documents, and the first of them is about to be
   * shown.
   *
   * This is what opens them as tabs. It runs only after the import has answered,
   * so a file the library refuses never becomes a tab, and the PDF already on
   * screen stays up.
   */
  onImported?: (documents: PdfDocumentWithNotes[]) => void;
  /**
   * Called when `openViaLibrary` switches directly to a tab that is already
   * open in memory, so the caller can persist the active tab change.
   */
  onExistingTabActivated?: () => void;
};

export type PdfDocumentSession = {
  /** The active parsed document, or null. */
  pdf: LoadedPdf | null;
  /** All currently opened PDFs kept alive in this window. */
  openDocs: readonly OpenPdfEntry[];
  /** Stable key of the active open PDF, or null when none is shown. */
  activeKey: string | null;
  /** Display name of the active open PDF (tracks library renames). */
  activeName: string | null;
  /** The active document, for handlers that are installed once. */
  documentRef: RefObject<LoadedPdf | null>;
  /** The file the active document came from, as the reader recognises it. */
  openedFile: RefObject<{ name: string; path?: string } | null>;
  /** The page, strip, or annotation an open asked for, answered by `usePlaceRestore`. */
  pendingPage: RefObject<number | null>;
  pendingStrip: RefObject<{ fracY: number } | null>;
  pendingAnnotation: RefObject<AnnotationSpot | null>;
  /** How far into `pendingPage` the window was, when this file was left here before. */
  pendingScroll: RefObject<PdfScrollPlace | null>;
  skipRestoreUntilZoom: RefObject<boolean>;
  /** Bumped when an open has settled at its zoom, to re-run the restore. */
  restoreTick: number;
  /** Ask the restore to look again — a strip was parked on a page not yet laid out. */
  bumpRestore: () => void;
  /** Switch synchronously to an already-open PDF by path; returns false if not loaded yet. */
  activateOpenPath: (path: string, name?: string) => boolean;
  /** Release a closed, detached, or deleted PDF from memory and the DOM. */
  evictPath: (path: string) => void;
  /** Keep open PDF display names in sync with library renames without remounting. */
  syncOpenNames: (namesByPath: ReadonlyMap<string, string>) => void;
  openWithPicker: () => Promise<void>;
  openViaLibrary: (path: string | string[], name?: string) => Promise<boolean>;
  openFromPath: (path: string, name?: string, stillCurrent?: () => boolean) => Promise<void>;
  loadFromBytes: (
    bytes: Uint8Array,
    sourceName: string,
    options?: { fitWidth?: boolean; path?: string; stillCurrent?: () => boolean },
  ) => Promise<void>;
  /** A browser `File` was dropped or picked. */
  openFiles: (files: File[]) => Promise<void>;
  closePdf: () => void;
};

export function usePdfDocumentSession({
  layoutRef,
  zoomRef,
  currentPageRef,
  panRef,
  scrollerRef,
  fileInputRef,
  clearSearch,
  onOpened,
  onClosed,
  setZoom,
  onImported,
  onExistingTabActivated,
}: PdfDocumentSessionOptions): PdfDocumentSession {
  const dispatch = useAppDispatch();
  const recents = useAppSelector(selectRecents);
  const recentsRef = useRef(recents);
  recentsRef.current = recents;

  const [pool, setPool] = useState<OpenPdfPool>(EMPTY_OPEN_PDF_POOL);
  const poolRef = useRef<OpenPdfPool>(EMPTY_OPEN_PDF_POOL);
  const nextDocSeq = useRef(0);
  const documentRef = useRef<LoadedPdf | null>(null);
  const openedFile = useRef<{ name: string; path?: string } | null>(null);
  /** Bumped on every open or instant switch, so a slower import cannot paint over a newer one. */
  const openSeq = useRef(0);
  const pendingPage = useRef<number | null>(null);
  const pendingStrip = useRef<{ fracY: number } | null>(null);
  const pendingAnnotation = useRef<AnnotationSpot | null>(null);
  const pendingScroll = useRef<PdfScrollPlace | null>(null);
  const skipRestoreUntilZoom = useRef(false);
  const [restoreTick, setRestoreTick] = useState(0);
  const bumpRestore = useCallback(() => setRestoreTick((tick) => tick + 1), []);

  const [importDocument] = pdfDocumentApi.endpoints.importDocument.useMutation();
  const onImportedRef = useRef(onImported);
  onImportedRef.current = onImported;
  const onExistingTabActivatedRef = useRef(onExistingTabActivated);
  onExistingTabActivatedRef.current = onExistingTabActivated;

  const commitPool = useCallback((next: OpenPdfPool) => {
    if (next === poolRef.current) return;
    poolRef.current = next;
    setPool(next);
  }, []);

  // Release every open pdf.js document when the window itself unmounts.
  useEffect(() => {
    return () => {
      const { evicted } = clearOpenPdfPool(poolRef.current);
      poolRef.current = EMPTY_OPEN_PDF_POOL;
      for (const entry of evicted) destroyLoadedPdf(entry.pdf);
    };
  }, []);

  const setBusy = useCallback((value: boolean) => dispatch(busyChanged(value)), [dispatch]);
  const setError = useCallback((message: string | null) => dispatch(errorReported(message)), [dispatch]);
  const setSavedToast = useCallback((message: string) => dispatch(toastShown(message)), [dispatch]);

  /** Fold a document into the recents list, at the page it opens at. */
  const rememberOpen = useCallback(
    (name: string, path: string | undefined, page: number) => {
      dispatch(recentOpened({ name, path, page }));
    },
    [dispatch],
  );
  /** A file is gone: its entry leaves the list. */
  const forgetRecent = useCallback(
    (path: string) => {
      dispatch(recentsRestored(dropRecent(recentsRef.current, path)));
    },
    [dispatch],
  );

  /** The file on screen is about to leave. Its line is read while its pages are still up. */
  const rememberLeavingPlace = useCallback(() => {
    const path = openedFile.current?.path;
    const scroller = scrollerRef.current;
    if (!path || !scroller) return;
    const place = readPdfScrollPlace(scroller);
    if (place) dispatch(pdfPlaceRemembered({ path, place }));
  }, [dispatch, scrollerRef]);

  const snapshotLeavingState = useCallback((): OpenPdfPatch => {
    return {
      zoom: zoomRef.current,
      currentPage: currentPageRef.current,
      pan: { ...panRef.current },
    };
  }, [currentPageRef, panRef, zoomRef]);

  const scheduleFitWidth = useCallback(
    (entryKey: string, loaded: LoadedPdf, fitWidth: boolean) => {
      requestAnimationFrame(() => {
        // Another PDF became active before this frame landed: leave this entry's
        // zoom unsettled so fitting runs when the reader comes back to it.
        if (poolRef.current.activeKey !== entryKey) return;
        const scroller = scrollerRef.current;
        const first = loaded.pages[0];
        if (fitWidth && scroller && first) {
          const widths = loaded.pages.slice(0, 2).map((page) => page.width);
          const next = clamp(fitZoom(scroller.clientWidth, widths, layoutRef.current), MIN_ZOOM, MAX_ZOOM);
          zoomRef.current = next;
          setZoom(next);
          commitPool(updateOpenPdf(poolRef.current, entryKey, { zoom: next }));
        } else {
          const entry = poolRef.current.entries.find((candidate) => candidate.key === entryKey);
          if (entry && entry.zoom === null) {
            commitPool(updateOpenPdf(poolRef.current, entryKey, { zoom: zoomRef.current }));
          }
        }
        skipRestoreUntilZoom.current = false;
        setRestoreTick((tick) => tick + 1);
      });
    },
    [commitPool, layoutRef, scrollerRef, setZoom, zoomRef],
  );

  const activateOpenPath = useCallback(
    (path: string, name?: string): boolean => {
      const target = findOpenPdfByPath(poolRef.current, path);
      if (!target) return false;
      // Supersede any slower async load that may still be in flight.
      openSeq.current += 1;
      setBusy(false);
      setError(null);

      const resolvedName = name ?? target.name;
      if (poolRef.current.activeKey === target.key) {
        if (resolvedName !== target.name) {
          commitPool(updateOpenPdf(poolRef.current, target.key, { name: resolvedName }));
          openedFile.current = { name: resolvedName, path: target.path };
          dispatch(
            documentOpened({
              path: target.path ?? null,
              name: resolvedName,
              pageCount: target.pdf.pages.length,
            }),
          );
        }
        return true;
      }

      // Snapshot the leaving document while its scroller is still active.
      rememberLeavingPlace();
      const leavingPatch = snapshotLeavingState();
      const nextPool = activateOpenPdf(poolRef.current, target.key, {
        leavingPatch,
        targetPatch: resolvedName !== target.name ? { name: resolvedName } : undefined,
      });
      commitPool(nextPool);

      documentRef.current = target.pdf;
      openedFile.current = { name: resolvedName, path: target.path };
      pendingPage.current = null;
      pendingStrip.current = null;
      pendingAnnotation.current = null;
      pendingScroll.current = null;
      skipRestoreUntilZoom.current = false;
      panRef.current = { ...target.pan };

      // Clear stage overlays, menus, and zoom anchors BEFORE updating zoom so
      // `useScrollAnchor` never shifts the already-mounted scroller's offset.
      onOpened(target.pdf);

      dispatch(
        documentOpened({
          path: target.path ?? null,
          name: resolvedName,
          pageCount: target.pdf.pages.length,
        }),
      );
      if (target.zoom !== null) {
        zoomRef.current = target.zoom;
        setZoom(target.zoom);
      } else {
        skipRestoreUntilZoom.current = true;
        scheduleFitWidth(target.key, target.pdf, true);
      }
      dispatch(pageShown(spreadStart(target.currentPage, layoutRef.current)));
      clearSearch();
      dispatch(focusModeChanged(false));
      rememberOpen(resolvedName, target.path, target.currentPage);
      return true;
    },
    [
      clearSearch,
      commitPool,
      dispatch,
      layoutRef,
      onOpened,
      panRef,
      rememberLeavingPlace,
      rememberOpen,
      scheduleFitWidth,
      setBusy,
      setError,
      setZoom,
      snapshotLeavingState,
      zoomRef,
    ],
  );

  const evictPath = useCallback(
    (path: string) => {
      if (!path) return;
      const currentActive = activeOpenPdf(poolRef.current);
      const wasActive = currentActive?.path === path;
      if (wasActive) rememberLeavingPlace();
      const { pool: nextPool, evicted } = removeOpenPdfByPath(poolRef.current, path);
      if (!evicted) return;
      commitPool(nextPool);
      if (wasActive) {
        documentRef.current = null;
        openedFile.current = null;
      }
      destroyLoadedPdf(evicted.pdf);
    },
    [commitPool, rememberLeavingPlace],
  );

  const syncOpenNames = useCallback(
    (namesByPath: ReadonlyMap<string, string>) => {
      const next = syncOpenPdfNames(poolRef.current, namesByPath);
      if (next === poolRef.current) return;
      commitPool(next);
      const active = activeOpenPdf(next);
      if (active && openedFile.current && active.name !== openedFile.current.name) {
        openedFile.current = { name: active.name, path: active.path };
        dispatch(
          documentOpened({
            path: active.path ?? null,
            name: active.name,
            pageCount: active.pdf.pages.length,
          }),
        );
      }
    },
    [commitPool, dispatch],
  );

  const closePdf = useCallback(() => {
    openSeq.current += 1;
    rememberLeavingPlace();
    const { pool: nextPool, evicted } = clearOpenPdfPool(poolRef.current);
    commitPool(nextPool);
    for (const entry of evicted) destroyLoadedPdf(entry.pdf);
    documentRef.current = null;
    openedFile.current = null;
    pendingPage.current = null;
    pendingStrip.current = null;
    pendingAnnotation.current = null;
    pendingScroll.current = null;
    skipRestoreUntilZoom.current = false;
    panRef.current = NO_PAN;
    // The path is what the notes column, the badges and the detached window
    // display. Clearing the pages and leaving the path would keep the old
    // document on screen.
    dispatch(documentClosed());
    dispatch(pageShown(1));
    dispatch(focusModeChanged(false));
    dispatch(highlightModeSet(false));
    clearSearch();
    // The band, its menu, the menus and the annotation pieces belong to the
    // viewer's stage, which is what `onClosed` puts away.
    onClosed();
  }, [clearSearch, commitPool, dispatch, onClosed, panRef, rememberLeavingPlace]);

  const loadFromBytes = useCallback(
    async (
      bytes: Uint8Array,
      sourceName: string,
      options: { fitWidth?: boolean; path?: string; stillCurrent?: () => boolean } = {},
    ) => {
      const fitWidth = options.fitWidth ?? true;
      setBusy(true);
      setError(null);
      try {
        const loaded = await loadPdfFromBytes(bytes, sourceName);
        // A newer open or tab switch superseded this load while it was parsing.
        if (options.stillCurrent && !options.stillCurrent()) {
          destroyLoadedPdf(loaded);
          return;
        }
        // Snapshot the document still on screen before switching away from it.
        rememberLeavingPlace();
        const leavingPatch = poolRef.current.activeKey ? snapshotLeavingState() : undefined;

        const prior = recentsRef.current.find((doc) =>
          options.path ? doc.path === options.path : !doc.path && doc.name === sourceName,
        );
        const saved = options.path ? selectPdfScrollPlace(store.getState(), options.path) : null;
        const targetPage = clamp(Math.round(saved?.page ?? prior?.page ?? 1), 1, loaded.pages.length);
        const shownPage = spreadStart(targetPage, layoutRef.current);
        const entryKey = `doc-${++nextDocSeq.current}`;
        const entry = createOpenPdfEntry({
          key: entryKey,
          pdf: loaded,
          path: options.path,
          name: sourceName,
          zoom: fitWidth ? null : zoomRef.current,
          currentPage: shownPage,
          pan: NO_PAN,
        });

        const { pool: nextPool, evicted } = upsertOpenPdf(poolRef.current, entry, leavingPatch);
        commitPool(nextPool);
        for (const old of evicted) destroyLoadedPdf(old.pdf);

        documentRef.current = loaded;
        openedFile.current = { name: sourceName, path: options.path };
        panRef.current = NO_PAN;
        pendingPage.current = targetPage;
        pendingStrip.current = null;
        pendingAnnotation.current = null;
        pendingScroll.current = saved;
        skipRestoreUntilZoom.current = fitWidth;

        // A band parked on the old document's strip means nothing here, and a
        // page menu belongs to the page it was opened on.
        onOpened(loaded);

        dispatch(
          documentOpened({
            path: options.path ?? null,
            name: sourceName,
            pageCount: loaded.pages.length,
          }),
        );
        dispatch(pageShown(shownPage));
        clearSearch();
        dispatch(focusModeChanged(false));
        rememberOpen(sourceName, options.path, targetPage);

        scheduleFitWidth(entryKey, loaded, fitWidth);
      } catch (cause) {
        console.error(cause);
        setError(cause instanceof Error ? cause.message : "Could not open that PDF.");
      } finally {
        // A newer open owns the busy flag. Clearing it here would hide that
        // open's wait.
        if (!options.stillCurrent || options.stillCurrent()) setBusy(false);
      }
    },
    [
      clearSearch,
      commitPool,
      dispatch,
      layoutRef,
      onOpened,
      panRef,
      rememberLeavingPlace,
      rememberOpen,
      scheduleFitWidth,
      setBusy,
      setError,
      snapshotLeavingState,
      zoomRef,
    ],
  );

  const openFromPath = useCallback(
    async (path: string, name = fileNameFromPath(path), stillCurrent?: () => boolean) => {
      if (activateOpenPath(path, name)) return;
      try {
        const bytes = await readFile(path);
        if (stillCurrent && !stillCurrent()) return;
        await loadFromBytes(bytes, name, { path, stillCurrent });
      } catch (cause) {
        if (stillCurrent && !stillCurrent()) return;
        console.error(cause);
        setBusy(false);
        forgetRecent(path);
        setError("That file is no longer available.");
      }
    },
    [activateOpenPath, forgetRecent, loadFromBytes, setBusy, setError],
  );

  /**
   * Open one or more PDFs by path through the library.
   *
   * If a single requested path is already open in this window (and already has
   * its tab), switch to it immediately with zero backend call, disk read, or
   * pdf.js reload. Otherwise import through the library, adopt tabs, and reuse
   * any already-open library copy before reading bytes from disk.
   */
  const openViaLibrary = useCallback(
    async (sourcePath: string | string[], name?: string): Promise<boolean> => {
      const sourcePaths = (Array.isArray(sourcePath) ? sourcePath : [sourcePath]).filter(
        (path) => path.length > 0,
      );
      if (sourcePaths.length === 0) return false;
      // A display name only belongs to a single open. A batch takes each file's name.
      const singleName = sourcePaths.length === 1 ? name : undefined;

      // Fast path: already open in memory and already represented in the tab strip.
      if (sourcePaths.length === 1) {
        const onlyPath = sourcePaths[0]!;
        const existingTab = store.getState().pdfTabs.tabs.find((tab) => tab.path === onlyPath);
        if (existingTab && findOpenPdfByPath(poolRef.current, onlyPath)) {
          dispatch(tabActivated(existingTab.documentId));
          onExistingTabActivatedRef.current?.();
          return activateOpenPath(onlyPath, singleName ?? existingTab.name);
        }
      }

      const seq = ++openSeq.current;
      const stillCurrent = () => openSeq.current === seq;
      setBusy(true);
      setError(null);

      let documents: PdfDocumentWithNotes[];
      try {
        documents = await importDocument({ source_paths: sourcePaths, name: singleName }).unwrap();
      } catch (cause) {
        if (!stillCurrent()) return false;
        const status = (cause as { status?: unknown }).status;
        if (status === 404 || status === 400) {
          // The file is gone or is not a PDF: the same answer the reader got
          // before imports existed, and the entry that led here is stale.
          if (sourcePaths.length === 1) forgetRecent(sourcePaths[0]!);
          setBusy(false);
          setError(
            status === 404
              ? "That file is no longer available."
              : sourcePaths.length === 1
                ? "That file is not a PDF."
                : (apiErrorMessage(cause) ?? "One of those files is not a PDF."),
          );
          return false;
        }
        // The backend is down or failing. Reading the file directly still shows
        // the pages; only the notes are out of reach, and the toast says so.
        console.error(cause);
        setSavedToast("Notes are unavailable right now; opened the file directly.");
        if (activateOpenPath(sourcePaths[0]!, singleName)) return true;
        await openFromPath(sourcePaths[0]!, singleName, stillCurrent);
        return stillCurrent() && openedFile.current?.path === sourcePaths[0];
      }

      if (!stillCurrent()) return false;

      // Opening by the original path is a one-off: from now on the document is
      // the copy, which is already in Recents under its own path.
      for (const path of sourcePaths) {
        if (!documents.some((document) => document.file_path === path)) {
          forgetRecent(path);
        }
      }
      const document = documents[0];
      if (!document) {
        setBusy(false);
        return false;
      }
      onImportedRef.current?.(documents);
      if (activateOpenPath(document.file_path, document.name)) {
        return true;
      }
      await openFromPath(document.file_path, document.name, stillCurrent);
      return stillCurrent() && openedFile.current?.path === document.file_path;
    },
    [activateOpenPath, dispatch, forgetRecent, importDocument, openFromPath, setBusy, setError, setSavedToast],
  );

  const openWithPicker = useCallback(async () => {
    try {
      if (isTauri()) {
        const selected = await open({
          multiple: true,
          title: "Open PDFs",
          filters: [{ name: "PDF", extensions: ["pdf"] }],
        });
        if (selected === null) return;
        const paths = (Array.isArray(selected) ? selected : [selected]).filter((path) => path.length > 0);
        if (paths.length === 0) return;
        await openViaLibrary(paths);
        return;
      }
      fileInputRef.current?.click();
    } catch (cause) {
      console.error(cause);
      setError(cause instanceof Error ? cause.message : "File dialog failed.");
    }
  }, [fileInputRef, openViaLibrary, setError]);

  const onHtmlFiles = useCallback(
    async (files: File[]) => {
      const pdfs = files.filter(isPdfFile);
      if (pdfs.length === 0) return;
      // A desktop file input carries a real path on each file. Those go through
      // the library together, the same way the Open dialog does.
      const paths = pdfs.flatMap((file) => {
        const path = filePathFromFile(file);
        return path ? [path] : [];
      });
      if (paths.length === pdfs.length) {
        await openViaLibrary(paths);
        return;
      }
      // A plain browser file has no path the library can copy, so the viewer
      // shows the first PDF of the selection.
      const file = pdfs[0]!;
      const buffer = await file.arrayBuffer();
      await loadFromBytes(new Uint8Array(buffer), file.name, { path: filePathFromFile(file) });
    },
    [loadFromBytes, openViaLibrary],
  );

  const activeEntry = activeOpenPdf(pool);

  return {
    pdf: activeEntry?.pdf ?? null,
    openDocs: pool.entries,
    activeKey: pool.activeKey,
    activeName: activeEntry?.name ?? null,
    documentRef,
    openedFile,
    pendingPage,
    pendingStrip,
    pendingAnnotation,
    pendingScroll,
    skipRestoreUntilZoom,
    restoreTick,
    bumpRestore,
    activateOpenPath,
    evictPath,
    syncOpenNames,
    openWithPicker,
    openViaLibrary,
    openFromPath,
    loadFromBytes,
    openFiles: onHtmlFiles,
    closePdf,
  };
}
