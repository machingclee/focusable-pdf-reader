/**
 * Coordinates dragging a detached viewer window's top bar back onto the main
 * application window's active tab bar (either PDF view or Library view).
 *
 * - **In a detached viewer window** (`isViewerWindow` and not `"main"`):
 *   intercepts single-click mousedowns on `data-tauri-drag-region` surfaces in
 *   capture phase (before Tauri's `drag.js`) and invokes
 *   `startDockableWindowDrag`, which runs the native OS window drag while
 *   streaming cursor coordinates relative to `"main"`.
 * - **In `"main"`**: listens for `window-dock:move`, `window-dock:drop` and
 *   `window-dock:cancel`, hit-tests the cursor against the active view's
 *   `.pdf-tabs` (or the virtual tab strip directly below `.toolbar` when the
 *   bar is hidden), collapses the dragged subwindow into a sortable tab in
 *   `PdfTabBar` while hovered (restoring the full window if dragged back out),
 *   and invokes `onDockDrop` / `onDockLibraryDrop` on release over the strip.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { AppTab } from "../TitleBar";
import type { PdfTabDockPreview } from "./PdfTabBar";
import {
  dockOverlayFrame,
  dockSlotIndex,
  isPointInCollapsedTabZone,
  isWindowDragRegionPath,
  virtualTabBarRect,
  type TabBarRect,
} from "../../pdfTabDrag";
import {
  MAIN_LABEL,
  WindowDockEvent,
  currentLabel,
  isTauri,
  parseWindowDockPayload,
  setDockDragCollapsed,
  startDockableWindowDrag,
  subscribe,
  type WindowDockPayload,
} from "../../windowBridge";
import { store } from "../../store/store";

export type DockableDocumentInfo = {
  documentId: number | null;
  filePath: string;
  documentName: string;
};

export type WindowTabDockOptions = {
  /** Whether this window is a detached viewer subwindow (`viewer-doc-*` / `viewer-library-*` / `viewer-note-*`). */
  isViewerWindow: boolean;
  /** Active top-level view in this window (`"pdf"` or `"library"`). */
  view: AppTab;
  /** Ref to the PDF view's `.pdf-tabs` when mounted. */
  tabBarRef: RefObject<HTMLDivElement | null>;
  /** Ref to the Library view's `.pdf-tabs` when mounted. */
  libraryTabBarRef: RefObject<HTMLDivElement | null>;
  /** Returns the document currently open in this window, if any. */
  getOpenDocument: () => DockableDocumentInfo | null;
  /** Called in `"main"` when a detached window is released over the PDF tab bar. */
  onDockDrop: (payload: WindowDockPayload, insertIndex: number) => void;
  /** Called in `"main"` when a detached window is released over the Library tab bar. */
  onDockLibraryDrop: (payload: WindowDockPayload, insertIndex: number) => void;
};

type ResolvedDockHit = {
  insertIndex: number;
  overlayLeft: number;
  overlayWidth: number;
};

function measureBarRect(
  activeView: AppTab,
  tabBar: HTMLDivElement | null,
  libraryTabBar: HTMLDivElement | null,
): TabBarRect | null {
  const activeBar = activeView === "library" ? libraryTabBar : tabBar;
  const barDomRect = activeBar?.getBoundingClientRect();
  if (barDomRect && barDomRect.width > 0 && barDomRect.height > 0) {
    return {
      left: barDomRect.left,
      right: barDomRect.right,
      top: barDomRect.top,
      bottom: barDomRect.bottom,
    };
  }
  const toolbarSelector = activeView === "library" ? ".library .toolbar" : ".pdf-view .toolbar";
  const toolbar = document.querySelector<HTMLElement>(toolbarSelector);
  const toolbarDomRect = toolbar?.getBoundingClientRect();
  if (!toolbarDomRect || toolbarDomRect.width <= 0 || toolbarDomRect.height <= 0) return null;
  return virtualTabBarRect({
    left: toolbarDomRect.left,
    right: toolbarDomRect.right,
    top: toolbarDomRect.top,
    bottom: toolbarDomRect.bottom,
  });
}

function measureDockHit(
  activeView: AppTab,
  payload: WindowDockPayload,
  tabBar: HTMLDivElement | null,
  libraryTabBar: HTMLDivElement | null,
  currentlyCollapsed: boolean,
): ResolvedDockHit | null {
  const barRect = measureBarRect(activeView, tabBar, libraryTabBar);
  if (!barRect) return null;
  if (!isPointInCollapsedTabZone({ x: payload.clientX, y: payload.clientY }, barRect, currentlyCollapsed)) {
    return null;
  }

  const tabs =
    activeView === "library"
      ? store.getState().libraryTabs.tabs
      : store.getState().pdfTabs.tabs;
  const otherCount =
    payload.documentId !== null
      ? tabs.filter((tab) => tab.documentId !== payload.documentId).length
      : tabs.length;

  const insertIndex = dockSlotIndex(payload.clientX, barRect, otherCount);
  const frame = dockOverlayFrame(payload.clientX, barRect, otherCount);

  return {
    insertIndex,
    overlayLeft: frame.left,
    overlayWidth: frame.width,
  };
}

