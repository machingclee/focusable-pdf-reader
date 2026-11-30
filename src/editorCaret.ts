/**
 * Whose the caret is, when one field stands in for another.
 *
 * Two of the app's fields are **put away rather than closed**. The notes column's card
 * editor is one node for the whole list: a double-click moves it out of a park
 * 10 000px off-screen into the card being edited, and cancelling moves it back
 * (`StripList`'s `EditorSlot`). It is never unmounted, and its Monaco pane is never
 * destroyed. A pin's inline editor, at the other end, is created by the press that
 * asks for it (`AnnotationInlineEditor`).
 *
 * A node that is moved keeps the caret. That is the whole of the bug this module
 * exists for: a text field can be off-screen, `pointer-events: none`, inside an
 * `inert` park, and still be `document.activeElement`, which is what makes it the
 * field the keyboard goes to. The next field that opens — a pin's sheet on the page, or
 * the box a new pin is written in — then paints itself, gets the caret taken back by
 * nothing, and swallows nothing the reader types, because every letter is landing in a
 * box they cannot see. From the reader's side that reads as "the editor does not take
 * typing", which is exactly how the same failure in the card editor used to read (see
 * `EditorSlot`).
 *
 * So the two answers here are mirrors of each other: a field that is put away gives
 * the caret up, and a field that opens takes it. Both are decided against the
 * *document's* caret rather than against a piece of state, because the browser is the
 * only thing that knows where the caret went — a field can lose it to a park, to a
 * `<textarea>` that was still standing in for a Monaco chunk, or to nothing at all.
 */

/** A subtree that can own the caret: a card's editor node, or a pin's box. */
export type CaretOwner = { contains(node: Node | null): boolean };

/**
 * Is the document's caret inside `owner`?
 *
 * `active` is `document.activeElement`, which is `null` (a window that has never been
 * focused) or `<body>` (nothing focused) more often than it looks: both mean "not this
 * field's", and both are what a reader meets as a field that will not take typing.
 */
export function caretInside(owner: CaretOwner | null | undefined, active: unknown): boolean {
  if (!owner || !active) return false;
  // Only a node can be inside another one; `document.activeElement` has also been
  // null and, in an SVG document, something that is not an element at all.
  if (typeof (active as Node).nodeType !== "number") return false;
  return owner.contains(active as Node);
}

/**
 * Give the caret up, if it is `owner`'s — the field inside is being put away.
 *
 * `blur()` on the focused element rather than on a pane we remember: the node holds
 * either Monaco's own input or the `<textarea>` that stands in for it while its chunk
 * loads, and the browser's caret is what has to move. Monaco sees the same `blur` and
 * clears its own focus state with it, which is what stops an IME composition started
 * in the parked field from going on holding the keyboard.
 */
export function releaseCaret(owner: CaretOwner | null | undefined): void {
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (!caretInside(owner, active)) return;
  if (active instanceof HTMLElement) active.blur();
}

/** What is asking for the caret, which is what decides whether it may be moved. */
export type CaretClaim = {
  /** The document's caret is already inside the box. */
  inside: boolean;
  /**
   * - `open` — the box has just been drawn, and it was drawn to be typed in.
   * - `press` — a press landed inside the box, which is a reader asking for it.
   * - `wander` — the caret was inside the box and has left on its own.
   */
  reason: "open" | "press" | "wander";
  /** Nothing has been written in the box yet: it is still the one just opened. */
  untouched: boolean;
};

/**
 * May this box take the caret now?
 *
 * A caret already inside the box is nobody's to take: asking again would move a
 * reader's own caret to the end of the writing, mid-word. That is the one hard
 * rule; everything else is about not overruling a reader who has moved on.
 *
 * A box that has just opened, or one the reader has just pressed, is a box being
 * typed in, so it asks and takes. A box whose caret has wandered off asks only
 * while it is **untouched**: a reader who has already written something may have
 * left on purpose, and chasing them would be the box refusing to let go. The
 * untouched case is the one that matters — the box that opens, paints, and takes
 * nothing is the box the reader types into nowhere.
 */
export function shouldTakeCaret(claim: CaretClaim): boolean {
  if (claim.inside) return false;
  if (claim.reason === "open" || claim.reason === "press") return true;
  return claim.untouched;
}

/**
 * Take the caret for a field that was opened to be typed in — the mirror of
 * `releaseCaret`.
 *
 * Two fields, in order: the editor's own pane, and the field standing in for it while
 * its chunk is on the way (or because Monaco did not stand up). Which one is there is
 * not something the caller should have to know, so both are handed in and only the one
 * that answers is used.
 *
 * `caret` is how the document's caret is read — `() => document.activeElement` in every
 * caller, and a getter rather than a value because the first focus changes it. A caret
 * already inside `owner` is nobody's to take: a press that has landed in the field, the
 * way a click puts one in a text box, is left exactly where the reader put it.
 */
export function takeCaret(
  owner: CaretOwner | null | undefined,
  caret: () => unknown,
  pane: { focus(): void } | null | undefined,
  field: { focus(): void } | null | undefined,
): void {
  if (!owner || caretInside(owner, caret())) return;
  pane?.focus();
  if (caretInside(owner, caret())) return;
  field?.focus();
}
