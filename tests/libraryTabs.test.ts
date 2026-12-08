import { describe, expect, test } from "bun:test";
import libraryTabsReducer, {
  libraryTabActivated,
  libraryTabClosed,
  libraryTabDetached,
  libraryTabForgotten,
  libraryTabInsertedAt,
  libraryTabLabelsSynced,
  libraryTabsOpened,
  libraryTabsReordered,
  libraryTabsRestored,
} from "../src/store/slices/libraryTabsSlice";
import type { PdfTab } from "../src/store/slices/pdfTabsSlice";

const tab = (documentId: number, name = `doc-${documentId}`): PdfTab => ({
  documentId,
  path: `/library/${documentId}.pdf`,
  name,
});

const opened = (...documents: PdfTab[]) =>
  libraryTabsReducer(undefined, libraryTabsOpened(documents));

describe("library tabs", () => {
  test("selecting a PDF adds it as a tab and activates it; selecting an existing tab focuses it without duplicating", () => {
    const first = opened(tab(1, "Alpha"));
    expect(first.tabs.map((entry) => entry.documentId)).toEqual([1]);
    expect(first.activeId).toBe(1);

    const both = libraryTabsReducer(first, libraryTabsOpened([tab(2, "Beta")]));
    expect(both.tabs.map((entry) => entry.name)).toEqual(["Alpha", "Beta"]);
    expect(both.activeId).toBe(2);

    const focused = libraryTabsReducer(both, libraryTabsOpened([tab(1, "Alpha Renamed")]));
    expect(focused.tabs.map((entry) => entry.documentId)).toEqual([1, 2]);
    expect(focused.tabs[0]?.name).toBe("Alpha Renamed");
    expect(focused.activeId).toBe(1);
  });

  test("restores saved tabs and last active selection from app_state_library_pdf", () => {
    const restored = libraryTabsReducer(
      undefined,
      libraryTabsRestored({
        tabs: [tab(3, "Three"), tab(1, "One"), tab(3, "Dup")],
        activeId: 1,
      }),
    );
    expect(restored.tabs.map((entry) => entry.documentId)).toEqual([3, 1]);
    expect(restored.activeId).toBe(1);

    const fallback = libraryTabsReducer(
      undefined,
      libraryTabsRestored({
        tabs: [tab(3), tab(1)],
        activeId: 99,
      }),
    );
    expect(fallback.activeId).toBe(3);
  });

  test("reordering, activating, closing, and detaching mirror pdfTabs behavior", () => {
    let state = opened(tab(1), tab(2), tab(3));
    state = libraryTabsReducer(state, libraryTabActivated(2));
    expect(state.activeId).toBe(2);

    state = libraryTabsReducer(state, libraryTabsReordered([3, 1, 2]));
    expect(state.tabs.map((entry) => entry.documentId)).toEqual([3, 1, 2]);
    expect(state.activeId).toBe(2);

    const detached = libraryTabsReducer(state, libraryTabDetached(2));
    expect(detached.tabs.map((entry) => entry.documentId)).toEqual([3, 1]);
    expect(detached.activeId).toBe(1);
    expect(detached.closedIds).toEqual([]);

    const closed = libraryTabsReducer(detached, libraryTabClosed(1));
    expect(closed.tabs.map((entry) => entry.documentId)).toEqual([3]);
    expect(closed.activeId).toBe(3);
    expect(closed.closedIds).toEqual([1]);

    const empty = libraryTabsReducer(closed, libraryTabClosed(3));
    expect(empty.tabs).toEqual([]);
    expect(empty.activeId).toBeNull();
    expect(empty.closedIds).toEqual([1, 3]);
  });

  test("inserting a docked window tab places it at the slot and deduplicates existing tabs", () => {
    const start = opened(tab(1), tab(2), tab(3));
    const inserted = libraryTabsReducer(start, libraryTabInsertedAt({ tab: tab(4), index: 1 }));
    expect(inserted.tabs.map((entry) => entry.documentId)).toEqual([1, 4, 2, 3]);
    expect(inserted.activeId).toBe(4);

    const moved = libraryTabsReducer(inserted, libraryTabInsertedAt({ tab: tab(1), index: 3 }));
    expect(moved.tabs.map((entry) => entry.documentId)).toEqual([4, 2, 1, 3]);
    expect(moved.activeId).toBe(1);
  });

  test("syncs library renames and drops deleted documents", () => {
    let state = libraryTabsReducer(opened(tab(1, "Old"), tab(2, "Keep")), libraryTabClosed(1));
    state = libraryTabsReducer(
      state,
      libraryTabLabelsSynced([{ documentId: 2, path: "/library/2-new.pdf", name: "Renamed" }]),
    );
    expect(state.tabs[0]?.name).toBe("Renamed");
    expect(state.tabs[0]?.path).toBe("/library/2-new.pdf");

    state = libraryTabsReducer(state, libraryTabForgotten(1));
    expect(state.closedIds).toEqual([]);
    state = libraryTabsReducer(state, libraryTabForgotten(2));
    expect(state.tabs).toEqual([]);
    expect(state.activeId).toBeNull();
  });
});