export function useWindowTabDock({
  isViewerWindow,
  view,
  tabBarRef,
  libraryTabBarRef,
  getOpenDocument,
  onDockDrop,
  onDockLibraryDrop,
}: WindowTabDockOptions): {
  pdf: PdfTabDockPreview | null;
  library: PdfTabDockPreview | null;
} {
  const [dockPreview, setDockPreview] = useState<{
    target: AppTab;
    preview: PdfTabDockPreview;
  } | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const getOpenDocumentRef = useRef(getOpenDocument);
  getOpenDocumentRef.current = getOpenDocument;
  const onDockDropRef = useRef(onDockDrop);
  onDockDropRef.current = onDockDrop;
  const onDockLibraryDropRef = useRef(onDockLibraryDrop);
  onDockLibraryDropRef.current = onDockLibraryDrop;
  /** Label of the dragged subwindow currently collapsed to alpha 0, if any. */
  const collapsedSourceRef = useRef<string | null>(null);

  // Source side: detached viewer window starts a tracked native drag on top-bar mousedown.
  useEffect(() => {
    if (!isTauri() || !isViewerWindow || currentLabel() === MAIN_LABEL) return;

    const onMouseDown = (event: MouseEvent) => {
      // Only intercept single primary-button presses; double-clicks still pass
      // through to Tauri's drag.js for native maximize/zoom.
      if (event.button !== 0 || event.detail !== 1) return;
      if (!isWindowDragRegionPath(event.composedPath())) return;
      const doc = getOpenDocumentRef.current();
      if (!doc || doc.filePath.length === 0) return;

      event.preventDefault();
      event.stopImmediatePropagation();

      void startDockableWindowDrag(doc).catch((cause) => {
        console.error(cause);
        void getCurrentWindow().startDragging().catch(() => {});
      });
    };

    window.addEventListener("mousedown", onMouseDown, true);
    return () => window.removeEventListener("mousedown", onMouseDown, true);
  }, [isViewerWindow]);

  // Target side: main window collapses the dragged subwindow into a sortable tab on hover
  // and commits the dock on drop into whichever view's tab bar is visible.
  useEffect(() => {
    if (!isTauri() || currentLabel() !== MAIN_LABEL) return;

    const syncCollapsed = (nextLabel: string | null) => {
      const prev = collapsedSourceRef.current;
      if (prev === nextLabel) return;
      collapsedSourceRef.current = nextLabel;
      if (prev !== null) void setDockDragCollapsed(prev, false);
      if (nextLabel !== null) void setDockDragCollapsed(nextLabel, true);
    };

    const unlistenMove = subscribe<unknown>(WindowDockEvent.Move, (raw) => {
      const payload = parseWindowDockPayload(raw);
      const activeView = viewRef.current;
      if (!payload || !payload.moved || (activeView !== "pdf" && activeView !== "library")) {
        syncCollapsed(null);
        setDockPreview(null);
        return;
      }
      const alreadyCollapsed = collapsedSourceRef.current === payload.sourceLabel;
      const hit = measureDockHit(
        activeView,
        payload,
        tabBarRef.current,
        libraryTabBarRef.current,
        alreadyCollapsed,
      );
      if (!hit) {
        syncCollapsed(null);
        setDockPreview(null);
        return;
      }
      syncCollapsed(payload.sourceLabel);
      setDockPreview((current) =>
        current &&
        current.target === activeView &&
        current.preview.documentId === payload.documentId &&
        current.preview.documentName === payload.documentName &&
        current.preview.insertIndex === hit.insertIndex &&
        Math.abs(current.preview.overlayLeft - hit.overlayLeft) < 0.5 &&
        Math.abs(current.preview.overlayWidth - hit.overlayWidth) < 0.5
          ? current
          : {
              target: activeView,
              preview: {
                documentId: payload.documentId,
                documentName: payload.documentName,
                insertIndex: hit.insertIndex,
                overlayLeft: hit.overlayLeft,
                overlayWidth: hit.overlayWidth,
              },
            },
      );
    });

    const unlistenCancel = subscribe<unknown>(WindowDockEvent.Cancel, () => {
      syncCollapsed(null);
      setDockPreview(null);
    });

    const unlistenDrop = subscribe<unknown>(WindowDockEvent.Drop, (raw) => {
      const payload = parseWindowDockPayload(raw);
      const activeView = viewRef.current;
      const wasCollapsed = payload !== null && collapsedSourceRef.current === payload.sourceLabel;
      setDockPreview(null);

      if (!payload || !payload.moved || (activeView !== "pdf" && activeView !== "library")) {
        syncCollapsed(null);
        return;
      }
      const hit = measureDockHit(
        activeView,
        payload,
        tabBarRef.current,
        libraryTabBarRef.current,
        wasCollapsed,
      );
      if (!hit) {
        syncCollapsed(null);
        return;
      }
      // Keep the subwindow invisible while the dock handler closes it so it never
      // flashes back over the main window on release.
      collapsedSourceRef.current = null;
      if (activeView === "library") {
        onDockLibraryDropRef.current(payload, hit.insertIndex);
      } else {
        onDockDropRef.current(payload, hit.insertIndex);
      }
    });

    return () => {
      unlistenMove();
      unlistenCancel();
      unlistenDrop();
      syncCollapsed(null);
    };
  }, [libraryTabBarRef, tabBarRef]);

  return {
    pdf: view === "pdf" && dockPreview?.target === "pdf" ? dockPreview.preview : null,
    library: view === "library" && dockPreview?.target === "library" ? dockPreview.preview : null,
  };
}
