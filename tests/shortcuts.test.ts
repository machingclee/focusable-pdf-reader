import { describe, expect, test } from "bun:test";
import {
  closeTabShortcut,
  draftOwnsKey,
  panelShortcut,
  pressSurface,
  reopenTabShortcut,
  scrollHistoryShortcut,
  surfaceKeepsScrollHistory,
  type ShortcutKey,
} from "../src/shortcuts";

const key = (over: Partial<ShortcutKey> & { code: string }): ShortcutKey => ({
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...over,
});

describe("panelShortcut", () => {
  test("Command+B is the Pages rail", () => {
    expect(panelShortcut(key({ code: "KeyB", metaKey: true }))).toBe("pages");
  });

  test("Command+Option+B is the notes column", () => {
    expect(panelShortcut(key({ code: "KeyB", metaKey: true, altKey: true }))).toBe("notes-panel");
  });

  test("Control works as Command, for the Windows and Linux builds", () => {
    expect(panelShortcut(key({ code: "KeyB", ctrlKey: true }))).toBe("pages");
    expect(panelShortcut(key({ code: "KeyB", ctrlKey: true, altKey: true }))).toBe("notes-panel");
  });

  test("a bare letter is not a shortcut", () => {
    expect(panelShortcut(key({ code: "KeyB" }))).toBeNull();
    expect(panelShortcut(key({ code: "KeyB", altKey: true }))).toBeNull();
  });

  test("the notes chord needs the Option key", () => {
    expect(panelShortcut(key({ code: "KeyB", metaKey: true }))).toBe("pages");
    expect(panelShortcut(key({ code: "KeyM", metaKey: true, altKey: true }))).toBeNull();
  });

  test("Command+Option+Shift+B is the notes in their own window", () => {
    expect(
      panelShortcut(key({ code: "KeyB", metaKey: true, altKey: true, shiftKey: true })),
    ).toBe("notes-window");
    expect(
      panelShortcut(key({ code: "KeyB", ctrlKey: true, altKey: true, shiftKey: true })),
    ).toBe("notes-window");
  });

  test("Shift alone stays free", () => {
    expect(panelShortcut(key({ code: "KeyB", metaKey: true, shiftKey: true }))).toBeNull();
    expect(panelShortcut(key({ code: "KeyM", metaKey: true, altKey: true, shiftKey: true }))).toBeNull();
  });

  test("Command+Shift+T reopens the PDF tab closed last", () => {
    expect(reopenTabShortcut(key({ code: "KeyT", metaKey: true, shiftKey: true }))).toBe(true);
    expect(reopenTabShortcut(key({ code: "KeyT", ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(reopenTabShortcut(key({ code: "KeyT", metaKey: true }))).toBe(false);
    expect(reopenTabShortcut(key({ code: "KeyT", metaKey: true, shiftKey: true, altKey: true }))).toBe(false);
    expect(reopenTabShortcut(key({ code: "KeyB", metaKey: true, shiftKey: true }))).toBe(false);
  });

  test("Command+W closes the PDF tab on screen", () => {
    expect(closeTabShortcut(key({ code: "KeyW", metaKey: true }))).toBe(true);
    expect(closeTabShortcut(key({ code: "KeyW", ctrlKey: true }))).toBe(true);
    expect(closeTabShortcut(key({ code: "KeyW" }))).toBe(false);
    expect(closeTabShortcut(key({ code: "KeyW", metaKey: true, altKey: true }))).toBe(false);
    expect(closeTabShortcut(key({ code: "KeyT", metaKey: true }))).toBe(false);
  });

  test("Command+Shift+W is the window's, not the tab's", () => {
    // ⇧⌘W is the File menu's "Close Window" (`appMenu.ts`); the two chords must
    // never be the same press.
    expect(closeTabShortcut(key({ code: "KeyW", metaKey: true, shiftKey: true }))).toBe(false);
  });

  test("Option+Left and Option+Right walk the scroll marks", () => {
    expect(scrollHistoryShortcut(key({ code: "ArrowLeft", altKey: true }))).toBe(-1);
    expect(scrollHistoryShortcut(key({ code: "ArrowRight", altKey: true }))).toBe(1);
    expect(scrollHistoryShortcut(key({ code: "ArrowLeft" }))).toBeNull();
    expect(scrollHistoryShortcut(key({ code: "ArrowLeft", altKey: true, metaKey: true }))).toBeNull();
    expect(scrollHistoryShortcut(key({ code: "ArrowRight", altKey: true, shiftKey: true }))).toBeNull();
  });

  test("matches the physical key, so Option's remapped letter does not matter", () => {
    // ⌥B reports "∫" as `key`; the match is on `code`, so the chord still works.
    expect(panelShortcut({ ...key({ code: "KeyB", metaKey: true, altKey: true }) })).toBe("notes-panel");
  });
});

/**
 * A press's target, standing in for the container it started in.
 *
 * `closest` is all `pressSurface` asks of an element, so the fake answers it with
 * the one selector list it is given: the containers the viewer knows by class.
 */
function targetIn(...containers: string[]): Element {
  return {
    closest: (selector: string) => {
      const hit = selector
        .split(",")
        .map((part) => part.trim())
        .some((part) => containers.includes(part));
      return hit ? ({} as Element) : null;
    },
  } as unknown as Element;
}

describe("pressSurface", () => {
  test("the paper, and anything outside the columns, is the page", () => {
    expect(pressSurface(null)).toBe("page");
    expect(pressSurface(targetIn())).toBe("page");
    expect(pressSurface(targetIn(".page"))).toBe("page");
  });

  test("the docked column and the Library's pane are the notes surfaces", () => {
    expect(pressSurface(targetIn(".doc-notes"))).toBe("notes");
    expect(pressSurface(targetIn(".notes"))).toBe("notes");
    expect(pressSurface(targetIn(".pdf-documents-pane"))).toBe("notes");
  });

  test("the markdown popup and the event log are their own surfaces", () => {
    expect(pressSurface(targetIn(".note-backdrop"))).toBe("dialog");
    expect(pressSurface(targetIn(".event-log-panel"))).toBe("log");
  });

  test("a press inside the modal popup is the popup's, even in a column", () => {
    expect(pressSurface(targetIn(".doc-notes", ".note-backdrop"))).toBe("dialog");
  });
});

describe("surfaceKeepsScrollHistory", () => {
  test("the page and the notes column do not keep ⌥← / ⌥→", () => {
    expect(surfaceKeepsScrollHistory("page")).toBe(false);
    expect(surfaceKeepsScrollHistory("notes")).toBe(false);
  });

  test("the modal popup and the event log do", () => {
    expect(surfaceKeepsScrollHistory("dialog")).toBe(true);
    expect(surfaceKeepsScrollHistory("log")).toBe(true);
  });
});

describe("draftOwnsKey", () => {
  test("with no pin being written, nothing is the draft's", () => {
    // The rule has to be free of effect in the ordinary case: every letter of the
    // viewer's own keyboard is still the viewer's.
    expect(draftOwnsKey(key({ code: "KeyA" }), false)).toBe(false);
    expect(draftOwnsKey(key({ code: "KeyH" }), false)).toBe(false);
    expect(draftOwnsKey(key({ code: "KeyT", metaKey: true }), false)).toBe(false);
  });

  test("a letter typed while a pin is being written is the writing's", () => {
    // `A` would put the annotation tool down — and the box with it — if it reached the
    // viewer, which is exactly what a lost caret used to do to the first letter.
    expect(draftOwnsKey(key({ code: "KeyA" }), true)).toBe(true);
    expect(draftOwnsKey(key({ code: "KeyT" }), true)).toBe(true);
    expect(draftOwnsKey(key({ code: "KeyH" }), true)).toBe(true);
    expect(draftOwnsKey(key({ code: "BracketLeft" }), true)).toBe(true);
    expect(draftOwnsKey(key({ code: "ArrowUp" }), true)).toBe(true);
    expect(draftOwnsKey(key({ code: "ArrowLeft", altKey: true }), true)).toBe(true);
  });

  test("the chords are still the app's while a pin is being written", () => {
    // The box writes on ⌘S / ⌘↵, finds on ⌘F and zooms on ⌘=: none of them may be
    // swallowed by the writing box owning the letters.
    expect(draftOwnsKey(key({ code: "KeyS", metaKey: true }), true)).toBe(false);
    expect(draftOwnsKey(key({ code: "KeyS", ctrlKey: true }), true)).toBe(false);
    expect(draftOwnsKey(key({ code: "KeyF", metaKey: true }), true)).toBe(false);
    expect(draftOwnsKey(key({ code: "Enter", metaKey: true }), true)).toBe(false);
  });
});
