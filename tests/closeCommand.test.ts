import { describe, expect, test } from "bun:test";
import { closedByCommandW, type CloseCommandFacts } from "../src/closeCommand";

const facts = (over: Partial<CloseCommandFacts> = {}): CloseCommandFacts => ({
  view: "pdf",
  isWindowOfItsOwn: false,
  pdfOpen: true,
  activeTabId: 1,
  noteDialogOpen: false,
  ...over,
});

describe("what one ⌘W press closes", () => {
  test("the PDF tab on screen, when one is open in the PDF view", () => {
    expect(closedByCommandW(facts())).toBe("pdf-tab");
  });

  test("the window, when no PDF is open", () => {
    expect(closedByCommandW(facts({ activeTabId: null, pdfOpen: false }))).toBe("window");
  });

  test("the PDF on screen, when it has no tab to its name", () => {
    // Opened while the backend was down: the document is real, the library row is
    // not, so there is no tab to remove — and it is still the thing in front.
    expect(closedByCommandW(facts({ activeTabId: null }))).toBe("pdf-tab");
  });

  test("the window, when the Library is the view on screen", () => {
    // The tab strip is the PDF view's: a document the reader cannot see is not
    // the thing in front of them.
    expect(closedByCommandW(facts({ view: "library" }))).toBe("window");
    expect(closedByCommandW(facts({ view: "library", activeTabId: null, pdfOpen: false }))).toBe(
      "window",
    );
  });

  test("the window, in a window opened on one passage — that window is the document", () => {
    expect(closedByCommandW(facts({ isWindowOfItsOwn: true }))).toBe("window");
  });

  test("the popup, ahead of everything, because it is holding unsaved writing", () => {
    expect(closedByCommandW(facts({ noteDialogOpen: true }))).toBe("note-dialog");
    expect(
      closedByCommandW(facts({ noteDialogOpen: true, activeTabId: null, pdfOpen: false })),
    ).toBe("note-dialog");
    expect(
      closedByCommandW(facts({ noteDialogOpen: true, view: "library", isWindowOfItsOwn: true })),
    ).toBe("note-dialog");
  });

  test("closing the last tab leaves the invitation, and the next press takes the window", () => {
    // Two presses rather than one: ⌘W means the document first, and the window is
    // what is left when there is no document at all.
    expect(closedByCommandW(facts({ activeTabId: 3 }))).toBe("pdf-tab");
    expect(closedByCommandW(facts({ activeTabId: null, pdfOpen: false }))).toBe("window");
  });

  test("closes the active Library tab when in Library view, and the window once none remain", () => {
    expect(closedByCommandW(facts({ view: "library", activeLibraryTabId: 7 }))).toBe("library-tab");
    expect(closedByCommandW(facts({ view: "library", activeLibraryTabId: null }))).toBe("window");
    expect(
      closedByCommandW(facts({ view: "library", activeLibraryTabId: 7, isWindowOfItsOwn: true })),
    ).toBe("window");
  });
});
