import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import type { PdfScrollPlace } from "../../pdfScrollPlace";

/**
 * The PDFs open in this window, as tabs.
 *
 * One document is on screen. The others stay as tabs, in the order the reader
 * left them, and closing one remembers its id so ⌘⇧T can open it again — the
 * most recently closed first. The ids are this window's own: nothing here is
 * written to the backend, and another window has its own list.
 *
 * The parsed PDF is not here. A tab is the identity the session needs to load
 * that document again: its id, the library path, and the name on the tab.
 * Where the reader left off is `places`, keyed by that path: a few numbers per
 * file, kept so a switch can return to the same line without holding the file.
 */
export type PdfTab = {
  documentId: number;
  path: string;
  name: string;
};

export type PdfTabsState = {
  tabs: PdfTab[];
  /** The tab on screen, or null when none is open. */
  activeId: number | null;
  /**
   * Document ids closed from a tab, oldest first.
   *
   * The last id is the one ⌘⇧T opens. Opening a document removes its id, so a
   * restore cannot bring back something that is already a tab.
   */
  closedIds: number[];
  /**
   * Where each file was left, by library path.
   *
   * Survives closing a tab, so opening it again in this window returns to the
   * same line. A deleted document drops its entry with the tab.
   */
  places: Record<string, PdfScrollPlace>;
};

const initialState: PdfTabsState = {
  tabs: [],
  activeId: null,
  closedIds: [],
  places: {},
};

/** A fraction that is a real position on a page, or null when it is not. */
function scrollPlace(value: PdfScrollPlace): PdfScrollPlace | null {
  const page = Math.round(value.page);
  if (!Number.isFinite(page) || page < 1) return null;
  const unit = (part: number) => {
    if (!Number.isFinite(part)) return 0;
    return Math.min(1, Math.max(0, part));
  };
  return { page, fracY: unit(value.fracY), fracX: unit(value.fracX) };
}

/** The place followed the file to its new path. */
function movePlace(state: PdfTabsState, from: string, to: string) {
  if (from === to) return;
  const place = state.places[from];
  if (!place) return;
  if (!state.places[to]) state.places[to] = place;
  delete state.places[from];
}

