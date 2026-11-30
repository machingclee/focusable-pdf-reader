/**
 * Whose the caret is, and the two answers that keep it where the reader can see it.
 *
 * The module's job is one predicate over `document.activeElement`, so what is worth
 * pinning down is the shapes that element actually takes: a node inside the field, a
 * node outside it, and the two "nobody's" values — `null` in a window that has never
 * been focused, and `<body>` when nothing is focused. All three non-owners read to a
 * reader as a field that will not take typing, which is why they are one case here.
 */
import { describe, expect, test } from "bun:test";
import {
  caretInside,
  releaseCaret,
  shouldTakeCaret,
  takeCaret,
  type CaretOwner,
} from "../src/editorCaret";

/** A stand-in for a DOM subtree: membership is what the real `contains` answers. */
function owner(members: readonly unknown[]): CaretOwner {
  return { contains: (node) => members.includes(node) };
}

/** Enough of a node for the predicate: it only has to be one. */
function node(): Record<string, unknown> {
  return { nodeType: 1 };
}

describe("caretInside", () => {
  test("a focused field inside the owner is the owner's caret", () => {
    const field = node();
    expect(caretInside(owner([field]), field)).toBe(true);
  });

  test("a field somewhere else is not", () => {
    expect(caretInside(owner([node()]), node())).toBe(false);
  });

  test("nothing focused is nobody's caret", () => {
    // `document.activeElement` is `<body>` when nothing is focused, and `null` in a
    // window that has never had focus. Neither is a field, so neither is this field's.
    const field = node();
    expect(caretInside(owner([field]), null)).toBe(false);
    expect(caretInside(owner([field]), undefined)).toBe(false);
  });

  test("an owner that is not there yet owns nothing", () => {
    // The box ref before the first render, the park before it is mounted: a null owner
    // is the ordinary state of a component that has not drawn yet, not an error.
    expect(caretInside(null, node())).toBe(false);
    expect(caretInside(undefined, node())).toBe(false);
  });

  test("only a node can be inside a node", () => {
    // `activeElement` is typed as `Element | null`, but it is read here as whatever a
    // caller has; a window or a string must not be answered as if it were a field.
    expect(caretInside(owner(["a field"]), "a field")).toBe(false);
    expect(caretInside(owner([{ nodeType: "1" }]), { nodeType: "1" })).toBe(false);
  });
});

describe("releaseCaret", () => {
  test("a document with no caret releases nothing", () => {
    // There is no DOM here — the same guard a window being torn down meets. The point
    // of the assertion is that releasing is safe to call from an effect that runs
    // after every render, which is where `StripList` calls it.
    expect(() => releaseCaret(owner([]))).not.toThrow();
    expect(() => releaseCaret(null)).not.toThrow();
  });
});

describe("takeCaret", () => {
  /** A field that says whether it took the caret, and pretends to be the caret once it has. */
  function target(selector: { active: unknown }, field: Record<string, unknown>) {
    let focused = false;
    return {
      focus() {
        focused = true;
        selector.active = field;
      },
      get focused() {
        return focused;
      },
    };
  }

  test("the pane is asked first, and that is the end of it", () => {
    // Monaco answers the same question as the field standing in for it, and it is the
    // pane that is wanted when it is there.
    const selector = { active: null as unknown };
    const field = node();
    const pane = target(selector, field);
    const textarea = target(selector, node());

    takeCaret(owner([field]), () => selector.active, pane, textarea);

    expect(pane.focused).toBe(true);
    expect(textarea.focused).toBe(false);
  });

  test("a pane that cannot take it hands over to the field standing in for it", () => {
    // The chunk is still on its way, or Monaco refused: the `<textarea>` is the same
    // words and answers the same keys.
    const selector = { active: null as unknown };
    const field = node();
    const textarea = target(selector, field);
    const deafPane = { focus() {} };

    takeCaret(owner([field]), () => selector.active, deafPane, textarea);

    expect(textarea.focused).toBe(true);
  });

  test("a caret already inside the box is left where the reader put it", () => {
    // The press that opened the box may have landed in the field, which is the caret's
    // right place: asking again must not move it to the end of the writing.
    const inside = node();
    let asked = false;
    const pane = {
      focus() {
        asked = true;
      },
    };

    takeCaret(owner([inside]), () => inside, pane, null);

    expect(asked).toBe(false);
  });

  test("a box that is not there yet takes nothing", () => {
    const pane = { focus() {}, focused: false };
    expect(() => takeCaret(null, () => null, pane, null)).not.toThrow();
    expect(pane.focused).toBe(false);
  });
});

/**
 * Whether the box may take the caret *now*.
 *
 * The rule exists because "take the caret" cannot be a single decision made at mount:
 * the box is drawn before its pane exists, before the press that placed it has
 * finished, and while a field nobody can see may still be holding the keyboard. The
 * cases below are the three reasons to ask, and the one reason to decline.
 */
describe("shouldTakeCaret", () => {
  test("the box that has just been drawn asks, and takes", () => {
    // The reason this module exists: a box that paints itself and takes nothing is a
    // box the reader types into nowhere.
    expect(shouldTakeCaret({ inside: false, reason: "open", untouched: true })).toBe(true);
    // Even one that opens on writing of its own (a pin being changed in place): its
    // caret belongs where the writing stopped, not wherever the browser left it.
    expect(shouldTakeCaret({ inside: false, reason: "open", untouched: false })).toBe(true);
  });

  test("a press inside the box always asks again", () => {
    // Pressing the field is a reader asking for the caret, however many times the box
    // has lost it since it opened.
    expect(shouldTakeCaret({ inside: false, reason: "press", untouched: false })).toBe(true);
  });

  test("a caret that wandered off is chased only while the box is untouched", () => {
    // An empty box that has lost the caret has no reader's caret to protect: it keeps
    // asking, which is what makes the box that opens and takes nothing impossible.
    expect(shouldTakeCaret({ inside: false, reason: "wander", untouched: true })).toBe(true);
    // A box with writing in it may have been left on purpose. Chasing the caret back
    // would be the box refusing to let the reader go, which is worse than the loss.
    expect(shouldTakeCaret({ inside: false, reason: "wander", untouched: false })).toBe(false);
  });

  test("a caret already inside the box is nobody's to take", () => {
    // Asking again moves the reader's own caret to the end of the writing. This holds
    // for every reason, including the box's own mount.
    expect(shouldTakeCaret({ inside: true, reason: "open", untouched: true })).toBe(false);
    expect(shouldTakeCaret({ inside: true, reason: "press", untouched: true })).toBe(false);
    expect(shouldTakeCaret({ inside: true, reason: "wander", untouched: true })).toBe(false);
  });
});
