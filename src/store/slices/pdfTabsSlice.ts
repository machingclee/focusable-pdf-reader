import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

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
};

const initialState: PdfTabsState = {
  tabs: [],
  activeId: null,
  closedIds: [],
};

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
     * The document is gone from the library: drop its tab and any restore entry.
     *
     * It is not a close the reader can undo. The next tab, when this one was on
     * screen, is the first that remains.
     */
    tabForgotten(state, action: PayloadAction<number>) {
      const id = action.payload;
      const index = state.tabs.findIndex((tab) => tab.documentId === id);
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
        tab.path = next.path;
      }
    },
  },
});

export const {
  tabsOpened,
  tabActivated,
  tabsReordered,
  tabClosed,
  tabForgotten,
  tabLabelsSynced,
} = pdfTabsSlice.actions;

export default pdfTabsSlice.reducer;

type WithPdfTabs = { pdfTabs: PdfTabsState };
export const selectPdfTabs = (state: WithPdfTabs) => state.pdfTabs.tabs;
export const selectActivePdfId = (state: WithPdfTabs) => state.pdfTabs.activeId;
export const selectClosedPdfIds = (state: WithPdfTabs) => state.pdfTabs.closedIds;

/** The tab on screen, or null when the strip is empty. */
export function selectActivePdfTab(state: WithPdfTabs): PdfTab | null {
  const { tabs, activeId } = state.pdfTabs;
  return tabs.find((tab) => tab.documentId === activeId) ?? null;
}
