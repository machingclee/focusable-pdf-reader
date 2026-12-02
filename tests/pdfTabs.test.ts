import { describe, expect, test } from "bun:test";
import pdfTabsReducer, {
  pdfPlaceRemembered,
  tabClosed,
  tabForgotten,
  tabLabelsSynced,
  tabsOpened,
  tabsReordered,
  type PdfTab,
} from "../src/store/slices/pdfTabsSlice";

const tab = (documentId: number, name = `doc-${documentId}`): PdfTab => ({
  documentId,
  path: `/library/${documentId}.pdf`,
  name,
});

const opened = (...documents: PdfTab[]) => pdfTabsReducer(undefined, tabsOpened(documents));

describe("pdf tabs", () => {
  test("opening a PDF adds a tab and shows it, and a second open keeps the first", () => {
    const first = opened(tab(1, "one"));
    expect(first.tabs.map((entry) => entry.documentId)).toEqual([1]);
    expect(first.activeId).toBe(1);

    const both = pdfTabsReducer(first, tabsOpened([tab(2, "two")]));
    expect(both.tabs.map((entry) => entry.name)).toEqual(["one", "two"]);
    expect(both.activeId).toBe(2);
  });

  test("opening a document that is already a tab shows that tab instead of adding another", () => {
    const both = opened(tab(1), tab(2));
    const again = pdfTabsReducer(both, tabsOpened([tab(1, "renamed")]));
    expect(again.tabs.map((entry) => entry.documentId)).toEqual([1, 2]);
    expect(again.tabs[0]?.name).toBe("renamed");
    expect(again.activeId).toBe(1);
  });

  test("closing pushes the id, and the tab on the right takes over", () => {
    const three = opened(tab(1), tab(2), tab(3));
    const closed = pdfTabsReducer(
      { ...three, activeId: 2 },
      tabClosed(2),
    );
    expect(closed.tabs.map((entry) => entry.documentId)).toEqual([1, 3]);
    expect(closed.activeId).toBe(3);
    expect(closed.closedIds).toEqual([2]);
  });

  test("closing the last tab shows the one on its left, and closing a background tab leaves the page", () => {
    const three = opened(tab(1), tab(2), tab(3));
    const last = pdfTabsReducer({ ...three, activeId: 3 }, tabClosed(3));
    expect(last.activeId).toBe(2);
    const background = pdfTabsReducer(last, tabClosed(1));
    expect(background.activeId).toBe(2);
    expect(background.closedIds).toEqual([3, 1]);
  });

  test("reopening walks the closed ids last-in first-out, and opening removes that id", () => {
    const closed = [1, 2, 3].reduce(
      (state, id) => pdfTabsReducer(state, tabClosed(id)),
      opened(tab(1), tab(2), tab(3)),
    );
    expect(closed.closedIds).toEqual([1, 2, 3]);
    const restored = pdfTabsReducer(closed, tabsOpened([tab(3, "three")]));
    expect(restored.closedIds).toEqual([1, 2]);
    expect(restored.activeId).toBe(3);
    expect(restored.tabs.map((entry) => entry.documentId)).toEqual([3]);
  });

  test("a deleted document is dropped from the tabs and from the restore stack", () => {
    const state = pdfTabsReducer(opened(tab(1), tab(2)), tabClosed(1));
    const forgotten = pdfTabsReducer(state, tabForgotten(2));
    expect(forgotten.tabs).toEqual([]);
    expect(forgotten.activeId).toBeNull();
    const stillClosed = pdfTabsReducer(
      pdfTabsReducer(opened(tab(4), tab(5)), tabClosed(4)),
      tabForgotten(4),
    );
    expect(stillClosed.closedIds).toEqual([]);
    expect(stillClosed.activeId).toBe(5);
  });

  test("a drag swaps the tab order and leaves the open document where it is", () => {
    const state = opened(tab(1), tab(2), tab(3));
    const moved = pdfTabsReducer(state, tabsReordered([3, 1, 2]));
    expect(moved.tabs.map((entry) => entry.documentId)).toEqual([3, 1, 2]);
    expect(moved.activeId).toBe(1);
  });

  test("a file keeps the line it was left on, including after its tab is closed", () => {
    const place = { page: 12, fracY: 0.4, fracX: 0 };
    const state = pdfTabsReducer(
      opened(tab(1)),
      pdfPlaceRemembered({ path: "/library/1.pdf", place }),
    );
    expect(state.places["/library/1.pdf"]).toEqual(place);

    const closed = pdfTabsReducer(state, tabClosed(1));
    expect(closed.places["/library/1.pdf"]).toEqual(place);

    const again = pdfTabsReducer(closed, tabsOpened([tab(1)]));
    expect(again.places["/library/1.pdf"]).toEqual(place);
  });

  test("a renamed path keeps its line, and deleting the document drops it", () => {
    const place = { page: 3, fracY: 0.2, fracX: 0 };
    const state = pdfTabsReducer(
      opened(tab(1)),
      pdfPlaceRemembered({ path: "/library/1.pdf", place }),
    );
    const renamed = pdfTabsReducer(
      state,
      tabLabelsSynced([{ documentId: 1, path: "/library/renamed.pdf", name: "renamed" }]),
    );
    expect(renamed.places["/library/1.pdf"]).toBeUndefined();
    expect(renamed.places["/library/renamed.pdf"]).toEqual(place);

    const forgotten = pdfTabsReducer(renamed, tabForgotten(1));
    expect(forgotten.places["/library/renamed.pdf"]).toBeUndefined();
  });
});
