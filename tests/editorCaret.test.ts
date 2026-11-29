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
import { caretInside, releaseCaret, type CaretOwner } from "../src/editorCaret";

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
