/**
 * Coordinates dragging a detached PDF viewer window's top bar back onto the
 * main application window's PDF tab bar.
 *
 * - **In a detached viewer window** (`isViewerWindow` and not `"main"`):
 *   intercepts single-click mousedowns on `data-tauri-drag-region` surfaces in
 *   capture phase (before Tauri's `drag.js`) and invokes
 *   `startDockableWindowDrag`, which runs the native OS window drag while
 *   streaming cursor coordinates relative to `"main"`.
 * - **In `"main"`**: listens for `window-dock:move`, `window-dock:drop` and
 *   `window-dock:cancel`, hit-tests the cursor against `.pdf-tabs` (or the
 *   virtual tab strip directly below `.toolbar` when fewer than 2 tabs are
 *   open), collapses the dragged subwindow into a sortable tab in `PdfTabBar`
 *   while hovered (restoring the full window if dragged back out), and invokes
 *   `onDockDrop` on release over the tab strip.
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
  /** Whether this window is a detached viewer subwindow (`viewer-doc-*` / `viewer-note-*`). */
  isViewerWindow: boolean;
  /** Active top-level view in this window (`"pdf"` or `"library"`). */
  view: AppTab;
  /** Ref to `.pdf-tabs` when mounted. */
  tabBarRef: RefObject<HTMLDivElement | null>;
  /** Returns the document currently open in this window, if any. */
  getOpenDocument: () => DockableDocumentInfo | null;
  /** Called in `"main"` when a detached PDF window is released over the tab bar. */
  onDockDrop: (payload: WindowDockPayload, insertIndex: number) => void;
};

type ResolvedDockHit = {
  insertIndex: number;
  overlayLeft: number;
  overlayWidth: number;
};

function measureBarRect(tabBar: HTMLDivElement | null): TabBarRect | null {
  const barDomRect = tabBar?.getBoundingClientRect();
  if (barDomRect && barDomRect.width > 0 && barDomRect.height > 0) {
    return {
      left: barDomRect.left,
      right: barDomRect.right,
      top: barDomRect.top,
      bottom: barDomRect.bottom,
    };
  }
  const toolbar = document.querySelector<HTMLElement>(".pdf-view .toolbar");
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
  payload: WindowDockPayload,
  tabBar: HTMLDivElement | null,
  currentlyCollapsed: boolean,
): ResolvedDockHit | null {
  const barRect = measureBarRect(tabBar);
  if (!barRect) return null;
  if (!isPointInCollapsedTabZone({ x: payload.clientX, y: payload.clientY }, barRect, currentlyCollapsed)) {
    return null;
  }

  const tabs = store.getState().pdfTabs.tabs;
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
  getOpenDocument,
  onDockDrop,
}: WindowTabDockOptions): PdfTabDockPreview | null {
  const [dockPreview, setDockPreview] = useState<PdfTabDockPreview | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const getOpenDocumentRef = useRef(getOpenDocument);
  getOpenDocumentRef.current = getOpenDocument;
  const onDockDropRef = useRef(onDockDrop);
  onDockDropRef.current = onDockDrop;
  /** Label of the dragged subwindow currently collapsed to alpha 0, if any. */
  const collapsedSourceRef = useRef<string | null>(null);

  // Source side: detached PDF viewer window starts a tracked native drag on top-bar mousedown.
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
  // and commits the dock on drop.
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
      if (!payload || !payload.moved || viewRef.current !== "pdf") {
        syncCollapsed(null);
        setDockPreview(null);
        return;
      }
      const alreadyCollapsed = collapsedSourceRef.current === payload.sourceLabel;
      const hit = measureDockHit(payload, tabBarRef.current, alreadyCollapsed);
      if (!hit) {
        syncCollapsed(null);
        setDockPreview(null);
        return;
      }
      syncCollapsed(payload.sourceLabel);
      setDockPreview((current) =>
        current &&
        current.documentId === payload.documentId &&
        current.documentName === payload.documentName &&
        current.insertIndex === hit.insertIndex &&
        Math.abs(current.overlayLeft - hit.overlayLeft) < 0.5 &&
        Math.abs(current.overlayWidth - hit.overlayWidth) < 0.5
          ? current
          : {
              documentId: payload.documentId,
              documentName: payload.documentName,
              insertIndex: hit.insertIndex,
              overlayLeft: hit.overlayLeft,
              overlayWidth: hit.overlayWidth,
            },
      );
    });

    const unlistenCancel = subscribe<unknown>(WindowDockEvent.Cancel, () => {
      syncCollapsed(null);
      setDockPreview(null);
    });

    const unlistenDrop = subscribe<unknown>(WindowDockEvent.Drop, (raw) => {
      const payload = parseWindowDockPayload(raw);
      const wasCollapsed = payload !== null && collapsedSourceRef.current === payload.sourceLabel;
      setDockPreview(null);

      if (!payload || !payload.moved || viewRef.current !== "pdf") {
        syncCollapsed(null);
        return;
      }
      const hit = measureDockHit(payload, tabBarRef.current, wasCollapsed);
      if (!hit) {
        syncCollapsed(null);
        return;
      }
      // Keep the subwindow invisible while `onDockDrop` closes it so it never
      // flashes back over the main window on release.
      collapsedSourceRef.current = null;
      onDockDropRef.current(payload, hit.insertIndex);
    });

    return () => {
      unlistenMove();
      unlistenCancel();
      unlistenDrop();
      syncCollapsed(null);
    };
  }, [tabBarRef]);

  return view === "pdf" ? dockPreview : null;
}
