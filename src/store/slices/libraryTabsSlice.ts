import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import type { PdfTab } from "./pdfTabsSlice";

/**
 * The PDFs open as tabs in the Library view of this window.
 *
 * Mirrors `pdfTabsSlice`: single-clicking a PDF in the Library opens (or
 * focuses) its tab, selecting a tab selects that PDF in the Library, tabs can
 * be reordered or torn out into a Library-view window of their own, and closing
 * a tab remembers its id for ⌘⇧T. Persistence lives in `app_state_library_pdf`.
 */
export type LibraryTabsState = {
  tabs: PdfTab[];
  /** The selected Library tab's document id, or null when no tab is open. */
  activeId: number | null;
  /** Document ids closed from the Library tab bar, oldest first (⌘⇧T pops the last). */
  closedIds: number[];
};

const initialState: LibraryTabsState = {
  tabs: [],
  activeId: null,
  closedIds: [],
};

const libraryTabsSlice = createSlice({
  name: "libraryTabs",
  initialState,
  reducers: {
    /**
     * Restore saved tabs and active selection from `app_state_library_pdf` on
     * launch (or seed a detached Library window with the dragged document).
     */
    libraryTabsRestored(
      state,
      action: PayloadAction<{ tabs: PdfTab[]; activeId: number | null }>,
    ) {
      const seen = new Set<number>();
      const nextTabs: PdfTab[] = [];
      for (const tab of action.payload.tabs) {
        if (seen.has(tab.documentId)) continue;
        seen.add(tab.documentId);
        nextTabs.push(tab);
      }
      state.tabs = nextTabs;
      const wanted = action.payload.activeId;
      state.activeId =
        wanted !== null && nextTabs.some((tab) => tab.documentId === wanted)
          ? wanted
          : (nextTabs[0]?.documentId ?? null);
      state.closedIds = state.closedIds.filter((id) => !seen.has(id));
    },
    /**
     * Open one or more documents as Library tabs and activate the first of them.
     * A document already in the strip keeps its slot and becomes active.
     */
    libraryTabsOpened(state, action: PayloadAction<PdfTab[]>) {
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
    /** Select this open Library tab. */
    libraryTabActivated(state, action: PayloadAction<number>) {
      if (!state.tabs.some((tab) => tab.documentId === action.payload)) return;
      state.activeId = action.payload;
    },
    /** Reorder Library tabs after a drag. Unmentioned ids stay at the end. */
    libraryTabsReordered(state, action: PayloadAction<number[]>) {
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
    /** Close a Library tab and remember it for ⌘⇧T. */
    libraryTabClosed(state, action: PayloadAction<number>) {
      const id = action.payload;
      const index = state.tabs.findIndex((tab) => tab.documentId === id);
      if (index < 0) return;
      state.tabs.splice(index, 1);
      state.closedIds.push(id);
      if (state.activeId !== id) return;
      const neighbor = state.tabs[index] ?? state.tabs[index - 1] ?? null;
      state.activeId = neighbor?.documentId ?? null;
    },
    /** Detach a Library tab into a new Library-view window without recording it in closedIds. */
    libraryTabDetached(state, action: PayloadAction<number>) {
      const id = action.payload;
      const index = state.tabs.findIndex((tab) => tab.documentId === id);
      if (index < 0) return;
      state.tabs.splice(index, 1);
      if (state.activeId !== id) return;
      const neighbor = state.tabs[index] ?? state.tabs[index - 1] ?? null;
      state.activeId = neighbor?.documentId ?? null;
    },
    /** Insert (or move) a docked tab at a chosen slot in the Library tab strip and activate it. */
    libraryTabInsertedAt(state, action: PayloadAction<{ tab: PdfTab; index: number }>) {
      const { tab, index } = action.payload;
      const rawIndex = Number.isFinite(index) ? Math.round(index) : state.tabs.length;
      const clampedBefore = Math.max(0, Math.min(state.tabs.length, rawIndex));
      const existingIndex = state.tabs.findIndex((entry) => entry.documentId === tab.documentId);
      if (existingIndex >= 0) {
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
    /** Drop a deleted document from the Library tabs and closed stack. */
    libraryTabForgotten(state, action: PayloadAction<number>) {
      const id = action.payload;
      const index = state.tabs.findIndex((tab) => tab.documentId === id);
      state.tabs = state.tabs.filter((tab) => tab.documentId !== id);
      state.closedIds = state.closedIds.filter((closed) => closed !== id);
      if (state.activeId !== id) return;
      state.activeId = state.tabs[Math.min(index, state.tabs.length - 1)]?.documentId ?? null;
    },
    /** Keep names and paths of open Library tabs in sync with library renames. */
    libraryTabLabelsSynced(state, action: PayloadAction<PdfTab[]>) {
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
  libraryTabsRestored,
  libraryTabsOpened,
  libraryTabActivated,
  libraryTabsReordered,
  libraryTabClosed,
  libraryTabDetached,
  libraryTabInsertedAt,
  libraryTabForgotten,
  libraryTabLabelsSynced,
} = libraryTabsSlice.actions;

export default libraryTabsSlice.reducer;

type WithLibraryTabs = { libraryTabs: LibraryTabsState };
export const selectLibraryTabs = (state: WithLibraryTabs) => state.libraryTabs.tabs;
export const selectActiveLibraryTabId = (state: WithLibraryTabs) => state.libraryTabs.activeId;
export const selectClosedLibraryIds = (state: WithLibraryTabs) => state.libraryTabs.closedIds;

export function selectActiveLibraryTab(state: WithLibraryTabs): PdfTab | null {
  const { tabs, activeId } = state.libraryTabs;
  return tabs.find((tab) => tab.documentId === activeId) ?? null;
}
