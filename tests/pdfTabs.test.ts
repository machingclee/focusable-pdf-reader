import { describe, expect, test } from "bun:test";
import pdfTabsReducer, {
  pdfPlaceRemembered,
  tabClosed,
  tabDetached,
  tabForgotten,
  tabInsertedAt,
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

  test("detaching removes the tab without adding to closedIds and keeps its scroll place", () => {
    const place = { page: 8, fracY: 0.5, fracX: 0 };
    const start = pdfTabsReducer(
      { ...opened(tab(1), tab(2), tab(3)), activeId: 2 },
      pdfPlaceRemembered({ path: "/library/2.pdf", place }),
    );
    const detached = pdfTabsReducer(start, tabDetached(2));
    expect(detached.tabs.map((entry) => entry.documentId)).toEqual([1, 3]);
    expect(detached.activeId).toBe(3);
    expect(detached.closedIds).toEqual([]);
    expect(detached.places["/library/2.pdf"]).toEqual(place);

    // Detaching a background tab leaves the active document untouched.
    const background = pdfTabsReducer(detached, tabDetached(1));
    expect(background.tabs.map((entry) => entry.documentId)).toEqual([3]);
    expect(background.activeId).toBe(3);
    expect(background.closedIds).toEqual([]);
  });

  test("inserting a docked tab puts it at the requested slot and clears closedIds", () => {
    const start = pdfTabsReducer(opened(tab(1), tab(2), tab(3)), tabClosed(2));
    expect(start.tabs.map((entry) => entry.documentId)).toEqual([1, 3]);
    expect(start.closedIds).toEqual([2]);

    const middle = pdfTabsReducer(start, tabInsertedAt({ tab: tab(2, "two"), index: 1 }));
    expect(middle.tabs.map((entry) => entry.documentId)).toEqual([1, 2, 3]);
    expect(middle.activeId).toBe(2);
    expect(middle.closedIds).toEqual([]);

    const front = pdfTabsReducer(middle, tabInsertedAt({ tab: tab(4, "four"), index: -5 }));
    expect(front.tabs.map((entry) => entry.documentId)).toEqual([4, 1, 2, 3]);
    expect(front.activeId).toBe(4);

    const end = pdfTabsReducer(front, tabInsertedAt({ tab: tab(5, "five"), index: 99 }));
    expect(end.tabs.map((entry) => entry.documentId)).toEqual([4, 1, 2, 3, 5]);
    expect(end.activeId).toBe(5);
  });

  test("inserting a document that is already a tab moves it to the target gap without duplicating", () => {
    const start = opened(tab(1), tab(2), tab(3));

    // Move first tab into the gap between 2 and 3 (visual index 2 -> lands at index 1).
    const movedRight = pdfTabsReducer(start, tabInsertedAt({ tab: tab(1), index: 2 }));
    expect(movedRight.tabs.map((entry) => entry.documentId)).toEqual([2, 1, 3]);
    expect(movedRight.activeId).toBe(1);

    // Move last tab into the gap before 1 (visual index 1 -> lands at index 1).
    const movedLeft = pdfTabsReducer(movedRight, tabInsertedAt({ tab: tab(3), index: 1 }));
    expect(movedLeft.tabs.map((entry) => entry.documentId)).toEqual([2, 3, 1]);
    expect(movedLeft.activeId).toBe(3);
  });
});