const pdfTabsSlice = createSlice({
  name: "pdfTabs",
  initialState,
  reducers: {
    /**
     * These documents are open as tabs, and the first of them is on screen.
     *
     * A document already open keeps its place; its name and path are brought up
     * to date. One that was closed is taken off the restore stack, because it is
     * open again.
     */
    tabsOpened(state, action: PayloadAction<PdfTab[]>) {
      const incoming = action.payload;
      if (incoming.length === 0) return;
      for (const tab of incoming) {
        const existing = state.tabs.find((entry) => entry.documentId === tab.documentId);
        if (existing) {
          existing.name = tab.name;
          movePlace(state, existing.path, tab.path);
          existing.path = tab.path;
        } else {
          state.tabs.push(tab);
        }
        state.closedIds = state.closedIds.filter((id) => id !== tab.documentId);
      }
      const active = incoming[0];
      if (active) state.activeId = active.documentId;
    },
    /** Show this tab. It has to be one of the open ones. */
    tabActivated(state, action: PayloadAction<number>) {
      if (!state.tabs.some((tab) => tab.documentId === action.payload)) return;
      state.activeId = action.payload;
    },
    /** The tab strip's order, after a drag. Ids the strip does not mention stay at the end. */
    tabsReordered(state, action: PayloadAction<number[]>) {
      const byId = new Map(state.tabs.map((tab) => [tab.documentId, tab]));
      const next: PdfTab[] = [];
      for (const id of action.payload) {
        const tab = byId.get(id);
        if (!tab) continue;
        next.push(tab);
        byId.delete(id);
      }
      for (const tab of byId.values()) next.push(tab);
      state.tabs = next;
    },
    /**
     * Close this tab and remember it for ⌘⇧T.
     *
     * The tab on screen, closed, gives way to the one on its right, or the one
     * on its left when it was the last. A tab that was not on screen leaves the
     * one that is where it was.
     */
    tabClosed(state, action: PayloadAction<number>) {
      const id = action.payload;
      const index = state.tabs.findIndex((tab) => tab.documentId === id);
      if (index < 0) return;
      state.tabs.splice(index, 1);
      state.closedIds.push(id);
      if (state.activeId !== id) return;
      const neighbor = state.tabs[index] ?? state.tabs[index - 1] ?? null;
      state.activeId = neighbor?.documentId ?? null;
    },
    /**
     * Detach this tab into a window of its own.
     *
     * Like `tabClosed`, the neighbor on the right (or left when it was last)
     * takes over when the detached tab was on screen, and its remembered scroll
     * place stays in `places`. Unlike a close, the id is not pushed onto
     * `closedIds` because the PDF is still open in its own window.
     */
    tabDetached(state, action: PayloadAction<number>) {
      const id = action.payload;
      const index = state.tabs.findIndex((tab) => tab.documentId === id);
      if (index < 0) return;
      state.tabs.splice(index, 1);
      if (state.activeId !== id) return;
      const neighbor = state.tabs[index] ?? state.tabs[index - 1] ?? null;
      state.activeId = neighbor?.documentId ?? null;
    },
    /**
     * Insert (or move) a tab at a chosen slot in the strip and show it.
     *
     * Used when a detached PDF window is dragged back onto the main window's
     * tab bar: the PDF lands at the exact gap the cursor pointed at, and any
     * existing tab for that document moves to that slot instead of duplicating.
     */
    tabInsertedAt(state, action: PayloadAction<{ tab: PdfTab; index: number }>) {
      const { tab, index } = action.payload;
      const rawIndex = Number.isFinite(index) ? Math.round(index) : state.tabs.length;
      const clampedBefore = Math.max(0, Math.min(state.tabs.length, rawIndex));
      const existingIndex = state.tabs.findIndex((entry) => entry.documentId === tab.documentId);
      if (existingIndex >= 0) {
        const existing = state.tabs[existingIndex]!;
        movePlace(state, existing.path, tab.path);
        const updated: PdfTab = {
          documentId: tab.documentId,
          path: tab.path,
          name: tab.name,
        };
        state.tabs.splice(existingIndex, 1);
        const target = existingIndex < clampedBefore ? clampedBefore - 1 : clampedBefore;
        state.tabs.splice(Math.max(0, Math.min(state.tabs.length, target)), 0, updated);
      } else {
        state.tabs.splice(clampedBefore, 0, tab);
      }
      state.closedIds = state.closedIds.filter((id) => id !== tab.documentId);
      state.activeId = tab.documentId;
    },
    /**
     * The document is gone from the library: drop its tab and any restore entry.
     *
     * It is not a close the reader can undo. The next tab, when this one was on
     * screen, is the first that remains.
     */
    tabForgotten(state, action: PayloadAction<number>) {
      const id = action.payload;
      const index = state.tabs.findIndex((tab) => tab.documentId === id);
      const gone = state.tabs[index];
      if (gone) delete state.places[gone.path];
      state.tabs = state.tabs.filter((tab) => tab.documentId !== id);
      state.closedIds = state.closedIds.filter((closed) => closed !== id);
      if (state.activeId !== id) return;
      state.activeId = state.tabs[Math.min(index, state.tabs.length - 1)]?.documentId ?? null;
    },
    /**
     * Names and paths from the library, for tabs already open.
     *
     * A rename in the documents column would otherwise leave the old name on the
     * tab until that document was opened again.
     */
    tabLabelsSynced(state, action: PayloadAction<PdfTab[]>) {
      const byId = new Map(action.payload.map((tab) => [tab.documentId, tab]));
      for (const tab of state.tabs) {
        const next = byId.get(tab.documentId);
        if (!next) continue;
        tab.name = next.name;
        movePlace(state, tab.path, next.path);
        tab.path = next.path;
      }
    },
    /** The file on screen was left at this line. The next open of that path returns here. */
    pdfPlaceRemembered(state, action: PayloadAction<{ path: string; place: PdfScrollPlace }>) {
      const place = scrollPlace(action.payload.place);
      if (!place || action.payload.path.length === 0) return;
      state.places[action.payload.path] = place;
    },
  },
});

export const {
  tabsOpened,
  tabActivated,
  tabsReordered,
  tabClosed,
  tabDetached,
  tabInsertedAt,
  tabForgotten,
  tabLabelsSynced,
  pdfPlaceRemembered,
} = pdfTabsSlice.actions;

export default pdfTabsSlice.reducer;

type WithPdfTabs = { pdfTabs: PdfTabsState };
export const selectPdfTabs = (state: WithPdfTabs) => state.pdfTabs.tabs;
export const selectActivePdfId = (state: WithPdfTabs) => state.pdfTabs.activeId;
export const selectClosedPdfIds = (state: WithPdfTabs) => state.pdfTabs.closedIds;

/** Where this file was left in this window, or null when it has not been read here. */
export function selectPdfScrollPlace(state: WithPdfTabs, path: string): PdfScrollPlace | null {
  return state.pdfTabs.places[path] ?? null;
}

/** The tab on screen, or null when the strip is empty. */
export function selectActivePdfTab(state: WithPdfTabs): PdfTab | null {
  const { tabs, activeId } = state.pdfTabs;
  return tabs.find((tab) => tab.documentId === activeId) ?? null;
}
